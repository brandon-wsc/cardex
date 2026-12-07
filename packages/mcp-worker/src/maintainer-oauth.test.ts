import {
  applyD1Migrations,
  createExecutionContext,
  env,
} from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetJwksCache } from "./access";
import worker from "./index";

const CURSOR_CALLBACK = "https://www.cursor.com/agents/mcp/oauth/callback";
const HOST = "tapclause.com";

beforeEach(async () => {
  resetJwksCache();
  vi.restoreAllMocks();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

const baseEnv = {
  DB: env.DB,
  MAINTAINER_TOKEN: "test-maintainer-secret-token",
  ADMIN_EMAIL: "owner@example.com",
  DEV_ADMIN_EMAIL: "owner@example.com",
  ASSETS: { fetch: () => Promise.resolve(new Response("asset", { status: 404 })) },
};

function call(
  path: string,
  init?: RequestInit,
  over?: object,
  host = HOST,
) {
  return worker.fetch(
    new Request(`https://${host}${path}`, init),
    { ...baseEnv, ...over } as unknown as Env,
    createExecutionContext(),
  );
}

const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

async function makePkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk_extra_entropy";
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  return { verifier, challenge: b64url(digest) };
}

function extractTx(html: string): string {
  const match = html.match(/name="tx"\s+value="([^"]+)"/);
  expect(match).not.toBeNull();
  return match![1];
}

function formActionSources(res: Response): string[] {
  const csp = res.headers.get("Content-Security-Policy") ?? "";
  const directive = csp
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith("form-action"));
  expect(directive).toBeTruthy();
  return directive!.slice("form-action".length).trim().split(/\s+/);
}

async function authorizeAndGetCode(opts: {
  clientId?: string;
  redirectUri?: string;
  challenge: string;
  state?: string;
  ip?: string;
  host?: string;
  over?: object;
}): Promise<string> {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId ?? "cursor-client-1",
    redirect_uri: opts.redirectUri ?? CURSOR_CALLBACK,
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
    state: opts.state ?? "st-123",
  });
  const getRes = await call(
    `/authorize?${params.toString()}`,
    { headers: { "CF-Connecting-IP": opts.ip ?? "198.51.100.1" } },
    opts.over,
    opts.host,
  );
  expect(getRes.status).toBe(200);
  const tx = extractTx(await getRes.text());

  const form = new URLSearchParams({
    tx,
    action: "approve",
    maintainer_token: baseEnv.MAINTAINER_TOKEN,
  });
  const postRes = await call(
    "/authorize",
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": opts.ip ?? "198.51.100.1",
        "Sec-Fetch-Site": "same-origin",
        Origin: `https://${opts.host ?? HOST}`,
      },
      body: form.toString(),
    },
    opts.over,
    opts.host,
  );
  expect(postRes.status).toBe(302);
  const loc = new URL(postRes.headers.get("Location")!);
  expect(loc.origin + loc.pathname).toBe(opts.redirectUri ?? CURSOR_CALLBACK);
  expect(loc.searchParams.get("state")).toBe(opts.state ?? "st-123");
  const code = loc.searchParams.get("code");
  expect(code).toBeTruthy();
  return code!;
}

