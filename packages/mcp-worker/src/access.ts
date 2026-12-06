// Cloudflare Access JWT verification for the /admin surface (ADR 0002).
// When ACCESS_TEAM + ACCESS_AUD are configured, the signed
// Cf-Access-Jwt-Assertion assertion is the only identity source — the
// spoofable Cf-Access-Authenticated-User-Email header is ignored. Keys come
// only from the configured team domain, never the token's own iss claim,
// so an attacker cannot point verification at their own JWKS.

const JWKS_TTL_MS = 3_600_000;

export interface AccessJwks {
  keys: (JsonWebKey & { kid?: string })[];
}

interface AccessConfig {
  ACCESS_TEAM?: string;
  ACCESS_AUD?: string;
  ACCESS_MAINTAINER_AUD?: string;
}

const jwksCache = new Map<string, { jwks: AccessJwks; at: number }>();

export function resetJwksCache(): void {
  jwksCache.clear();
}

async function loadJwks(team: string): Promise<AccessJwks | null> {
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`).catch(
    () => null,
  );
  if (!res || !res.ok) return null;
  const jwks = (await res.json().catch(() => null)) as AccessJwks | null;
  if (
    !jwks ||
    !Array.isArray(jwks.keys) ||
    !jwks.keys.every((k) => k && typeof k === "object")
  ) {
    return null;
  }
  return jwks;
}

async function fetchJwks(
  team: string,
  fresh: boolean,
): Promise<AccessJwks | null> {
  const cached = jwksCache.get(team);
  if (!fresh && cached && Date.now() - cached.at < JWKS_TTL_MS) {
    return cached.jwks;
  }
  const jwks = await loadJwks(team);
  if (!jwks) return null;
  jwksCache.set(team, { jwks, at: Date.now() });
  return jwks;
}

const b64url = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

function decodeJson<T>(s: string): T | null {
  try {
    return JSON.parse(new TextDecoder().decode(b64url(s))) as T;
  } catch {
    return null;
  }
}

interface AccessPayload {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  email?: string;
}

interface ParsedAssertion {
  header: { alg?: string; kid?: string };
  payload: AccessPayload;
  signed: string;
  sig: string;
}

function parseAssertion(assertion: string): ParsedAssertion | null {
  const parts = assertion.split(".");
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts;
  const header = decodeJson<ParsedAssertion["header"]>(head);
  const payload = decodeJson<AccessPayload>(body);
  if (!header || !payload) return null;
  if (header.alg !== "RS256" || !header.kid) return null;
  return { header, payload, signed: `${head}.${body}`, sig };
}

async function signatureValid(
  parsed: ParsedAssertion,
  jwks: AccessJwks,
): Promise<boolean> {
  const jwk = jwks.keys.find((k) => k?.kid === parsed.header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle
    .importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    )
    .catch(() => null);
  if (!key) return false;
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = b64url(parsed.sig);
  } catch {
    return false;
  }
  return crypto.subtle
    .verify(
      "RSASSA-PKCS1-v1_5",
      key,
      sig,
      new TextEncoder().encode(parsed.signed),
    )
    .catch(() => false);
}

const unexpired = (payload: AccessPayload): boolean =>
  typeof payload.exp === "number" && payload.exp * 1000 > Date.now();

const audMatches = (payload: AccessPayload, aud: string): boolean =>
  (Array.isArray(payload.aud) ? payload.aud : [payload.aud]).includes(aud);

function claimsEmail(
  payload: AccessPayload,
  opts: { aud: string; team: string; requireEmail?: boolean },
): string | null {
  if (!unexpired(payload)) return null;
  if (!audMatches(payload, opts.aud)) return null;
  if (payload.iss !== `https://${opts.team}`) return null;
  const fallback = opts.requireEmail === false ? "" : null;
  return payload.email ?? fallback;
}

// model-checked: .agents/skills/verify-access-boundary
export async function verifyAccessJwt(
  assertion: string,
  jwks: AccessJwks,
  opts: { aud: string; team: string },
): Promise<string | null> {
  const parsed = parseAssertion(assertion);
  if (!parsed || !(await signatureValid(parsed, jwks))) return null;
  return claimsEmail(parsed.payload, opts);
}

async function verifyWithFreshRetry(
  assertion: string,
  team: string,
  aud: string,
): Promise<string | null> {
  for (const fresh of [false, true]) {
    const jwks = await fetchJwks(team, fresh);
    if (!jwks) return null;
    const email = await verifyAccessJwt(assertion, jwks, { aud, team });
    if (email) return email;
  }
  return null;
}

// Returns the verified identity, or null when unconfigured or the assertion
// is absent/invalid. Retries once with a fresh JWKS — Access rotates keys.
export async function accessIdentity(
  request: Request,
  env: AccessConfig,
): Promise<string | null> {
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD) return null;
  const assertion = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!assertion) return null;
  return verifyWithFreshRetry(assertion, env.ACCESS_TEAM, env.ACCESS_AUD);
}

export async function verifyServiceTokenJwt(
  assertion: string,
  jwks: AccessJwks,
  opts: { aud: string; team: string },
): Promise<boolean> {
  const parsed = parseAssertion(assertion);
  if (!parsed || !(await signatureValid(parsed, jwks))) return false;
  return claimsEmail(parsed.payload, { ...opts, requireEmail: false }) !== null;
}

async function verifyServiceTokenWithFreshRetry(
  assertion: string,
  team: string,
  aud: string,
): Promise<boolean> {
  for (const fresh of [false, true]) {
    const jwks = await fetchJwks(team, fresh);
    if (!jwks) return false;
    if (await verifyServiceTokenJwt(assertion, jwks, { aud, team })) return true;
  }
  return false;
}

export async function accessServiceToken(
  request: Request,
  env: AccessConfig,
): Promise<boolean> {
  if (!env.ACCESS_TEAM || !env.ACCESS_MAINTAINER_AUD) return false;
  const assertion = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!assertion) return false;
  return verifyServiceTokenWithFreshRetry(
    assertion,
    env.ACCESS_TEAM,
    env.ACCESS_MAINTAINER_AUD,
  );
}
