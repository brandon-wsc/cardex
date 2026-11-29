import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accessIdentity, verifyAccessJwt } from "./access";

// Specs for the admin Access JWT check (ADR 0002): the signed assertion is
// verified against pinned team keys — aud, iss, exp and signature all gate.

const enc = new TextEncoder();
const TEAM = "cardex.cloudflareaccess.com";
const AUD = "aud-tag-0123";

const b64 = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

let privateKey: CryptoKey;
let jwks: { keys: (JsonWebKey & { kid?: string })[] };

const rsaPair = () =>
  crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );

beforeAll(async () => {
  const pair = await rsaPair();
  privateKey = pair.privateKey;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  jwks = { keys: [{ ...jwk, kid: "k1" }] };
});

async function makeJwt(
  payload: Record<string, unknown>,
  key: CryptoKey = privateKey,
  kid = "k1",
): Promise<string> {
  const head = b64(
    enc.encode(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })),
  );
  const body = b64(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    enc.encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64(sig)}`;
}

const goodPayload = () => ({
  aud: AUD,
  iss: `https://${TEAM}`,
  exp: Math.floor(Date.now() / 1000) + 600,
  email: "owner@example.com",
});

describe("verifyAccessJwt", () => {
  it("returns the email claim from a valid assertion", async () => {
    const jwt = await makeJwt(goodPayload());
    const email = await verifyAccessJwt(jwt, jwks, { aud: AUD, team: TEAM });
    expect(email).toBe("owner@example.com");
  });

  it("accepts aud when the claim is an array", async () => {
    const jwt = await makeJwt({ ...goodPayload(), aud: ["other", AUD] });
    const email = await verifyAccessJwt(jwt, jwks, { aud: AUD, team: TEAM });
    expect(email).toBe("owner@example.com");
  });

  it("rejects a wrong aud, iss, kid or an expired token", async () => {
    const opts = { aud: AUD, team: TEAM };
    for (const payload of [
      { ...goodPayload(), aud: "not-our-app" },
      { ...goodPayload(), iss: "https://evil.cloudflareaccess.com" },
      { ...goodPayload(), exp: Math.floor(Date.now() / 1000) - 10 },
    ]) {
      const jwt = await makeJwt(payload);
      expect(await verifyAccessJwt(jwt, jwks, opts)).toBeNull();
    }
    const wrongKid = await makeJwt(goodPayload(), privateKey, "k2");
    expect(await verifyAccessJwt(wrongKid, jwks, opts)).toBeNull();
  });

  it("rejects a token signed by a different key", async () => {
    const pair = await rsaPair();
    const jwt = await makeJwt(goodPayload(), pair.privateKey);
    expect(
      await verifyAccessJwt(jwt, jwks, { aud: AUD, team: TEAM }),
    ).toBeNull();
  });

  it("rejects malformed assertions", async () => {
    for (const bad of ["a.b.c", "not-a-jwt", "a.b.c.d", ".."]) {
      expect(
        await verifyAccessJwt(bad, jwks, { aud: AUD, team: TEAM }),
      ).toBeNull();
    }
  });
});

describe("accessIdentity JWKS fetch and cache", () => {
  const ENV = { ACCESS_TEAM: TEAM, ACCESS_AUD: AUD };
  const req = (jwt: string) =>
    new Request("https://cardex.example/admin", {
      headers: { "Cf-Access-Jwt-Assertion": jwt },
    });
  const jwksResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

  // jwksCache is module state with no reset hook — advancing fake time
  // before each test makes the prior entry stale, so every test starts
  // from a cold cache. The step must clear the TTL plus any in-test
  // clock advance (a TTL-expiry test pushes the cache timestamp ahead).
  let now = 0;
  beforeEach(() => {
    now = Math.max(now, Date.now()) + 7_500_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("fetches JWKS once and serves the cached keys within the TTL", async () => {
    const fetchSpy = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jwksResponse(jwks)));
    vi.stubGlobal("fetch", fetchSpy);
    const jwt = await makeJwt(goodPayload());

    expect(await accessIdentity(req(jwt), ENV)).toBe("owner@example.com");
    expect(await accessIdentity(req(jwt), ENV)).toBe("owner@example.com");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      `https://${TEAM}/cdn-cgi/access/certs`,
    );
  });

  it("refetches after the TTL expires", async () => {
    const fetchSpy = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jwksResponse(jwks)));
    vi.stubGlobal("fetch", fetchSpy);
    const jwt = await makeJwt({
      ...goodPayload(),
      exp: Math.floor(Date.now() / 1000) + 7200,
    });

    expect(await accessIdentity(req(jwt), ENV)).toBe("owner@example.com");
    vi.setSystemTime(Date.now() + 3_600_001);
    expect(await accessIdentity(req(jwt), ENV)).toBe("owner@example.com");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("retries with a fresh JWKS when the token fails against cached keys", async () => {
    const rotated = await rsaPair();
    const staleJwk = await crypto.subtle.exportKey("jwk", rotated.publicKey);
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(jwksResponse({ keys: [{ ...staleJwk, kid: "k1" }] }))
      .mockResolvedValueOnce(jwksResponse(jwks));
    vi.stubGlobal("fetch", fetchSpy);
    const jwt = await makeJwt(goodPayload());

    expect(await accessIdentity(req(jwt), ENV)).toBe("owner@example.com");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("returns null when the JWKS endpoint is down, not ok, or not JSON", async () => {
    for (const impl of [
      () => Promise.reject(new TypeError("connection reset")),
      () => Promise.resolve(new Response("bad gateway", { status: 502 })),
      () => Promise.resolve(new Response("not json", { status: 200 })),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(impl));
      const jwt = await makeJwt(goodPayload());
      expect(await accessIdentity(req(jwt), ENV)).toBeNull();
    }
  });

  it("returns null instead of throwing when the JWKS body has no keys array", async () => {
    for (const body of [{}, { keys: "x" }]) {
      const fetchSpy = vi.fn().mockResolvedValue(jwksResponse(body));
      vi.stubGlobal("fetch", fetchSpy);
      const jwt = await makeJwt(goodPayload());
      await expect(accessIdentity(req(jwt), ENV)).resolves.toBeNull();
      await expect(accessIdentity(req(jwt), ENV)).resolves.toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    }
  });

  it("returns null instead of throwing when a matching key is not a usable RSA JWK", async () => {
    const ec = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const ecJwk = await crypto.subtle.exportKey("jwk", ec.publicKey);
    for (const key of [{ ...ecJwk, kid: "k1" }, { kid: "k1", kty: "RSA", alg: "RS256" }]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(jwksResponse({ keys: [key] })),
      );
      const jwt = await makeJwt(goodPayload());
      await expect(accessIdentity(req(jwt), ENV)).resolves.toBeNull();
    }
  });
});