async function makeSignedAccessJwt(opts: {
  team: string;
  aud: string;
}): Promise<{ jwt: string; jwks: { keys: (JsonWebKey & { kid: string })[] } }> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const kid = "kid-maint-1";
  const head = b64url(
    new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid })),
  );
  const body = b64url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: [opts.aud],
        iss: `https://${opts.team}`,
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
    ),
  );
  const signed = `${head}.${body}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(signed),
    ),
  );
  return {
    jwt: `${signed}.${b64url(sig)}`,
    jwks: { keys: [{ ...pub, kid }] },
  };
}

describe("maintainer OAuth discovery", () => {
  it("advertises WWW-Authenticate resource_metadata on /maintainer 401", async () => {
    const res = await call("/maintainer", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.10" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="https://${HOST}/.well-known/oauth-protected-resource/maintainer"`,
    );
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("serves RFC 9728 protected-resource and RFC 8414 authorization-server metadata", async () => {
    const prm = await call("/.well-known/oauth-protected-resource/maintainer");
    expect(prm.status).toBe(200);
    expect(prm.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await prm.json()).toEqual({
      resource: `https://${HOST}/maintainer`,
      authorization_servers: [`https://${HOST}`],
      bearer_methods_supported: ["header"],
      scopes_supported: ["maintainer"],
    });

    const asm = await call("/.well-known/oauth-authorization-server");
    expect(asm.status).toBe(200);
    expect(asm.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await asm.json()).toMatchObject({
      issuer: `https://${HOST}`,
      authorization_endpoint: `https://${HOST}/authorize`,
      token_endpoint: `https://${HOST}/token`,
      registration_endpoint: `https://${HOST}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["maintainer"],
    });
  });

  it("404s all OAuth endpoints when MAINTAINER_TOKEN is unset", async () => {
    const paths = [
      "/.well-known/oauth-protected-resource/maintainer",
      "/.well-known/oauth-authorization-server",
      "/authorize",
      "/token",
      "/register",
    ];
    for (const path of paths) {
      const res = await call(path, undefined, { MAINTAINER_TOKEN: undefined });
      expect(res.status).toBe(404);
    }
  });
});

describe("maintainer OAuth dynamic client registration", () => {
  it("registers a public client for Cursor's callback and rejects unapproved redirect URIs", async () => {
    const ok = await call("/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": "198.51.100.20",
      },
      body: JSON.stringify({
        client_name: "Cursor",
        redirect_uris: [CURSOR_CALLBACK],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as {
      client_id: string;
      redirect_uris: string[];
      token_endpoint_auth_method: string;
    };
    expect(body.client_id).toMatch(/^cardex_mcp_/);
    expect(body.redirect_uris).toEqual([CURSOR_CALLBACK]);
    expect(body.token_endpoint_auth_method).toBe("none");

    const evil = await call("/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": "198.51.100.20",
      },
      body: JSON.stringify({
        redirect_uris: ["https://evil.example/callback"],
      }),
    });
    expect(evil.status).toBe(400);

    const confidential = await call("/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": "198.51.100.20",
      },
      body: JSON.stringify({
        redirect_uris: [CURSOR_CALLBACK],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    });
    expect(confidential.status).toBe(400);

    const extraAllowed = await call(
      "/register",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "CF-Connecting-IP": "198.51.100.21",
        },
        body: JSON.stringify({
          redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        }),
      },
      {
        OAUTH_REDIRECT_URIS:
          "http://insecure.example/cb, not-a-url, , https://claude.ai/api/mcp/auth_callback",
      },
    );
    expect(extraAllowed.status).toBe(201);

    const loopbackOnRoutable = await call("/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": "198.51.100.22",
      },
      body: JSON.stringify({
        redirect_uris: ["http://127.0.0.1:8788/callback"],
      }),
    });
    expect(loopbackOnRoutable.status).toBe(400);

    const loopbackOnDev = await call(
      "/register",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "CF-Connecting-IP": "198.51.100.22",
        },
        body: JSON.stringify({
          redirect_uris: ["http://127.0.0.1:8788/callback"],
        }),
      },
      undefined,
      "localhost",
    );
    expect(loopbackOnDev.status).toBe(201);
  });
});

describe("maintainer OAuth /authorize and /token PKCE flow", () => {
  it("rejects unallowed redirect_uri with 400 and never redirects", async () => {
    const { challenge } = await makePkce();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client",
      redirect_uri: "https://evil.example/steal",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const res = await call(`/authorize?${params.toString()}`);
    expect(res.status).toBe(400);
    expect(res.headers.get("Location")).toBeNull();
  });

  it("redirects with OAuth error on missing PKCE S256 or unsupported scope", async () => {
    const badPkce = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client",
      redirect_uri: CURSOR_CALLBACK,
      code_challenge: "short",
      code_challenge_method: "plain",
      state: "s1",
    });
    const res1 = await call(`/authorize?${badPkce.toString()}`);
    expect(res1.status).toBe(302);
    const loc1 = new URL(res1.headers.get("Location")!);
    expect(loc1.searchParams.get("error")).toBe("invalid_request");
    expect(loc1.searchParams.get("state")).toBe("s1");

    const { challenge } = await makePkce();
    const badScope = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client",
      redirect_uri: CURSOR_CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "admin",
      state: "s2",
    });
    const res2 = await call(`/authorize?${badScope.toString()}`);
    expect(res2.status).toBe(302);
    const loc2 = new URL(res2.headers.get("Location")!);
    expect(loc2.searchParams.get("error")).toBe("invalid_scope");
  });

  it("requires valid MAINTAINER_TOKEN and a non-cross-origin Origin on POST /authorize, and supports deny", async () => {
    const { challenge } = await makePkce();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client",
      redirect_uri: CURSOR_CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st-auth",
    });
    const getRes = await call(`/authorize?${params.toString()}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(getRes.headers.get("Cache-Control")).toBe("no-store");
    const tx = extractTx(await getRes.text());

    const crossOrigin = await call("/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.29",
        Origin: "https://www.cursor.com",
      },
      body: new URLSearchParams({
        tx,
        action: "approve",
        maintainer_token: baseEnv.MAINTAINER_TOKEN,
      }).toString(),
    });
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toEqual({ error: "forbidden" });

    const wrongToken = await call("/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.30",
        "Sec-Fetch-Site": "same-origin",
        Origin: `https://${HOST}`,
      },
      body: new URLSearchParams({
        tx,
        action: "approve",
        maintainer_token: "wrong-token",
      }).toString(),
    });
    expect(wrongToken.status).toBe(401);
    expect(wrongToken.headers.get("Location")).toBeNull();
    expect(formActionSources(wrongToken)).toContain("https://www.cursor.com");
    expect(formActionSources(wrongToken)).toContain("https://cursor.com");
    expect(formActionSources(wrongToken)).toContain("http://localhost:8787");

    const denied = await call("/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.30",
        "Sec-Fetch-Site": "same-origin",
        Origin: `https://${HOST}`,
      },
      body: new URLSearchParams({ tx, action: "deny" }).toString(),
    });
    expect(denied.status).toBe(302);
    const denyLoc = new URL(denied.headers.get("Location")!);
    expect(denyLoc.searchParams.get("error")).toBe("access_denied");
    expect(denyLoc.searchParams.get("state")).toBe("st-auth");
  });

  it("exchanges code + PKCE verifier for access and refresh tokens, blocks replay and wrong verifier", async () => {
    const { verifier, challenge } = await makePkce();
    const code = await authorizeAndGetCode({
      clientId: "cursor-client-pkce",
      challenge,
      ip: "198.51.100.40",
    });

    const badVerifier = await call("/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.41",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "cursor-client-pkce",
        redirect_uri: CURSOR_CALLBACK,
        code_verifier: "wrong-verifier-with-enough-length-0123456789abcdef",
      }).toString(),
    });
    expect(badVerifier.status).toBe(400);

    const tokenRes = await call("/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.42",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "cursor-client-pkce",
        redirect_uri: CURSOR_CALLBACK,
        code_verifier: verifier,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get("Cache-Control")).toBe("no-store");
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
      expires_in: number;
      scope: string;
    };
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.expires_in).toBe(3600);
    expect(tokens.scope).toBe("maintainer");
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();

    const replay = await call("/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.42",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "cursor-client-pkce",
        redirect_uri: CURSOR_CALLBACK,
        code_verifier: verifier,
      }).toString(),
    });
    expect(replay.status).toBe(400);

    const refreshed = await call("/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.43",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: "cursor-client-pkce",
      }).toString(),
    });
    expect(refreshed.status).toBe(200);
    const refreshedBody = (await refreshed.json()) as { access_token: string };
    expect(refreshedBody.access_token).toBeTruthy();
  });
});

