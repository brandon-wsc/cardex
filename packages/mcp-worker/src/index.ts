import { createMcpHandler } from "agents/mcp/server";

import { accessIdentity, accessServiceToken } from "./access.js";
import { overLimit, rateLimited } from "./ratelimit.js";
import {
  buildSessionCookie,
  signAdminSession,
  totpSecretReady,
  verifyAdminSession,
  verifyAndConsumeTotp,
} from "./totp.js";
import {
  decideProposal,
  getProposal,
  listProposals,
  listReports,
  rebuildDerivedState,
} from "./maintain.js";
import { buildMaintainerServer } from "./maintainer-server.js";
import {
  bearerChallengeHeader,
  handleMaintainerOAuth,
  OAUTH_PATHS,
  verifyMaintainerAccessToken,
} from "./maintainer-oauth.js";
import {
  buildServer,
  cardSearchDeps,
  termIndexDeps,
  termSearchDeps,
} from "./server.js";
import { reconcileSearchIndex } from "./term-index-sync.js";
import { currentBusinessDate } from "./time.js";
import {
  beginUsage,
  parseMcpBody,
  type McpBody,
  type Surface,
  type ToolUsage,
} from "./usage.js";

// These live in .dev.vars locally and are `wrangler secret put` in
// prod, so generated Env types only see them when .dev.vars exists (CI has
// none). Declared here as non-optional so the interface merge stays
// identical whether or not wrangler emitted them; runtime guards below
// handle actual absence.
declare global {
  // workerd implements timingSafeEqual but the shared SubtleCrypto lib type
  // lacks it — merge the extension here so the secret compares typecheck.
  interface SubtleCrypto {
    timingSafeEqual(
      a: ArrayBuffer | ArrayBufferView,
      b: ArrayBuffer | ArrayBufferView,
    ): boolean;
  }
  interface Env {
    MAINTAINER_TOKEN: string;
    ADMIN_EMAIL: string;
    DEV_ADMIN_EMAIL: string;
    ALLOW_DEV_IDENTITY: string;
    ADMIN_TOTP_SECRET: string;
    ACCESS_TEAM: string;
    ACCESS_AUD: string;
    ACCESS_MAINTAINER_AUD: string;
    OAUTH_REDIRECT_URIS: string;
  }
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status });

// Constant-time compare for the two shared secrets — a plain !== leaks
// prefix length through timing.
function secretEqual(a: string | null, b: string): boolean {
  if (!a) return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.byteLength !== y.byteLength) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}

const clientIp = (request: Request) =>
  request.headers.get("CF-Connecting-IP") ?? "anonymous";

const RATE = {
  mcp: { limit: 120, windowMs: 60_000 },
  maintainerAuth: { limit: 10, windowMs: 3_600_000 },
  adminApi: { limit: 120, windowMs: 60_000 },
};

// Fetch metadata + Origin both name a same-origin caller; non-browser
// clients send neither and stay allowed (auth still applies).
function portalFetchAllowed(request: Request, url: URL): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin") {
    return false;
  }
  const origin = request.headers.get("Origin");
  return origin === null || origin === url.origin;
}

function adminApiRequestGuard(
  request: Request,
  url: URL,
  ip: string,
): Response | null {
  if (rateLimited(`admin:${ip}`, RATE.adminApi.limit, RATE.adminApi.windowMs))
    return new Response("Too many requests", { status: 429 });
  if (request.method === "GET" || request.method === "HEAD") return null;
  if (!portalFetchAllowed(request, url)) {
    return json({ error: "forbidden" }, 403);
  }
  return null;
}

// The real boundary is the Cloudflare Access app in front of /admin (email
// OTP, owner only). When ACCESS_TEAM + ACCESS_AUD are configured the signed
// Cf-Access-Jwt-Assertion is verified and is the only identity source.
//
// Without those secrets the header/DEV_ADMIN_EMAIL fallback must not mint
// an identity on a routable hostname: Cf-Access-Authenticated-User-Email is
// only trustworthy when Access injected it, and the Worker cannot tell a
// request that bypassed the app. The fallback therefore fires only on
// loopback hostnames (local `wrangler dev`) or behind ALLOW_DEV_IDENTITY,
// an explicit opt-in for non-local dev setups — never in production.
const DEV_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function devIdentityAllowed(request: Request, env: Env): boolean {
  if (env.ALLOW_DEV_IDENTITY === "true") return true;
  const host = new URL(request.url).hostname;
  return DEV_HOSTS.has(host) || host.endsWith(".localhost");
}

