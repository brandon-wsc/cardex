import {
  applyD1Migrations,
  createExecutionContext,
  env,
} from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { resetJwksCache } from "./access";
import worker from "./index";
import { maintainerOAuthFlow } from "./maintainer-oauth.test-helpers";
import { decodeBase32, totpCode } from "./totp";

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

const baseEnv = {
  DB: env.DB,
  MAINTAINER_TOKEN: "test-token",
  ADMIN_EMAIL: "owner@example.com",
  DEV_ADMIN_EMAIL: "owner@example.com",
  ASSETS: { fetch: () => Promise.resolve(new Response("asset")) },
};

function call(
  path: string,
  init?: RequestInit,
  over?: object,
  host = "cardex.test",
) {
  return worker.fetch(
    new Request(`https://${host}${path}`, init),
    { ...baseEnv, ...over } as unknown as Env,
    createExecutionContext(),
  );
}

const oauth = maintainerOAuthFlow(call, {
  maintainerToken: baseEnv.MAINTAINER_TOKEN,
  host: "cardex.test",
});

const post = (body: unknown, headers?: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

describe("maintainer auth", () => {
  it("401s a bad bearer, passes a good one on loopback, and lockouts repeated failures", async () => {
    const ip = { "CF-Connecting-IP": "10.0.0.1" };
    const bad = await call(
      "/maintainer",
      { headers: { ...ip, Authorization: "Bearer wrong" } },
      undefined,
      "localhost",
    );
    expect(bad.status).toBe(401);

    for (let i = 0; i < 10; i++) {
      await call(
        "/maintainer",
        { headers: { ...ip, Authorization: `Bearer wrong${i}` } },
        undefined,
        "localhost",
      );
    }
    const locked = await call(
      "/maintainer",
      { headers: { ...ip, Authorization: "Bearer test-token" } },
      undefined,
      "localhost",
    );
    expect(locked.status).toBe(429);

    const good = await call(
      "/maintainer",
      {
        headers: {
          "CF-Connecting-IP": "10.0.0.2",
          Authorization: "Bearer test-token",
        },
      },
      undefined,
      "localhost",
    );
    expect([401, 429]).not.toContain(good.status);
  });

  it("404s the maintainer surface when MAINTAINER_TOKEN is unset", async () => {
    const res = await call("/maintainer", undefined, {
      MAINTAINER_TOKEN: undefined,
    });
    expect(res.status).toBe(404);
  });

  it("fails closed on a routable host or partial Access config when ACCESS_MAINTAINER_AUD is unset", async () => {
    const routable = await call("/maintainer", {
      headers: {
        "CF-Connecting-IP": "10.0.0.30",
        Authorization: "Bearer test-token",
      },
    });
    expect(routable.status).toBe(401);

    const partialConfig = await call(
      "/maintainer",
      {
        headers: {
          "CF-Connecting-IP": "10.0.0.31",
          Authorization: "Bearer test-token",
        },
      },
      { ACCESS_TEAM: "cardex.cloudflareaccess.com" },
      "localhost",
    );
    expect(partialConfig.status).toBe(401);
  });

  it("requires Access Service Token assertion when ACCESS_MAINTAINER_AUD is set", async () => {
    const res = await call(
      "/maintainer",
      {
        headers: {
          "CF-Connecting-IP": "10.0.0.3",
          Authorization: "Bearer test-token",
        },
      },
      {
        ACCESS_TEAM: "cardex.cloudflareaccess.com",
        ACCESS_MAINTAINER_AUD: "maint-aud-456",
      },
    );
    expect(res.status).toBe(401);
  });

  it("authorizes an OAuth access token without Access headers when ACCESS_MAINTAINER_AUD is set", async () => {
    const accessToken = await oauth.mintAccessToken({
      clientId: "cursor-client-oauth",
      ip: "203.0.113.10",
    });
    const res = await call(
      "/maintainer",
      {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "10.0.0.60",
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      },
      {
        ACCESS_TEAM: "cardex.cloudflareaccess.com",
        ACCESS_MAINTAINER_AUD: "maint-aud-456",
      },
    );
    expect(res.status).toBe(200);
  });

  it("still 401s a garbage bearer without Access headers", async () => {
    const res = await call(
      "/maintainer",
      {
        headers: {
          "CF-Connecting-IP": "10.0.0.61",
          Authorization: "Bearer definitely-not-a-token",
        },
      },
      {
        ACCESS_TEAM: "cardex.cloudflareaccess.com",
        ACCESS_MAINTAINER_AUD: "maint-aud-456",
      },
    );
    expect(res.status).toBe(401);
  });
});

describe("admin identity", () => {
  it("keeps report review behind admin identity", async () => {
    const noIdentity = await call("/admin/api/reports", undefined, {
      DEV_ADMIN_EMAIL: undefined,
    });
    expect(noIdentity.status).toBe(401);

    const owner = await call(
      "/admin/api/reports",
      { headers: { "Cf-Access-Authenticated-User-Email": "owner@example.com" } },
      { DEV_ADMIN_EMAIL: undefined },
      "localhost",
    );
    expect(owner.status).toBe(200);
    const body = await owner.json() as { reports: { id: string }[] };
    expect(body.reports.map((report) => report.id)).toContain("rpt_seed_001");
  });

  it("honors limit and offset on the reports list and returns its total", async () => {
    const page = await call(
      "/admin/api/reports?limit=1&offset=1",
      undefined,
      undefined,
      "localhost",
    );
    const body = (await page.json()) as {
      total: number;
      reports: unknown[];
    };
    expect(body.total).toBe(1);
    expect(body.reports).toHaveLength(0);
  });

  it("honors the before/before_id keyset cursor on the reports list", async () => {
    const page = await call(
      "/admin/api/reports" +
        "?before=2026-10-31T16%3A44%3A00Z&before_id=rpt_seed_001",
      undefined,
      undefined,
      "localhost",
    );
    const body = (await page.json()) as { reports: unknown[] };
    expect(body.reports).toHaveLength(0);
  });

  it("400s a half keyset cursor on the reports list", async () => {
    for (const qs of [
      "?before=2026-10-31T16%3A44%3A00Z",
      "?before_id=rpt_seed_001",
    ]) {
      const res = await call(`/admin/api/reports${qs}`, undefined, undefined, "localhost");
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toBe("invalid_cursor");
    }
  });

  it("rejects a spoofed identity header off-localhost without the dev gate", async () => {
    const res = await call(
      "/admin/api/reports",
      { headers: { "Cf-Access-Authenticated-User-Email": "owner@example.com" } },
      { DEV_ADMIN_EMAIL: undefined },
    );
    expect(res.status).toBe(401);
  });

  it("does not mint an identity from DEV_ADMIN_EMAIL off-localhost", async () => {
    const res = await call("/admin/api/me");
    expect(res.status).toBe(401);
  });

  it("allows the dev identity on localhost without any flag", async () => {
    const res = await call(
      "/admin/api/me",
      undefined,
      undefined,
      "localhost",
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      email: "owner@example.com",
    });
  });

  it("allows the dev identity off-localhost when ALLOW_DEV_IDENTITY is set", async () => {
    const res = await call(
      "/admin/api/me",
      undefined,
      { ALLOW_DEV_IDENTITY: "true" },
    );
    expect(res.status).toBe(200);
  });

  it("rejects an authenticated identity that is not the owner", async () => {
    const res = await call("/admin/api/reports", {
      headers: {
        "CF-Connecting-IP": "10.0.0.10",
        "Cf-Access-Authenticated-User-Email": "intruder@example.com",
      },
    });
    expect(res.status).toBe(401);
  });

  it("401s the admin page itself without an identity", async () => {
    const res = await call("/admin", undefined, { DEV_ADMIN_EMAIL: undefined });
    expect(res.status).toBe(401);
  });

  it("ignores the identity header once ACCESS_AUD is configured", async () => {
    const res = await call(
      "/admin/api/me",
      {
        headers: {
          "CF-Connecting-IP": "10.0.0.3",
          "Cf-Access-Authenticated-User-Email": "owner@example.com",
        },
      },
      {
        ACCESS_TEAM: "cardex.cloudflareaccess.com",
        ACCESS_AUD: "aud-tag",
      },
    );
    expect(res.status).toBe(401);
  });
});

