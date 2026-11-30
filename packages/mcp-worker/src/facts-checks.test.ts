import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

const insertRate = (cols: string, params: unknown[]) =>
  env.DB.prepare(`INSERT INTO rates (id, card_id, ${cols}) VALUES (?, 'card_hsbc_red', ${params.map(() => "?").join(",")})`)
    .bind("zz_check_rate", ...params)
    .run();

describe("rates schema checks", () => {
  it("rejects a rate whose value is not positive", async () => {
    await expect(
      insertRate("kind, value, unit", ["rebate_percent", 0, "percent"]),
    ).rejects.toThrow(/CHECK constraint/i);
    await expect(
      insertRate("kind, value, unit", ["rebate_percent", -5, "percent"]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects a rate whose value is not numeric", async () => {
    await expect(
      insertRate("kind, value, unit", ["rebate_percent", "abc", "percent"]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects a rebate_percent rate whose unit is not percent", async () => {
    await expect(
      insertRate("kind, value, unit", ["rebate_percent", 4, "points_per_hkd"]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects a points rate whose unit is not a points unit", async () => {
    await expect(
      insertRate("kind, value, unit", ["points", 4, "percent"]),
    ).rejects.toThrow(/CHECK constraint/i);
    await expect(
      insertRate("kind, value, unit", ["points", 4, "zz_bogus"]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("accepts every points unit score_candidates interprets", async () => {
    for (const unit of ["points_per_hkd", "hkd_per_mile", "hkd_per_point"]) {
      await env.DB.prepare(
        "INSERT INTO rates (id, card_id, kind, value, unit) VALUES (?, 'card_hsbc_red', 'points', 4, ?)",
      )
        .bind(`zz_ok_${unit}`, unit)
        .run();
    }
  });

  it("rejects a rate whose effective window is inverted", async () => {
    await expect(
      insertRate("kind, value, unit, effective_from, effective_to", [
        "rebate_percent",
        4,
        "percent",
        "2027-01-01",
        "2026-01-01",
      ]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects an exclusive_group rate with no priority", async () => {
    await expect(
      insertRate("kind, value, unit, exclusive_group", [
        "rebate_percent",
        4,
        "percent",
        "grp",
      ]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects a priority on an ungrouped rate", async () => {
    await expect(
      insertRate("kind, value, unit, priority", ["rebate_percent", 4, "percent", 1]),
    ).rejects.toThrow(/CHECK constraint/i);
    await expect(
      insertRate("kind, value, unit, exclusive_group, priority", [
        "rebate_percent",
        4,
        "percent",
        "",
        1,
      ]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects a non-integer priority", async () => {
    await expect(
      insertRate("kind, value, unit, exclusive_group, priority", [
        "rebate_percent",
        4,
        "percent",
        "grp",
        1.5,
      ]),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("accepts a grouped rate with an integer priority", async () => {
    await insertRate("kind, value, unit, exclusive_group, priority", [
      "rebate_percent",
      4,
      "percent",
      "grp",
      1,
    ]);
  });
});

describe("terms schema checks", () => {
  it("rejects a term whose effective window is inverted", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO terms (id, card_id, kind, text, effective_from, effective_to) " +
          "VALUES ('zz_bad_window_term', 'card_hsbc_red', 'cap', 'x', '2027-01-01', '2026-01-01')",
      ).run(),
    ).rejects.toThrow(/CHECK constraint/i);
  });
});

describe("card_fees schema checks", () => {
  it("rejects a fee whose fee_hkd is not numeric", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO card_fees (id, card_id, kind, fee_hkd, waiver_policy, text) " +
          "VALUES ('zz_text_fee', 'card_hsbc_red', 'annual', 'abc', 'unknown', 'x')",
      ).run(),
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it("rejects a fee whose effective window is inverted", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO card_fees (id, card_id, kind, waiver_policy, text, effective_from, effective_to) " +
          "VALUES ('zz_bad_window_fee', 'card_hsbc_red', 'annual', 'unknown', 'x', '2027-01-01', '2026-01-01')",
      ).run(),
    ).rejects.toThrow(/CHECK constraint/i);
  });
});