async function identitySource(
  request: Request,
  env: Env,
): Promise<string | null> {
  if (env.ACCESS_TEAM && env.ACCESS_AUD) {
    return accessIdentity(request, env);
  }
  if (!devIdentityAllowed(request, env)) return null;
  return (
    request.headers.get("Cf-Access-Authenticated-User-Email") ??
    env.DEV_ADMIN_EMAIL ??
    null
  );
}

async function adminIdentity(
  request: Request,
  env: Env,
): Promise<string | null> {
  const email = await identitySource(request, env);
  if (!email) return null;
  if (env.ADMIN_EMAIL && email !== env.ADMIN_EMAIL) return null;
  return email;
}

interface DecideBody {
  decision?: string;
  note?: string;
}

async function handleProposalDecide(
  request: Request,
  env: Env,
  email: string,
  proposalId: string,
): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as DecideBody;
  if (body.decision !== "approve" && body.decision !== "reject") {
    return json({ ok: false, error: "invalid_decision" }, 400);
  }
  const res = await decideProposal(env.DB, proposalId, {
    decision: body.decision,
    decided_by: email,
    note: body.note,
  });
  return json(res, res.ok ? 200 : 400);
}

async function handleProposalGet(env: Env, id: string): Promise<Response> {
  const res = await getProposal(env.DB, id);
  return json(res, res.ok ? 200 : 404);
}