describe("maintainer OAuth consent page CSP form-action", () => {
  async function getConsentPage(opts: {
    ip?: string;
    host?: string;
    redirectUri?: string;
    over?: object;
  }): Promise<Response> {
    const { challenge } = await makePkce();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client-csp",
      redirect_uri: opts.redirectUri ?? CURSOR_CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const res = await call(
      `/authorize?${params.toString()}`,
      { headers: { "CF-Connecting-IP": opts.ip ?? "198.51.100.95" } },
      opts.over,
      opts.host,
    );
    expect(res.status).toBe(200);
    return res;
  }

  it("lists 'self' and the allowlisted redirect origins so browsers follow the post-submit 302", async () => {
    const res = await getConsentPage({});
    expect(new Set(formActionSources(res))).toEqual(
      new Set([
        "'self'",
        "https://www.cursor.com",
        "https://cursor.com",
        "http://localhost:8787",
      ]),
    );
    expect(res.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("includes OAUTH_REDIRECT_URIS origins alongside the defaults, apex for www", async () => {
    const res = await getConsentPage({
      over: {
        OAUTH_REDIRECT_URIS:
          "not-a-url, https://claude.ai/api/mcp/auth_callback, https://www.other.example/cb",
      },
    });
    expect(new Set(formActionSources(res))).toEqual(
      new Set([
        "'self'",
        "https://www.cursor.com",
        "https://cursor.com",
        "https://claude.ai",
        "https://www.other.example",
        "https://other.example",
        "http://localhost:8787",
      ]),
    );
  });

  it("includes the loopback redirect origin allowed on a dev host, without a bogus apex", async () => {
    const res = await getConsentPage({
      host: "localhost",
      redirectUri: "http://localhost:8787/oauth/callback",
    });
    expect(new Set(formActionSources(res))).toEqual(
      new Set([
        "'self'",
        "https://www.cursor.com",
        "https://cursor.com",
        "http://localhost:8787",
      ]),
    );
  });
});

describe("maintainer OAuth consent POST fetch-metadata tolerance", () => {
  async function getFreshTx(ip: string, challenge: string): Promise<string> {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client-matrix",
      redirect_uri: CURSOR_CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st-matrix",
    });
    const getRes = await call(`/authorize?${params.toString()}`, {
      headers: { "CF-Connecting-IP": ip },
    });
    expect(getRes.status).toBe(200);
    return extractTx(await getRes.text());
  }

  function postConsent(
    tx: string,
    headers: Record<string, string>,
    ip: string,
  ) {
    return call("/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": ip,
        ...headers,
      },
      body: new URLSearchParams({
        tx,
        action: "approve",
        maintainer_token: baseEnv.MAINTAINER_TOKEN,
      }).toString(),
    });
  }

  function expectCodeRedirect(res: Response) {
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("Location")!);
    expect(loc.origin + loc.pathname).toBe(CURSOR_CALLBACK);
    expect(loc.searchParams.get("code")).toBeTruthy();
    expect(loc.searchParams.get("state")).toBe("st-matrix");
  }

  const acceptedHeaders: Array<[string, Record<string, string>]> = [
    ["no fetch-metadata headers at all", {}],
    ["Sec-Fetch-Site: none with same-origin Origin", { "Sec-Fetch-Site": "none", Origin: `https://${HOST}` }],
    ["Sec-Fetch-Site: cross-site with same-origin Origin", { "Sec-Fetch-Site": "cross-site", Origin: `https://${HOST}` }],
    ["Sec-Fetch-Site: same-site with same-origin Origin", { "Sec-Fetch-Site": "same-site", Origin: `https://${HOST}` }],
    ["Sec-Fetch-Site: cross-site with no Origin", { "Sec-Fetch-Site": "cross-site" }],
    ["literal Origin: null", { Origin: "null" }],
    ["literal Origin: null with Sec-Fetch-Site: none", { Origin: "null", "Sec-Fetch-Site": "none" }],
    ["same-origin Origin alone", { Origin: `https://${HOST}` }],
  ];

  for (const [idx, [label, headers]] of acceptedHeaders.entries()) {
    it(`accepts a valid consent POST with ${label}`, async () => {
      const ip = `198.51.100.${60 + idx}`;
      const { challenge } = await makePkce();
      const tx = await getFreshTx(ip, challenge);
      expectCodeRedirect(await postConsent(tx, headers, ip));
    });
  }

  const rejectedOrigins = [
    "https://www.cursor.com",
    "https://evil.example",
    `http://${HOST}`,
  ];
  for (const origin of rejectedOrigins) {
    it(`rejects a consent POST with concrete cross-origin Origin ${origin}`, async () => {
      const ip = "198.51.100.80";
      const { challenge } = await makePkce();
      const tx = await getFreshTx(ip, challenge);
      const res = await postConsent(
        tx,
        { Origin: origin, "Sec-Fetch-Site": "cross-site" },
        ip,
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
      expect(res.headers.get("Location")).toBeNull();
    });
  }

  it("renders the consent page for an initial POST with authorize query params and no tx, even cross-origin", async () => {
    const { challenge } = await makePkce();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "cursor-client-initial-post",
      redirect_uri: CURSOR_CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st-initial",
    });
    const res = await call(`/authorize?${params.toString()}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.90",
        Origin: "https://www.cursor.com",
        "Sec-Fetch-Site": "cross-site",
      },
      body: "",
    });
    expect(res.status).toBe(200);
    const tx = extractTx(await res.text());

    const approve = await postConsent(
      tx,
      { "Sec-Fetch-Site": "none", Origin: `https://${HOST}` },
      "198.51.100.90",
    );
    expect(approve.status).toBe(302);
    const loc = new URL(approve.headers.get("Location")!);
    expect(loc.searchParams.get("state")).toBe("st-initial");
  });

  it("renders the consent page for an initial POST with params in the form body", async () => {
    const { challenge } = await makePkce();
    const res = await call("/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.91",
      },
      body: new URLSearchParams({
        response_type: "code",
        client_id: "cursor-client-form-post",
        redirect_uri: CURSOR_CALLBACK,
        code_challenge: challenge,
        code_challenge_method: "S256",
      }).toString(),
    });
    expect(res.status).toBe(200);
    extractTx(await res.text());
  });

  it("400s an initial POST with neither tx nor valid authorize params", async () => {
    const res = await call("/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.92",
      },
      body: "",
    });
    expect(res.status).toBe(400);
  });
});

