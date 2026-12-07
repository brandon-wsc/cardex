import { overLimit, rateLimited } from "./ratelimit.js";

const OAUTH_SCOPE = "maintainer";
const DEFAULT_REDIRECT_URIS = [
  "https://www.cursor.com/agents/mcp/oauth/callback",
];
const TX_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 60_000;
const ACCESS_TTL_MS = 3_600_000;
const REFRESH_TTL_MS = 30 * 86_400_000;
const MAX_CONSUMED_CODES = 500;

const KEY_TX = "cardex-maintainer-oauth-tx-v1";
const KEY_CODE = "cardex-maintainer-oauth-code-v1";
const KEY_ACCESS = "cardex-maintainer-oauth-access-v1";
const KEY_REFRESH = "cardex-maintainer-oauth-refresh-v1";

const CLIENT_ID_RE = /^[\x21-\x7e]{1,256}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const enc = new TextEncoder();
const dec = new TextDecoder();
const consumedCodes = new Map<string, number>();

export const OAUTH_PATHS = new Set([
  "/.well-known/oauth-protected-resource/maintainer",
  "/.well-known/oauth-authorization-server",
  "/authorize",
  "/token",
  "/register",
]);

interface TxPayload {
  typ: "tx";
  cid: string;
  ruri: string;
  cc: string;
  aud: string;
  state: string;
  exp: number;
}

interface CodePayload {
  typ: "code";
  jti: string;
  cid: string;
  ruri: string;
  cc: string;
  aud: string;
  scp: string;
  iat: number;
  exp: number;
}

interface TokenPayload {
  typ: "access" | "refresh";
  sub: string;
  cid: string;
  aud: string;
  scp: string;
  iat: number;
  exp: number;
}

interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  aud: string;
}

export interface OAuthHandlerOptions {
  ip: string;
  allowLoopback: boolean;
  authRateLimit: number;
  authRateWindowMs: number;
}

export interface OAuthEnv {
  MAINTAINER_TOKEN?: string;
  OAUTH_REDIRECT_URIS?: string;
}

const b64urlEncode = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const b64urlDecode = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

async function readFormBody(request: Request): Promise<URLSearchParams> {
  const raw = dec.decode(await request.arrayBuffer());
  return new URLSearchParams(raw);
}

function timingSafeTextEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.byteLength !== y.byteLength) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}

async function deriveKey(secret: string, domain: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const derived = await crypto.subtle.sign("HMAC", baseKey, enc.encode(domain));
  return crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signPayload(
  secret: string,
  domain: string,
  payload: object,
): Promise<string> {
  const key = await deriveKey(secret, domain);
  const body = b64urlEncode(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(body)),
  );
  return `${body}.${b64urlEncode(sig)}`;
}

async function verifySignature(
  key: CryptoKey,
  body: string,
  sig: string,
): Promise<boolean> {
  try {
    return await crypto.subtle.verify(
      "HMAC",
      key,
      b64urlDecode(sig),
      enc.encode(body),
    );
  } catch {
    return false;
  }
}

function decodeUnexpired<T extends { exp?: number }>(
  body: string,
  nowMs: number,
): T | null {
  try {
    const parsed = JSON.parse(dec.decode(b64urlDecode(body))) as T;
    return typeof parsed.exp === "number" && parsed.exp > nowMs ? parsed : null;
  } catch {
    return null;
  }
}

async function verifyPayload<T extends { exp?: number }>(
  secret: string,
  domain: string,
  token: string,
  nowMs = Date.now(),
): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const key = await deriveKey(secret, domain);
  if (!(await verifySignature(key, parts[0], parts[1]))) return null;
  return decodeUnexpired<T>(parts[0], nowMs);
}

async function sha256B64url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(input));
  return b64urlEncode(new Uint8Array(digest));
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const maintainerResource = (url: URL): string => `${url.origin}/maintainer`;

export function bearerChallengeHeader(url: URL): string {
  return `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/maintainer"`;
}

function parseHttpsUri(raw: string): string | null {
  const trimmed = raw.trim();
  const parsed = trimmed ? URL.parse(trimmed) : null;
  return parsed?.protocol === "https:" ? trimmed : null;
}

function parseExtraRedirectUris(csv: string | undefined): string[] {
  if (!csv) return [];
  return csv.split(",").map(parseHttpsUri).filter((u): u is string => u !== null);
}

function isLoopbackHttp(uri: string): boolean {
  const parsed = URL.parse(uri);
  return (
    parsed !== null &&
    parsed.protocol === "http:" &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  );
}

