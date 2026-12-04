import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildSessionCookie,
  decodeBase32,
  findMatchingStep,
  signAdminSession,
  totpCode,
  totpSecretReady,
  verifyAdminSession,
  verifyAndConsumeTotp,
} from "./totp";

const RFC6238_VECTOR = ["GEZD", "GNBV", "GY3T", "QOJQ"].join("").repeat(2);

describe("totp & admin session", () => {
  beforeEach(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    await env.DB.prepare(
      "UPDATE admin_totp_state SET last_step = -1, fail_count = 0, locked_until = 0 WHERE id = 1",
    ).run();
  });

  it("matches RFC 6238 SHA-1 test vector at T=59s", async () => {
    const raw = decodeBase32(RFC6238_VECTOR);
    expect(raw).not.toBeNull();
    expect(await totpCode(raw!, 1)).toBe("287082");
    expect(await findMatchingStep(RFC6238_VECTOR, "287082", 59_000)).toBe(1);
    expect(await findMatchingStep(RFC6238_VECTOR, "000000", 59_000)).toBeNull();
  });

  it("rejects replay of the same 30s step and locks after 5 failures", async () => {
    const raw = decodeBase32(RFC6238_VECTOR)!;
    const now = 300_000;
    const step = Math.floor(now / 30_000);
    const code = await totpCode(raw, step);

    expect(await verifyAndConsumeTotp(env.DB, RFC6238_VECTOR, code, now)).toEqual({
      ok: true,
    });
    expect(await verifyAndConsumeTotp(env.DB, RFC6238_VECTOR, code, now + 1000)).toEqual({
      ok: false,
      status: 401,
      error: "bad_totp",
    });

    for (let i = 0; i < 3; i++) {
      expect(await verifyAndConsumeTotp(env.DB, RFC6238_VECTOR, "000000", now + 2000)).toEqual({
        ok: false,
        status: 401,
        error: "bad_totp",
      });
    }
    expect(await verifyAndConsumeTotp(env.DB, RFC6238_VECTOR, "000000", now + 2000)).toEqual({
      ok: false,
      status: 429,
      error: "totp_locked",
    });

    const duringLock = await verifyAndConsumeTotp(env.DB, RFC6238_VECTOR, code, now + 31_000);
    expect(duringLock).toEqual({
      ok: false,
      status: 429,
      error: "totp_locked",
    });
    const row = await env.DB.prepare(
      "SELECT last_step, locked_until FROM admin_totp_state WHERE id = 1",
    ).first<{ last_step: number; locked_until: number }>();
    expect(row?.last_step).toBe(step);
    expect(row?.locked_until).toBeGreaterThan(now + 31_000);
  });

  it("rejects a TOTP secret shorter than 128 bits", async () => {
    expect(totpSecretReady("A".repeat(26))).toBe(true);
    expect(totpSecretReady("A".repeat(25))).toBe(false);
    expect(await signAdminSession("A".repeat(25), "owner@example.com", 1_000)).toBeNull();
    expect(await findMatchingStep("A".repeat(25), "000000", 59_000)).toBeNull();
  });

  it("signs and verifies HMAC-SHA256 admin session cookies", async () => {
    const now = 1_000_000;
    const token = await signAdminSession(RFC6238_VECTOR, "owner@example.com", now);
    expect(token).not.toBeNull();
    const cookie = buildSessionCookie(token!, true);
    expect(cookie).toContain("__Host-cardex_admin=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Secure");

    const header = cookie.split(";")[0];
    expect(
      await verifyAdminSession(RFC6238_VECTOR, header, "owner@example.com", true, now + 60_000),
    ).toBe(true);
    expect(
      await verifyAdminSession(RFC6238_VECTOR, header, "other@example.com", true, now + 60_000),
    ).toBe(false);
    expect(
      await verifyAdminSession(
        RFC6238_VECTOR,
        header,
        "owner@example.com",
        true,
        now + 2 * 3_600_000 + 1,
      ),
    ).toBe(false);
  });
});