describe("maintainer OAuth coexistence with Access Service Auth and surface isolation", () => {
  it("authorizes /maintainer with OAuth access token + Access JWT, fails closed without Access JWT, and isolates /admin", async () => {
    const team = "cardex.cloudflareaccess.com";
    const maintAud = "maint-aud-oauth-test";
    const { jwt, jwks } = await makeSignedAccessJwt({ team, aud: maintAud });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(jwks), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { verifier, challenge } = await makePkce();
    const code = await authorizeAndGetCode({
      clientId: "any-cf-access-client-id-string",
      challenge,
      ip: "198.51.100.50",
    });
    const tokenRes = await call("/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "198.51.100.50",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "any-cf-access-client-id-string",
        redirect_uri: CURSOR_CALLBACK,
        code_verifier: verifier,
      }).toString(),
    });
    const { access_token: accessToken } = (await tokenRes.json()) as {
      access_token: string;
    };

    const accessEnv = {
      ACCESS_TEAM: team,
      ACCESS_MAINTAINER_AUD: maintAud,
      ACCESS_AUD: "admin-aud-separate",
    };

    const noAccess = await call(
      "/maintainer",
      {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.51",
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      },
      accessEnv,
    );
    expect(noAccess.status).toBe(401);

    const withAccess = await call(
      "/maintainer",
      {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.52",
          Authorization: `Bearer ${accessToken}`,
          "Cf-Access-Jwt-Assertion": jwt,
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      },
      accessEnv,
    );
    expect(withAccess.status).toBe(200);

    const staticBearer = await call(
      "/maintainer",
      {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.53",
          Authorization: `Bearer ${baseEnv.MAINTAINER_TOKEN}`,
          "Cf-Access-Jwt-Assertion": jwt,
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      },
      accessEnv,
    );
    expect(staticBearer.status).toBe(200);

    const rotated = await call(
      "/maintainer",
      {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.54",
          Authorization: `Bearer ${accessToken}`,
          "Cf-Access-Jwt-Assertion": jwt,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
      },
      { ...accessEnv, MAINTAINER_TOKEN: "rotated-new-secret" },
    );
    expect(rotated.status).toBe(401);

    const adminAttempt = await call(
      "/admin/api/reports",
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Cf-Access-Jwt-Assertion": jwt,
        },
      },
      accessEnv,
    );
    expect(adminAttempt.status).toBe(401);
  });
});