describe("admin api write checks", () => {
  it("rejects cross-site POSTs via fetch metadata or Origin", async () => {
    const ip = { "CF-Connecting-IP": "10.0.0.4" };
    for (const headers of [
      { ...ip, "Sec-Fetch-Site": "cross-site" },
      // 'same-site' is a different origin on the same site — PRD §6
      // requires same-origin.
      { ...ip, "Sec-Fetch-Site": "same-site" },
      { ...ip, Origin: "https://evil.example" },
    ]) {
      const res = await call(
        "/admin/api/proposals/x/decide",
        post({ decision: "approve" }, headers),
        undefined,
        "localhost",
      );
      expect(res.status).toBe(403);
    }

    const sameOrigin = await call(
      "/admin/api/proposals/x/decide",
      post(
        { decision: "approve" },
        { ...ip, "Sec-Fetch-Site": "same-origin", Origin: "https://localhost" },
      ),
      undefined,
      "localhost",
    );
    expect(sameOrigin.status).not.toBe(403);
  });

  it("rejects an unrecognized proposal decision", async () => {
    const res = await call(
      "/admin/api/proposals/prop_seed_001/decide",
      post({ decision: "maybe" }, { "CF-Connecting-IP": "10.0.0.11" }),
      undefined,
      "localhost",
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: "invalid_decision",
    });
  });
});

