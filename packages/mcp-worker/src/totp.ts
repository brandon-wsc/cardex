const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const MIN_SECRET_BYTES = 16;
const STEP_MS = 30_000;
const SESSION_TTL_MS = 2 * 3_600_000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const COOKIE_NAME = "cardex_admin";
const HOST_COOKIE_NAME = "__Host-cardex_admin";

const enc = new TextEncoder();

export type TotpOutcome =
  | { ok: true }
  | { ok: false; status: 401 | 429; error: string };

interface TotpStateRow {
  last_step: number;
  fail_count: number;
  locked_until: number;
}

interface SessionPayload {
  email?: string;
  exp?: number;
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

export function decodeBase32(input: string): Uint8Array<ArrayBuffer> | null {
  const clean = input.replace(/[\s=-]/g, "").toUpperCase();
  if (!clean.length) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function secretBytes(input: string): Uint8Array<ArrayBuffer> | null {
  const raw = decodeBase32(input);
  if (!raw || raw.byteLength < MIN_SECRET_BYTES) return null;
  return raw;
}

export function totpSecretReady(secretB32: string): boolean {
  return secretBytes(secretB32) !== null;
}

export async function totpCode(
  secret: Uint8Array<ArrayBuffer>,
  step: number,
): Promise<string> {
  const counter = new Uint8Array(8);
  let n = BigInt(step);
  for (let i = 7; i >= 0; i--) {
    counter[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

function codeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.subtle.timingSafeEqual(enc.encode(a), enc.encode(b));
}

export async function findMatchingStep(
  secretB32: string,
  code: string,
  nowMs = Date.now(),
): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = secretBytes(secretB32);
  if (!secret) return null;
  const baseStep = Math.floor(nowMs / STEP_MS);
  for (const skew of [-1, 0, 1]) {
    const step = baseStep + skew;
    const expected = await totpCode(secret, step);
    if (codeEqual(expected, code)) return step;
  }
  return null;
}

async function deriveSessionKey(secretB32: string): Promise<CryptoKey | null> {
  const secret = secretBytes(secretB32);
  if (!secret) return null;
  const baseKey = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const derived = await crypto.subtle.sign(
    "HMAC",
    baseKey,
    enc.encode("cardex-admin-session-v1"),
  );
  return crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signAdminSession(
  secretB32: string,
  email: string,
  nowMs = Date.now(),
): Promise<string | null> {
  const key = await deriveSessionKey(secretB32);
  if (!key) return null;
  const payload = b64urlEncode(
    enc.encode(JSON.stringify({ email, exp: nowMs + SESSION_TTL_MS })),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(payload)),
  );
  return `${payload}.${b64urlEncode(sig)}`;
}

function readCookie(header: string | null, isHttps: boolean): string | null {
  if (!header) return null;
  const target = isHttps ? HOST_COOKIE_NAME : COOKIE_NAME;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === target) return part.slice(eq + 1).trim();
  }
  return null;
}

function parseSessionPayload(
  body: string,
  expectedEmail: string,
  nowMs: number,
): boolean {
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(b64urlDecode(body)),
    ) as SessionPayload;
    if (parsed.email !== expectedEmail) return false;
    return typeof parsed.exp === "number" && parsed.exp > nowMs;
  } catch {
    return false;
  }
}

async function verifySessionSig(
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

export async function verifyAdminSession(
  secretB32: string,
  cookieHeader: string | null,
  expectedEmail: string,
  isHttps: boolean,
  nowMs = Date.now(),
): Promise<boolean> {
  const raw = readCookie(cookieHeader, isHttps);
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 2) return false;
  const key = await deriveSessionKey(secretB32);
  if (!key) return false;
  const [body, sig] = parts;
  if (!(await verifySessionSig(key, body, sig))) return false;
  return parseSessionPayload(body, expectedEmail, nowMs);
}

export function buildSessionCookie(token: string, isHttps: boolean): string {
  const name = isHttps ? HOST_COOKIE_NAME : COOKIE_NAME;
  const secure = isHttps ? "; Secure" : "";
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${name}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

async function consumeTotpStep(
  db: D1Database,
  step: number,
  nowMs: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      "UPDATE admin_totp_state SET last_step = ?, fail_count = 0, locked_until = 0 WHERE id = 1 AND last_step < ? AND locked_until <= ?",
    )
    .bind(step, step, nowMs)
    .run();
  return (res.meta.changes ?? 0) === 1;
}

async function recordTotpFailure(
  db: D1Database,
  nowMs: number,
): Promise<boolean> {
  await db
    .prepare(
      "UPDATE admin_totp_state SET locked_until = CASE WHEN fail_count + 1 >= ? THEN ? ELSE locked_until END, fail_count = CASE WHEN fail_count + 1 >= ? THEN 0 ELSE fail_count + 1 END WHERE id = 1",
    )
    .bind(MAX_FAILS, nowMs + LOCK_MS, MAX_FAILS)
    .run();
  const row = await db
    .prepare("SELECT locked_until FROM admin_totp_state WHERE id = 1")
    .first<{ locked_until: number }>();
  return (row?.locked_until ?? 0) > nowMs;
}

async function tryConsumeStep(
  db: D1Database,
  secretB32: string,
  code: string,
  lastStep: number,
  nowMs: number,
): Promise<boolean> {
  const step = await findMatchingStep(secretB32, code, nowMs);
  if (step === null || step <= lastStep) return false;
  return consumeTotpStep(db, step, nowMs);
}

export async function verifyAndConsumeTotp(
  db: D1Database,
  secretB32: string,
  code: string,
  nowMs = Date.now(),
): Promise<TotpOutcome> {
  const row = await db
    .prepare(
      "SELECT last_step, fail_count, locked_until FROM admin_totp_state WHERE id = 1",
    )
    .first<TotpStateRow>();
  if (!row) return { ok: false, status: 401, error: "bad_totp" };
  if (row.locked_until > nowMs) {
    return { ok: false, status: 429, error: "totp_locked" };
  }
  if (await tryConsumeStep(db, secretB32, code, row.last_step, nowMs)) {
    return { ok: true };
  }
  if (await recordTotpFailure(db, nowMs)) {
    return { ok: false, status: 429, error: "totp_locked" };
  }
  return { ok: false, status: 401, error: "bad_totp" };
}
