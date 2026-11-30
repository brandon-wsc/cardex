import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { ftsRank, ftsTokens, rebuildTermsFts } from "./term-fts";

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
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
    await rebuildTermsFts(env.DB);
    expect(await ftsRank(env.DB, "the and of", 5)).toEqual([]);
  });

  it("ranks dining-linked terms for a curated tag-path alias", async () => {
    await rebuildTermsFts(env.DB);
    const ranked = await ftsRank(env.DB, "茶餐廳", 32);
    expect(ranked).toContain("term_hsbc_dining_cap");
  });

  it("ranks a card's terms for its card aliases", async () => {
    await rebuildTermsFts(env.DB);
    const ranked = await ftsRank(env.DB, "滙豐", 10);
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked.every((id) => id.startsWith("term_hsbc"))).toBe(true);
  });

  it("skips the rewrite when inputs are unchanged", async () => {
    const first = await rebuildTermsFts(env.DB);
    expect(first.skipped).toBe(false);
    const second = await rebuildTermsFts(env.DB);
    expect(second.skipped).toBe(true);
    expect(second.rows).toBe(first.rows);
    expect(await ftsRank(env.DB, "茶餐廳", 32)).toContain(
      "term_hsbc_dining_cap",
    );
  });

  it("rewrites when a fact that feeds a doc changes", async () => {
    await rebuildTermsFts(env.DB);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO aliases (text) VALUES ('red card alias xyz')",
      ),
      env.DB.prepare(
        "INSERT INTO alias_cards (alias_text, card_id) " +
          "VALUES ('red card alias xyz', 'card_hsbc_red')",
      ),
    ]);
    const res = await rebuildTermsFts(env.DB);
    expect(res.skipped).toBe(false);
    expect(await ftsRank(env.DB, "xyz", 10)).toContain(
      "term_hsbc_dining_cap",
    );
  });

  it("rewrites when terms_fts is truncated despite a matching fingerprint", async () => {
    await rebuildTermsFts(env.DB);
    await env.DB
      .prepare("DELETE FROM terms_fts WHERE term_id = 'term_hsbc_dining_cap'")
      .run();
    const res = await rebuildTermsFts(env.DB);
    expect(res.skipped).toBe(false);
    expect(await ftsRank(env.DB, "茶餐廳", 32)).toContain(
      "term_hsbc_dining_cap",
    );
  });
});