// ADR 0030: the /mcp handler must open a first-unconstrained session per
// request — a regression back to the raw env.DB handle would silently pin
// every read to the primary even after replication is enabled.
describe("mcp session wiring", () => {
  it("serves /mcp through a first-unconstrained D1 session", async () => {
    const constraints: unknown[] = [];
    const spyDb = new Proxy(env.DB, {
      get(target, prop, recv) {
        if (prop === "withSession") {
          return (constraint?: unknown) => {
            constraints.push(constraint);
            return target.withSession(
              constraint as "first-unconstrained",
            );
          };
        }
        return Reflect.get(target, prop, recv);
      },
    });
    const res = await call(
      "/mcp",
      post(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_tags", arguments: {} },
        },
        { accept: "application/json, text/event-stream" },
      ),
      { DB: spyDb },
    );
    expect(res.status).toBe(200);
    expect(constraints).toEqual(["first-unconstrained"]);
    // Streamable HTTP answers as SSE — the JSON-RPC payload rides the data line.
    const data = (await res.text())
      .split("\n")
      .find((l) => l.startsWith("data: "));
    const body = JSON.parse(data!.slice(6)) as {
      result?: { structuredContent?: { ok?: boolean } };
    };
    expect(body.result?.structuredContent?.ok).toBe(true);
  });
});

// PRD §6: the per-IP budget applies to every surface — /mcp answers 429
// before the tool runs once the window is spent.
describe("public surface budget", () => {
  it("429s /mcp past the per-IP budget before the tool runs", async () => {
    const ip = { "CF-Connecting-IP": "10.0.0.20" };
    let last = 0;
    for (let i = 0; i < 121; i++) {
      const res = await call("/mcp", post({}, ip));
      last = res.status;
    }
    expect(last).toBe(429);
  });
});

describe("admin TOTP session", () => {
  const testVector = "A".repeat(32);

  it("gates /admin/api/* behind TOTP unlock and issues an HMAC session cookie", async () => {
    const overrides = { ADMIN_TOTP_SECRET: testVector };
    const lockedMe = await call("/admin/api/me", undefined, overrides, "localhost");
    expect(lockedMe.status).toBe(200);
    expect(await lockedMe.json()).toEqual({
      email: "owner@example.com",
      totp_required: true,
      totp_verified: false,
    });

    const blocked = await call("/admin/api/reports", undefined, overrides, "localhost");
    expect(blocked.status).toBe(401);

    const badUnlock = await call(
      "/admin/api/unlock",
      post({ code: "000000" }),
      overrides,
      "localhost",
    );
    expect(badUnlock.status).toBe(401);

    const step = Math.floor(Date.now() / 30_000);
    const code = await totpCode(decodeBase32(testVector)!, step);
    const unlock = await call(
      "/admin/api/unlock",
      post({ code }),
      overrides,
      "localhost",
    );
    expect(unlock.status).toBe(200);
    const setCookie = unlock.headers.get("Set-Cookie");
    expect(setCookie).toContain("cardex_admin=");
    expect(setCookie).toContain("HttpOnly");

    const cookieHeader = setCookie!.split(";")[0];
    const allowed = await call(
      "/admin/api/reports",
      { headers: { Cookie: cookieHeader } },
      overrides,
      "localhost",
    );
    expect(allowed.status).toBe(200);
  });

  it("fails closed when the TOTP secret is shorter than 128 bits", async () => {
    const overrides = { ADMIN_TOTP_SECRET: "A".repeat(25) };
    const reports = await call("/admin/api/reports", undefined, overrides, "localhost");
    expect(reports.status).toBe(401);
    await expect(reports.json()).resolves.toMatchObject({ error: "totp_misconfigured" });

    const unlock = await call(
      "/admin/api/unlock",
      post({ code: "000000" }),
      overrides,
      "localhost",
    );
    expect(unlock.status).toBe(401);
    await expect(unlock.json()).resolves.toMatchObject({ error: "totp_misconfigured" });
  });

  it("fails closed on a routable host when Access is configured and the TOTP secret is unset", async () => {
    const team = "cardex.cloudflareaccess.com";
    const aud = "aud-tag-totp";
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const b64 = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
    const enc = new TextEncoder();
    const head = b64(enc.encode(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" })));
    const body = b64(
      enc.encode(
        JSON.stringify({
          aud,
          iss: `https://${team}`,
          exp: Math.floor(Date.now() / 1000) + 600,
          email: "owner@example.com",
        }),
      ),
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(`${head}.${body}`)),
    );
    const jwt = `${head}.${body}.${b64(sig)}`;
    resetJwksCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(Response.json({ keys: [{ ...jwk, kid: "k1" }] })),
      ),
    );
    const overrides = { ACCESS_TEAM: team, ACCESS_AUD: aud, ADMIN_TOTP_SECRET: undefined };
    const headers = { "Cf-Access-Jwt-Assertion": jwt };
    try {
      const me = await call("/admin/api/me", { headers }, overrides);
      expect(me.status).toBe(200);
      await expect(me.json()).resolves.toMatchObject({
        email: "owner@example.com",
        totp_required: true,
        totp_verified: false,
      });
      const reports = await call("/admin/api/reports", { headers }, overrides);
      expect(reports.status).toBe(401);
      await expect(reports.json()).resolves.toMatchObject({ error: "totp_misconfigured" });
    } finally {
      vi.unstubAllGlobals();
      resetJwksCache();
    }
  });
});