function allowedRedirectUris(extraCsv: string | undefined): string[] {
  return [...DEFAULT_REDIRECT_URIS, ...parseExtraRedirectUris(extraCsv)];
}

function allowedRedirectUri(
  uri: string,
  allowLoopback: boolean,
  extraCsv: string | undefined,
): boolean {
  if (allowedRedirectUris(extraCsv).includes(uri)) return true;
  return allowLoopback && isLoopbackHttp(uri);
}

const normalizeTarget = (raw: string): string => raw.replace(/\/+$/, "");

function oauthErrorRedirect(
  redirectUri: string,
  error: string,
  state: string,
): Response {
  const target = new URL(redirectUri);
  target.searchParams.set("error", error);
  if (state) target.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: { Location: target.toString(), "Cache-Control": "no-store" },
  });
}

function oauthJson(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...extraHeaders,
    },
  });
}

const metadataCors = { "Access-Control-Allow-Origin": "*" };

function handleMetadataRoute(request: Request, build: () => Response): Response {
  if (request.method === "GET" || request.method === "HEAD") return build();
  return new Response("Method not allowed", { status: 405 });
}

function handleProtectedResourceMetadata(request: Request, url: URL): Response {
  return handleMetadataRoute(request, () =>
    oauthJson(
      {
        resource: maintainerResource(url),
        authorization_servers: [url.origin],
        bearer_methods_supported: ["header"],
        scopes_supported: [OAUTH_SCOPE],
      },
      200,
      metadataCors,
    ),
  );
}

