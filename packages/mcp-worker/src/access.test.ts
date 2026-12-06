import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessIdentity,
  accessServiceToken,
  resetJwksCache,
  verifyAccessJwt,
  verifyServiceTokenJwt,
} from "./access";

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
    const jwt = await makeJwt(goodPayload());
    const unsigned = `${jwt.slice(0, jwt.lastIndexOf("."))}.!!!`;
    expect(
      await verifyAccessJwt(unsigned, jwks, { aud: AUD, team: TEAM }),
    ).toBeNull();
  });

  it("rejects a JWKS whose keys are not objects", async () => {
    const jwt = await makeJwt(goodPayload());
    for (const bad of [{ keys: [null] }, { keys: ["x"] }]) {
      expect(
        await verifyAccessJwt(jwt, bad as unknown as typeof jwks, {
          aud: AUD,
          team: TEAM,
        }),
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

  beforeEach(() => {
    resetJwksCache();
    vi.useFakeTimers();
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

  it("keys cached JWKS by team so one team never reads another team's keys", async () => {
    const otherTeam = "other.cloudflareaccess.com";
    const otherPair = await rsaPair();
    const otherJwk = await crypto.subtle.exportKey("jwk", otherPair.publicKey);
    const otherJwks = { keys: [{ ...otherJwk, kid: "k1" }] };

    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      if (url === `https://${TEAM}/cdn-cgi/access/certs`) {
        return Promise.resolve(jwksResponse(jwks));
      }
      if (url === `https://${otherTeam}/cdn-cgi/access/certs`) {
        return Promise.resolve(jwksResponse(otherJwks));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const jwtA = await makeJwt(goodPayload());
    const forgedB = await makeJwt({
      ...goodPayload(),
      iss: `https://${otherTeam}`,
    });
    const jwtB = await makeJwt(
      { ...goodPayload(), iss: `https://${otherTeam}` },
      otherPair.privateKey,
    );

    expect(await accessIdentity(req(jwtA), ENV)).toBe("owner@example.com");
    expect(
      await accessIdentity(req(forgedB), { ACCESS_TEAM: otherTeam, ACCESS_AUD: AUD }),
    ).toBeNull();
    expect(
      await accessIdentity(req(jwtB), { ACCESS_TEAM: otherTeam, ACCESS_AUD: AUD }),
    ).toBe("owner@example.com");
    expect(await accessIdentity(req(jwtA), ENV)).toBe("owner@example.com");
    expect(fetchSpy).toHaveBeenCalledTimes(3);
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
    for (const body of [{}, { keys: "x" }, { keys: [null] }]) {
      resetJwksCache();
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
      resetJwksCache();
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(jwksResponse({ keys: [key] })),
      );
      const jwt = await makeJwt(goodPayload());
      await expect(accessIdentity(req(jwt), ENV)).resolves.toBeNull();
    }
  });
});

describe("verifyServiceTokenJwt & accessServiceToken", () => {
  const MAINT_AUD = "maint-aud-456";
  const MAINT_ENV = { ACCESS_TEAM: TEAM, ACCESS_MAINTAINER_AUD: MAINT_AUD };
  const servicePayload = () => ({
    aud: MAINT_AUD,
    iss: `https://${TEAM}`,
    exp: Math.floor(Date.now() / 1000) + 600,
  });

  const serviceReq = (jwt?: string) =>
    new Request("https://cardex.example/maintainer", {
      headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {},
    });

  beforeEach(() => {
    resetJwksCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts a valid service token assertion with no email claim", async () => {
    const jwt = await makeJwt(servicePayload());
    expect(
      await verifyServiceTokenJwt(jwt, jwks, { aud: MAINT_AUD, team: TEAM }),
    ).toBe(true);
  });

  it("rejects an assertion minted for the admin aud", async () => {
    const jwt = await makeJwt({ ...servicePayload(), aud: AUD });
    expect(
      await verifyServiceTokenJwt(jwt, jwks, { aud: MAINT_AUD, team: TEAM }),
    ).toBe(false);
  });

  it("verifies via JWKS and fails closed when config or assertion is missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(jwks), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
    );
    const jwt = await makeJwt(servicePayload());
    expect(await accessServiceToken(serviceReq(jwt), MAINT_ENV)).toBe(true);
    expect(await accessServiceToken(serviceReq(), MAINT_ENV)).toBe(false);
    expect(
      await accessServiceToken(serviceReq(jwt), { ACCESS_MAINTAINER_AUD: MAINT_AUD }),
    ).toBe(false);
  });
});