const numParam = (url: URL, key: string) => {
  const raw = url.searchParams.get(key);
  if (raw === null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

async function handleProposalRoutes(
  request: Request,
  env: Env,
  url: URL,
  email: string,
  path: string,
): Promise<Response> {
  const match = (re: RegExp, method: string) =>
    request.method === method ? path.match(re) : null;

  if (match(/^\/proposals$/, "GET")) {
    return json(
      await listProposals(env.DB, {
        status: url.searchParams.get("status") ?? undefined,
        limit: numParam(url, "limit"),
      }),
    );
  }

  const decideMatch = match(/^\/proposals\/([^/]+)\/decide$/, "POST");
  if (decideMatch) {
    return handleProposalDecide(request, env, email, decideMatch[1]);
  }

  const getMatch = match(/^\/proposals\/([^/]+)$/, "GET");
  if (getMatch) return handleProposalGet(env, getMatch[1]);

  return json({ ok: false, error: "not_found" }, 404);
}

async function handleReportsList(env: Env, url: URL): Promise<Response> {
  const before = url.searchParams.get("before");
  const beforeId = url.searchParams.get("before_id");
  if ((before === null) !== (beforeId === null)) {
    return json(
      {
        ok: false,
        error: "invalid_cursor",
        detail: "before and before_id must be given together",
      },
      400,
    );
  }
  const res = await listReports(env.DB, {
    limit: numParam(url, "limit"),
    offset: numParam(url, "offset"),
    cursor:
      before !== null && beforeId !== null
        ? { before, beforeId }
        : undefined,
  });
  return json(res, res.ok ? 200 : 400);
}

type TotpGate =
  | { state: "off" }
  | { state: "misconfigured" }
  | { state: "on"; secret: string };

function adminTotpGate(env: Env): TotpGate {
  if (env.ADMIN_TOTP_SECRET && totpSecretReady(env.ADMIN_TOTP_SECRET)) {
    return { state: "on", secret: env.ADMIN_TOTP_SECRET };
  }
  if ((env.ACCESS_TEAM && env.ACCESS_AUD) || env.ADMIN_TOTP_SECRET) {
    return { state: "misconfigured" };
  }
  return { state: "off" };
}

async function handleAdminUnlock(
  request: Request,
  env: Env,
  url: URL,
  email: string,
  gate: TotpGate,
): Promise<Response> {
  if (gate.state === "off") return json({ ok: true });
  if (gate.state === "misconfigured") {
    return json({ ok: false, error: "totp_misconfigured" }, 401);
  }
  const body = (await request.json().catch(() => ({}))) as { code?: string };
  const outcome = await verifyAndConsumeTotp(
    env.DB,
    gate.secret,
    String(body.code ?? "").trim(),
  );
  if (!outcome.ok) return json({ ok: false, error: outcome.error }, outcome.status);
  const token = await signAdminSession(gate.secret, email);
  if (!token) return json({ ok: false, error: "totp_misconfigured" }, 500);
  return Response.json(
    { ok: true },
    {
      status: 200,
      headers: { "Set-Cookie": buildSessionCookie(token, url.protocol === "https:") },
    },
  );
}

async function handleAdminAuthedRoute(
  request: Request,
  env: Env,
  url: URL,
  email: string,
  path: string,
): Promise<Response> {
  if (path === "/reports" && request.method === "GET") {
    return handleReportsList(env, url);
  }
  if (path.startsWith("/proposals")) {
    return handleProposalRoutes(request, env, url, email, path);
  }
  return json({ ok: false, error: "not_found" }, 404);
}

async function adminTotpVerified(
  request: Request,
  gate: TotpGate,
  url: URL,
  email: string,
): Promise<boolean> {
  if (gate.state !== "on") return false;
  return verifyAdminSession(
    gate.secret,
    request.headers.get("Cookie"),
    email,
    url.protocol === "https:",
  );
}

function totpBlock(gate: TotpGate, verified: boolean): Response | null {
  if (gate.state === "misconfigured") {
    return json({ ok: false, error: "totp_misconfigured" }, 401);
  }
  if (gate.state === "on" && !verified) {
    return json({ ok: false, error: "totp_required" }, 401);
  }
  return null;
}

async function handleAdminApi(
  request: Request,
  env: Env,
  url: URL,
  email: string,
): Promise<Response> {
  const path = url.pathname.slice("/admin/api".length);
  const gate = adminTotpGate(env);
  const totpVerified = await adminTotpVerified(request, gate, url, email);

  if (path === "/me" && request.method === "GET") {
    return json({
      email,
      totp_required: gate.state !== "off",
      totp_verified: totpVerified,
    });
  }
  if (path === "/unlock" && request.method === "POST") {
    return handleAdminUnlock(request, env, url, email, gate);
  }
  const blocked = totpBlock(gate, totpVerified);
  if (blocked) return blocked;
  return handleAdminAuthedRoute(request, env, url, email, path);
}

function handleMcp(
  request: Request,
  env: Env,
  usage: ToolUsage,
  body: McpBody,
): Promise<Response> {
  if (
    rateLimited(`mcp:${clientIp(request)}`, RATE.mcp.limit, RATE.mcp.windowMs)
  ) {
    return Promise.resolve(
      new Response("Too many requests", { status: 429 }),
    );
  }
  const mcp = createMcpHandler(
    () =>
      buildServer(
        // ADR 0030: one logical session per MCP call; first-unconstrained
        // lets D1 route reads to a replica once read replication is on.
        // Session writes (report_issue) still land on the primary.
        env.DB.withSession("first-unconstrained"),
        { terms: termSearchDeps(env), cards: cardSearchDeps(env) },
        usage,
      ),
    {
      route: "/mcp",
    },
  );
  return mcp.fetch(
    request,
    body.parsed ? { parsedBody: body.value } : undefined,
  );
}

async function maintainerBearerOk(
  request: Request,
  env: Env,
  url: URL,
): Promise<boolean> {
  const auth = request.headers.get("Authorization");
  if (secretEqual(auth, `Bearer ${env.MAINTAINER_TOKEN}`)) return true;
  return verifyMaintainerAccessToken(
    auth,
    env.MAINTAINER_TOKEN,
    `${url.origin}/maintainer`,
  );
}

async function maintainerAuthorized(
  request: Request,
  env: Env,
  url: URL,
): Promise<boolean> {
  if (!(await maintainerBearerOk(request, env, url))) return false;
  if (env.ACCESS_MAINTAINER_AUD || env.ACCESS_TEAM) {
    return accessServiceToken(request, env);
  }
  return devIdentityAllowed(request, env);
}

async function handleMaintainer(
  request: Request,
  env: Env,
  url: URL,
  usage: ToolUsage,
  body: McpBody,
): Promise<Response> {
  if (!env.MAINTAINER_TOKEN) {
    return new Response("Not found", { status: 404 });
  }
  const authKey = `maint-auth:${clientIp(request)}`;
  if (overLimit(authKey, RATE.maintainerAuth.limit)) {
    return new Response("Too many requests", { status: 429 });
  }
  if (!(await maintainerAuthorized(request, env, url))) {
    rateLimited(
      authKey,
      RATE.maintainerAuth.limit,
      RATE.maintainerAuth.windowMs,
    );
    return Response.json(
      { error: "unauthorized" },
      {
        status: 401,
        headers: { "WWW-Authenticate": bearerChallengeHeader(url) },
      },
    );
  }
  const mcp = createMcpHandler(
    () =>
      buildMaintainerServer(
        env.DB,
        { terms: termSearchDeps(env), cards: cardSearchDeps(env) },
        usage,
      ),
    {
      route: "/maintainer",
    },
  );
  return mcp.fetch(
    request,
    body.parsed ? { parsedBody: body.value } : undefined,
  );
}

const ADMIN_PAGES = new Set(["/admin", "/admin/", "/admin.html"]);

async function handleAdmin(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (ADMIN_PAGES.has(url.pathname)) {
    if (!(await adminIdentity(request, env))) {
      return new Response("Unauthorized", { status: 401 });
    }
    return env.ASSETS.fetch(new URL("/admin", url));
  }

  if (url.pathname.startsWith("/admin/api/")) {
    const email = await adminIdentity(request, env);
    if (!email) {
      return json({ error: "unauthorized" }, 401);
    }
    const guard = adminApiRequestGuard(request, url, clientIp(request));
    if (guard) return guard;
    return handleAdminApi(request, env, url, email);
  }

  // Only paths no static asset matched reach here; the assets layer
  // answers with the site's 404 page.
  return env.ASSETS.fetch(request);
}

async function route(
  request: Request,
  env: Env,
  url: URL,
  usage: ToolUsage,
  body: McpBody,
): Promise<Response> {
  if (url.pathname === "/mcp") {
    return handleMcp(request, env, usage, body);
  }

  if (url.pathname === "/maintainer") {
    return handleMaintainer(request, env, url, usage, body);
  }

  if (OAUTH_PATHS.has(url.pathname)) {
    return handleMaintainerOAuth(request, env, url, {
      ip: clientIp(request),
      allowLoopback: devIdentityAllowed(request, env),
      sameOrigin: portalFetchAllowed(request, url),
      authRateLimit: RATE.maintainerAuth.limit,
      authRateWindowMs: RATE.maintainerAuth.windowMs,
    });
  }

  return handleAdmin(request, env, url);
}

const surfaceOf = (pathname: string): Surface =>
  pathname === "/mcp"
    ? "mcp"
    : pathname === "/maintainer" || OAUTH_PATHS.has(pathname)
      ? "maintainer"
      : ADMIN_PAGES.has(pathname) || pathname.startsWith("/admin/api/")
        ? "admin"
        : "asset_miss";

const mcpBodyOf = (request: Request, pathname: string): Promise<McpBody> =>
  pathname === "/mcp" || pathname === "/maintainer"
    ? parseMcpBody(request)
    : Promise.resolve({ parsed: false, value: undefined });

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const surface = surfaceOf(url.pathname);
    const usage = beginUsage(request, env.USAGE, surface);
    const t0 = Date.now();
    const body = await mcpBodyOf(request, url.pathname);
    usage.observe(body.value);
    try {
      const res = await route(request, env, url, usage.tool, body);
      const finished = usage.finish(res, Date.now() - t0, body.value);
      if (res.headers.get("content-type")?.includes("text/event-stream")) {
        ctx.waitUntil(finished);
      } else {
        await finished;
      }
      return res;
    } catch (err) {
      await usage.finish(
        new Response(null, { status: 500 }),
        Date.now() - t0,
        body.value,
      );
      throw err;
    }
  },

  // ADR 0015 + 0024: drain search_index_dirty (deletes) and sweep stored
  // embed_hash (inserts/updates) across term and card docs. Missing
  // bindings skip the run — search fails closed the same way, and a cron
  // crash-loop helps nobody.
  scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): void {
    ctx.waitUntil(
      rebuildDerivedState(env.DB, currentBusinessDate(), "scheduled"),
    );
    const deps = termIndexDeps(env);
    if (!deps) {
      console.log("search-index reconcile: bindings absent — skipping");
      return;
    }
    ctx.waitUntil(
      reconcileSearchIndex(env.DB, deps)
        .then((r) =>
          console.log("search-index reconcile:", JSON.stringify(r)),
        )
        // audit-allow(ERR-03): a scheduled handler has no caller — a throw
        // leaves the dirty marks for the next tick, and logs+traces are the
        // alert channel.
        .catch((e) => console.error("search-index reconcile failed:", e)),
    );
  },
} satisfies ExportedHandler<Env>;