function handleAuthorizationServerMetadata(request: Request, url: URL): Response {
  return handleMetadataRoute(request, () =>
    oauthJson(
      {
        issuer: url.origin,
        authorization_endpoint: `${url.origin}/authorize`,
        token_endpoint: `${url.origin}/token`,
        registration_endpoint: `${url.origin}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: [OAUTH_SCOPE],
      },
      200,
      metadataCors,
    ),
  );
}

interface RegisterBody {
  client_name?: unknown;
  redirect_uris?: unknown;
  token_endpoint_auth_method?: unknown;
}

function isAllowedRedirectEntry(
  item: unknown,
  allowLoopback: boolean,
  extraCsv: string | undefined,
): item is string {
  return typeof item === "string" && allowedRedirectUri(item, allowLoopback, extraCsv);
}

function validateRegisterRedirects(
  uris: unknown,
  allowLoopback: boolean,
  extraCsv: string | undefined,
): string[] | null {
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) return null;
  return uris.every((item) => isAllowedRedirectEntry(item, allowLoopback, extraCsv))
    ? (uris as string[])
    : null;
}

function registerAuthMethodValid(body: RegisterBody): boolean {
  return (
    body.token_endpoint_auth_method === undefined ||
    body.token_endpoint_auth_method === "none"
  );
}

function buildRegisteredClient(body: RegisterBody, redirects: string[]): Response {
  const clientName =
    typeof body.client_name === "string" ? body.client_name.slice(0, 100) : "MCP Client";
  return oauthJson(
    {
      client_id: `cardex_mcp_${randomHex(16)}`,
      client_name: clientName,
      redirect_uris: redirects,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

function parseRegisterBody(raw: unknown): RegisterBody | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as RegisterBody;
  return registerAuthMethodValid(body) ? body : null;
}

async function handleRegister(
  request: Request,
  env: OAuthEnv,
  opts: OAuthHandlerOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return oauthJson({ error: "invalid_request" }, 405);
  }
  const regKey = `maint-oauth-reg:${opts.ip}`;
  if (rateLimited(regKey, opts.authRateLimit * 3, opts.authRateWindowMs)) {
    return new Response("Too many requests", { status: 429 });
  }
  const body = parseRegisterBody(await request.json().catch(() => null));
  if (!body) {
    return oauthJson({ error: "invalid_client_metadata" }, 400);
  }
  const redirects = validateRegisterRedirects(
    body.redirect_uris,
    opts.allowLoopback,
    env.OAUTH_REDIRECT_URIS,
  );
  return redirects
    ? buildRegisteredClient(body, redirects)
    : oauthJson({ error: "invalid_redirect_uri" }, 400);
}

type AuthorizeValidation =
  | { kind: "bad"; message: string }
  | { kind: "redirect"; response: Response }
  | { kind: "ok"; params: AuthorizeParams };

function checkScopeParam(
  params: URLSearchParams,
  redirectUri: string,
  state: string,
): Response | null {
  const scope = params.get("scope");
  if (!scope || scope === OAUTH_SCOPE) return null;
  return oauthErrorRedirect(redirectUri, "invalid_scope", state);
}

function checkResourceParam(
  params: URLSearchParams,
  redirectUri: string,
  state: string,
  aud: string,
): Response | null {
  const resource = params.get("resource");
  if (!resource || normalizeTarget(resource) === aud) return null;
  return oauthErrorRedirect(redirectUri, "invalid_target", state);
}

function checkAuthorizeRequired(
  params: URLSearchParams,
  redirectUri: string,
  state: string,
): { codeChallenge: string } | Response {
  if (params.get("response_type") !== "code") {
    return oauthErrorRedirect(redirectUri, "unsupported_response_type", state);
  }
  const codeChallenge = params.get("code_challenge") ?? "";
  const method = params.get("code_challenge_method") ?? "";
  if (method !== "S256" || !CHALLENGE_RE.test(codeChallenge)) {
    return oauthErrorRedirect(redirectUri, "invalid_request", state);
  }
  return { codeChallenge };
}

function validateClientAndRedirect(
  params: URLSearchParams,
  allowLoopback: boolean,
  extraCsv: string | undefined,
): { clientId: string; redirectUri: string } | { kind: "bad"; message: string } {
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!CLIENT_ID_RE.test(clientId)) {
    return { kind: "bad", message: "Invalid or missing client_id." };
  }
  if (!allowedRedirectUri(redirectUri, allowLoopback, extraCsv)) {
    return { kind: "bad", message: "Redirect URI is not allowed." };
  }
  return { clientId, redirectUri };
}

function validateAuthorizeQuery(
  params: URLSearchParams,
  url: URL,
  allowLoopback: boolean,
  extraCsv: string | undefined,
): AuthorizeValidation {
  const base = validateClientAndRedirect(params, allowLoopback, extraCsv);
  if ("kind" in base) return base;
  const state = (params.get("state") ?? "").slice(0, 512);
  const reqCheck = checkAuthorizeRequired(params, base.redirectUri, state);
  if (reqCheck instanceof Response) return { kind: "redirect", response: reqCheck };
  const aud = maintainerResource(url);
  const optErr =
    checkScopeParam(params, base.redirectUri, state) ??
    checkResourceParam(params, base.redirectUri, state, aud);
  if (optErr) return { kind: "redirect", response: optErr };
  return {
    kind: "ok",
    params: {
      clientId: base.clientId,
      redirectUri: base.redirectUri,
      codeChallenge: reqCheck.codeChallenge,
      state,
      aud,
    },
  };
}

const CONSENT_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

// Chrome and Safari block a cross-origin 302 that answers a form POST when
// form-action only names 'self' — the consent submit then looks like a no-op
// and the client never reaches its callback with the auth code. form-action
// therefore lists every origin an approved /authorize request may redirect
// to: the allowlist plus this request's (already validated) redirect_uri,
// which is what covers loopback callbacks on dev hosts. The directive polices
// the whole post-submit redirect chain, so each www.* origin also contributes
// its apex — Cursor's www.cursor.com callback 308s to cursor.com. Cursor's
// official callback may in turn 302 the browser to the agent's loopback
// listener, so http://localhost:8787 is listed as well; without it the chain
// stops at that hop.
function consentFormAction(
  extraCsv: string | undefined,
  redirectUri: string,
): string {
  const sources = new Set<string>(["'self'", "http://localhost:8787"]);
  for (const uri of [...allowedRedirectUris(extraCsv), redirectUri]) {
    const url = URL.parse(uri);
    if (!url || url.origin === "null") continue;
    sources.add(url.origin);
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice("www.".length);
      sources.add(url.origin);
    }
  }
  return [...sources].join(" ");
}

function renderConsentPage(
  params: AuthorizeParams,
  tx: string,
  extraCsv: string | undefined,
  status = 200,
  error?: string,
): Response {
  const errHtml = error ? `<p class="err">${escapeHtml(error)}</p>` : "";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize TapClause Maintainer MCP</title>
<style>body{font-family:system-ui,sans-serif;max-width:460px;margin:48px auto;padding:0 16px;color:#111}
.card{border:1px solid #ddd;border-radius:8px;padding:20px}dl{font-size:14px}dt{font-weight:600;margin-top:8px}
dd{margin:2px 0 0;word-break:break-all;color:#444}input{width:100%;box-sizing:border-box;padding:10px;margin:12px 0;font-size:14px}
.row{display:flex;gap:8px}button{padding:10px 16px;font-size:14px;cursor:pointer}.err{color:#b00020;font-size:14px}</style></head>
<body><div class="card"><h1>Authorize Maintainer MCP</h1>
<p>Approve OAuth access to <code>${escapeHtml(params.aud)}</code> (scope: <code>${OAUTH_SCOPE}</code>). Cloudflare Access Service Auth remains required on <code>/maintainer</code>; this never grants <code>/admin</code> approval access.</p>
<dl><dt>Client ID</dt><dd>${escapeHtml(params.clientId)}</dd>
<dt>Redirect URI</dt><dd>${escapeHtml(params.redirectUri)}</dd></dl>${errHtml}
<form method="POST" action="/authorize">
<input type="hidden" name="tx" value="${escapeHtml(tx)}">
<label for="token">Maintainer Token</label>
<input id="token" type="password" name="maintainer_token" autocomplete="current-password" required>
<div class="row"><button type="submit" name="action" value="approve">Authorize</button>
<button type="submit" name="action" value="deny" formnovalidate>Cancel</button></div>
</form></div></body></html>`;
  return new Response(html, {
    status,
    headers: {
      ...CONSENT_HEADERS,
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${consentFormAction(extraCsv, params.redirectUri)}; frame-ancestors 'none'`,
    },
  });
}

async function respondWithConsent(
  checked: AuthorizeValidation,
  secret: string,
  extraCsv: string | undefined,
): Promise<Response> {
  if (checked.kind === "bad") {
    return new Response(checked.message, {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (checked.kind === "redirect") return checked.response;
  const tx = await signPayload(secret, KEY_TX, {
    typ: "tx",
    cid: checked.params.clientId,
    ruri: checked.params.redirectUri,
    cc: checked.params.codeChallenge,
    aud: checked.params.aud,
    state: checked.params.state,
    exp: Date.now() + TX_TTL_MS,
  } satisfies TxPayload);
  return renderConsentPage(checked.params, tx, extraCsv);
}

async function handleAuthorizeGet(
  url: URL,
  secret: string,
  env: OAuthEnv,
  opts: OAuthHandlerOptions,
): Promise<Response> {
  const checked = validateAuthorizeQuery(
    url.searchParams,
    url,
    opts.allowLoopback,
    env.OAUTH_REDIRECT_URIS,
  );
  return respondWithConsent(checked, secret, env.OAUTH_REDIRECT_URIS);
}

async function issueAuthCodeRedirect(
  secret: string,
  tx: TxPayload,
): Promise<Response> {
  const now = Date.now();
  const code = await signPayload(secret, KEY_CODE, {
    typ: "code",
    jti: randomHex(16),
    cid: tx.cid,
    ruri: tx.ruri,
    cc: tx.cc,
    aud: tx.aud,
    scp: OAUTH_SCOPE,
    iat: now,
    exp: now + CODE_TTL_MS,
  } satisfies CodePayload);
  const target = new URL(tx.ruri);
  target.searchParams.set("code", code);
  if (tx.state) target.searchParams.set("state", tx.state);
  return new Response(null, {
    status: 302,
    headers: { Location: target.toString(), "Cache-Control": "no-store" },
  });
}

function authorizeApprovalResponse(
  form: URLSearchParams,
  tx: TxPayload,
  txRaw: string,
  secret: string,
  opts: OAuthHandlerOptions,
  extraCsv: string | undefined,
): Promise<Response> | Response {
  const authKey = `maint-auth:${opts.ip}`;
  if (overLimit(authKey, opts.authRateLimit)) {
    return new Response("Too many requests", { status: 429 });
  }
  const submitted = form.get("maintainer_token") ?? "";
  if (timingSafeTextEqual(submitted, secret)) {
    return issueAuthCodeRedirect(secret, tx);
  }
  rateLimited(authKey, opts.authRateLimit, opts.authRateWindowMs);
  return renderConsentPage(
    {
      clientId: tx.cid,
      redirectUri: tx.ruri,
      codeChallenge: tx.cc,
      state: tx.state,
      aud: tx.aud,
    },
    txRaw,
    extraCsv,
    401,
    "Invalid maintainer token.",
  );
}

// Consent-submit CSRF gate: Origin is the authority. Direct cross-site form
// POSTs carry the attacker's concrete Origin, so those are rejected. Missing
// Origin and the literal "null" come from in-app webviews (Cursor / Grok Bot
// connect cards) submitting the same-origin form — relayed cross-site posts
// can arrive the same way and are deliberately accepted (ADR 0041), since
// Sec-Fetch-Site is unreliable there and the signed tx plus the maintainer
// token itself bind the approval.
function consentPostOriginAllowed(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  return origin === null || origin === "null" || origin === url.origin;
}

function mergedAuthorizeParams(url: URL, form: URLSearchParams): URLSearchParams {
  const merged = new URLSearchParams(url.search);
  for (const [key, value] of form) merged.set(key, value);
  return merged;
}

function handleAuthorizeInitialPost(
  url: URL,
  form: URLSearchParams,
  secret: string,
  env: OAuthEnv,
  opts: OAuthHandlerOptions,
): Promise<Response> {
  const checked = validateAuthorizeQuery(
    mergedAuthorizeParams(url, form),
    url,
    opts.allowLoopback,
    env.OAUTH_REDIRECT_URIS,
  );
  return respondWithConsent(checked, secret, env.OAUTH_REDIRECT_URIS);
}

async function handleAuthorizePost(
  request: Request,
  url: URL,
  secret: string,
  env: OAuthEnv,
  opts: OAuthHandlerOptions,
): Promise<Response> {
  const form = await readFormBody(request);
  const txRaw = form.get("tx") ?? "";
  if (!txRaw) return handleAuthorizeInitialPost(url, form, secret, env, opts);
  if (!consentPostOriginAllowed(request, url)) {
    return oauthJson({ error: "forbidden" }, 403);
  }
  return handleConsentSubmit(form, txRaw, secret, opts, env.OAUTH_REDIRECT_URIS);
}

async function handleConsentSubmit(
  form: URLSearchParams,
  txRaw: string,
  secret: string,
  opts: OAuthHandlerOptions,
  extraCsv: string | undefined,
): Promise<Response> {
  const tx = await verifyPayload<TxPayload>(secret, KEY_TX, txRaw);
  if (!tx || tx.typ !== "tx") {
    return new Response("Authorization session expired or invalid.", {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (form.get("action") === "deny") {
    return oauthErrorRedirect(tx.ruri, "access_denied", tx.state);
  }
  return authorizeApprovalResponse(form, tx, txRaw, secret, opts, extraCsv);
}

function pruneConsumedCodes(nowMs: number): void {
  for (const [jti, exp] of consumedCodes) {
    if (exp <= nowMs) consumedCodes.delete(jti);
  }
}

function consumeCodeJti(jti: string, exp: number, nowMs: number): boolean {
  pruneConsumedCodes(nowMs);
  if (consumedCodes.has(jti)) return false;
  if (consumedCodes.size >= MAX_CONSUMED_CODES) {
    const oldest = consumedCodes.keys().next().value;
    if (oldest !== undefined) consumedCodes.delete(oldest);
  }
  consumedCodes.set(jti, exp);
  return true;
}

async function issueTokenPair(
  secret: string,
  cid: string,
  aud: string,
): Promise<Response> {
  const now = Date.now();
  const accessToken = await signPayload(secret, KEY_ACCESS, {
    typ: "access",
    sub: "maintainer-oauth",
    cid,
    aud,
    scp: OAUTH_SCOPE,
    iat: now,
    exp: now + ACCESS_TTL_MS,
  } satisfies TokenPayload);
  const refreshToken = await signPayload(secret, KEY_REFRESH, {
    typ: "refresh",
    sub: "maintainer-oauth",
    cid,
    aud,
    scp: OAUTH_SCOPE,
    iat: now,
    exp: now + REFRESH_TTL_MS,
  } satisfies TokenPayload);
  return oauthJson({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope: OAUTH_SCOPE,
  });
}

function resourceMatches(form: URLSearchParams, expectedAud: string): boolean {
  const resource = form.get("resource");
  return !resource || normalizeTarget(resource) === expectedAud;
}

function codeMatchesRequest(
  payload: CodePayload,
  form: URLSearchParams,
  expectedAud: string,
): boolean {
  if (payload.typ !== "code" || payload.aud !== expectedAud) return false;
  if (payload.cid !== form.get("client_id")) return false;
  return payload.ruri === form.get("redirect_uri") && resourceMatches(form, expectedAud);
}

async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!VERIFIER_RE.test(verifier)) return false;
  return timingSafeTextEqual(await sha256B64url(verifier), challenge);
}

async function loadValidCode(
  form: URLSearchParams,
  aud: string,
  secret: string,
  now: number,
): Promise<CodePayload | null> {
  const payload = await verifyPayload<CodePayload>(
    secret,
    KEY_CODE,
    form.get("code") ?? "",
    now,
  );
  return payload && codeMatchesRequest(payload, form, aud) ? payload : null;
}

async function exchangeAuthCode(
  form: URLSearchParams,
  url: URL,
  secret: string,
): Promise<Response> {
  const now = Date.now();
  const aud = maintainerResource(url);
  const payload = await loadValidCode(form, aud, secret, now);
  if (!payload) return oauthJson({ error: "invalid_grant" }, 400);
  const verifierOk = await pkceMatches(form.get("code_verifier") ?? "", payload.cc);
  if (!verifierOk || !consumeCodeJti(payload.jti, payload.exp, now)) {
    return oauthJson({ error: "invalid_grant" }, 400);
  }
  return issueTokenPair(secret, payload.cid, aud);
}

function refreshMatches(
  payload: TokenPayload | null,
  form: URLSearchParams,
  aud: string,
): payload is TokenPayload {
  if (!payload || payload.typ !== "refresh" || payload.aud !== aud) return false;
  const clientId = form.get("client_id");
  return !clientId || clientId === payload.cid;
}

async function exchangeRefreshToken(
  form: URLSearchParams,
  url: URL,
  secret: string,
): Promise<Response> {
  const token = form.get("refresh_token") ?? "";
  const payload = await verifyPayload<TokenPayload>(secret, KEY_REFRESH, token);
  const aud = maintainerResource(url);
  if (!refreshMatches(payload, form, aud)) {
    return oauthJson({ error: "invalid_grant" }, 400);
  }
  if (!resourceMatches(form, aud)) {
    return oauthJson({ error: "invalid_target" }, 400);
  }
  return issueTokenPair(secret, payload.cid, aud);
}

function dispatchTokenGrant(
  form: URLSearchParams,
  url: URL,
  secret: string,
): Promise<Response> | Response {
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") {
    return exchangeAuthCode(form, url, secret);
  }
  if (grantType === "refresh_token") {
    return exchangeRefreshToken(form, url, secret);
  }
  return oauthJson({ error: "unsupported_grant_type" }, 400);
}

async function handleToken(
  request: Request,
  url: URL,
  secret: string,
  opts: OAuthHandlerOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return oauthJson({ error: "invalid_request" }, 405);
  }
  const authKey = `maint-auth:${opts.ip}`;
  if (overLimit(authKey, opts.authRateLimit)) {
    return new Response("Too many requests", { status: 429 });
  }
  const form = await readFormBody(request);
  const res = await dispatchTokenGrant(form, url, secret);
  if (res.status >= 400) {
    rateLimited(authKey, opts.authRateLimit, opts.authRateWindowMs);
  }
  return res;
}

export async function verifyMaintainerAccessToken(
  authHeader: string | null,
  secret: string,
  expectedAud: string,
): Promise<boolean> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice("Bearer ".length);
  const payload = await verifyPayload<TokenPayload>(secret, KEY_ACCESS, token);
  return (
    payload !== null &&
    payload.typ === "access" &&
    payload.aud === expectedAud &&
    payload.scp === OAUTH_SCOPE
  );
}

function handleAuthorize(
  request: Request,
  url: URL,
  secret: string,
  env: OAuthEnv,
  opts: OAuthHandlerOptions,
): Promise<Response> | Response {
  if (request.method === "GET") return handleAuthorizeGet(url, secret, env, opts);
  if (request.method === "POST") return handleAuthorizePost(request, url, secret, env, opts);
  return new Response("Method not allowed", { status: 405 });
}

export async function handleMaintainerOAuth(
  request: Request,
  env: OAuthEnv,
  url: URL,
  opts: OAuthHandlerOptions,
): Promise<Response> {
  const secret = env.MAINTAINER_TOKEN;
  if (!secret) return new Response("Not found", { status: 404 });
  switch (url.pathname) {
    case "/.well-known/oauth-protected-resource/maintainer":
      return handleProtectedResourceMetadata(request, url);
    case "/.well-known/oauth-authorization-server":
      return handleAuthorizationServerMetadata(request, url);
    case "/register":
      return handleRegister(request, env, opts);
    case "/token":
      return handleToken(request, url, secret, opts);
    default:
      return handleAuthorize(request, url, secret, env, opts);
  }
}
