import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { ftsRank, ftsTokens, rebuildTermsFts } from "./term-fts";
const tenv = env as unknown as {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
  SEED_SQL: string;
};

beforeEach(async () => {
  await applyD1Migrations(tenv.DB, tenv.TEST_MIGRATIONS);
  const statements = tenv.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await tenv.DB.batch(statements.map((sql) => tenv.DB.prepare(sql)));
});

describe("terms_fts lexical arm", () => {
  it("tokenizes english words, thousand-joined digits, and CJK bigrams", () => {
    expect(ftsTokens("HK$6,000 octopus")).toEqual(
      expect.arrayContaining(["hk", "6000", "octopus"]),
    );
    expect(ftsTokens("網購上限")).toEqual(["網購", "購上", "上限"]);
  });

  it("contributes no tokens for stopwords or a lone CJK char", () => {
    expect(ftsTokens("the and of")).toEqual([]);
    expect(ftsTokens("卡")).toEqual([]);
  });

  it("returns an empty ranking when the query has no indexable tokens", async () => {
    await rebuildTermsFts(tenv.DB);
    expect(await ftsRank(tenv.DB, "the and of", 5)).toEqual([]);
  });

  it("ranks dining-linked terms for a curated tag-path alias", async () => {
    await rebuildTermsFts(tenv.DB);
    const ranked = await ftsRank(tenv.DB, "茶餐廳", 32);
    expect(ranked).toContain("term_hsbc_dining_cap");
  });

  it("ranks a card's terms for its card aliases", async () => {
    await rebuildTermsFts(tenv.DB);
    const ranked = await ftsRank(tenv.DB, "滙豐", 10);
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked.every((id) => id.startsWith("term_hsbc"))).toBe(true);
  });

  it("skips the rewrite when inputs are unchanged", async () => {
    const first = await rebuildTermsFts(tenv.DB);
    expect(first.skipped).toBe(false);
    const second = await rebuildTermsFts(tenv.DB);
    expect(second.skipped).toBe(true);
    expect(second.rows).toBe(first.rows);
    expect(await ftsRank(tenv.DB, "茶餐廳", 32)).toContain(
      "term_hsbc_dining_cap",
    );
  });

  it("rewrites when a fact that feeds a doc changes", async () => {
    await rebuildTermsFts(tenv.DB);
    await tenv.DB.batch([
      tenv.DB.prepare(
        "INSERT INTO aliases (text) VALUES ('red card alias xyz')",
      ),
      tenv.DB.prepare(
        "INSERT INTO alias_cards (alias_text, card_id) " +
          "VALUES ('red card alias xyz', 'card_hsbc_red')",
      ),
    ]);
    const res = await rebuildTermsFts(tenv.DB);
    expect(res.skipped).toBe(false);
    expect(await ftsRank(tenv.DB, "xyz", 10)).toContain(
      "term_hsbc_dining_cap",
    );
  });

  it("rewrites when terms_fts is truncated despite a matching fingerprint", async () => {
    await rebuildTermsFts(tenv.DB);
    await tenv.DB
      .prepare("DELETE FROM terms_fts WHERE term_id = 'term_hsbc_dining_cap'")
      .run();
    const res = await rebuildTermsFts(tenv.DB);
    expect(res.skipped).toBe(false);
    expect(await ftsRank(tenv.DB, "茶餐廳", 32)).toContain(
      "term_hsbc_dining_cap",
    );
  });
});
