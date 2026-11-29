import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { getCard, searchCards } from "./query";
import type { CardSearchDeps } from "./query";

// Specs are sourced from PRD §4/§6 rows for search_cards (ADR 0024): one
// table row, one test. Injected deps stand in for the embed + vector query
// so the specs pin the D1-revalidation contract, not a model. Hits named
// "card_ghost" simulate stale pointers the index can hold.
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

const cardDeps = (
  cardHits: { id: string; score: number }[],
  termHits: { id: string; score: number }[] = [],
  overrides: Partial<CardSearchDeps> = {},
): CardSearchDeps => ({
  embed: () => Promise.resolve([[0.5, 0.5]]),
  queryIndex: (_vector, _topK, docKind) =>
    Promise.resolve(docKind === "card" ? cardHits : termHits),
  ...overrides,
});

describe("search_cards", () => {
  it("hydrates vector-nominated cards from D1 in rank order", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_citi_cash", score: 0.9 },
        { id: "card_hsbc_red", score: 0.8 },
      ]),
      { query: "邊張卡回贈高", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records.map((r) => r.card.id)).toEqual([
      "card_citi_cash",
      "card_hsbc_red",
    ]);
    expect(res.records[0].similarity).toBe(0.9);
    expect(res.records[1].similarity).toBe(0.8);
    // detail "cards" is the get_card shape: full rate and fee rows.
    expect(res.records[0].rates).toHaveLength(3);
    expect(res.records[0].fees).toHaveLength(0);
    expect(res.records[1].rates).toHaveLength(2);
    expect(res.records[1].fees).toHaveLength(1);
    expect(res.total).toBe(2);
    expect(res.dropped_ids).toEqual([]);
    expect(res.degraded_arms).toEqual([]);
  });

  it("carries the get_card payload on every card record", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_hsbc_red", score: 0.9 },
        { id: "card_citi_cash", score: 0.8 },
      ]),
      { query: "rebate", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    for (const record of res.records) {
      const full = await getCard(tenv.DB, record.card.id);
      expect(full.ok).toBe(true);
      if (!full.ok) return;
      const { card, rates, fees, term_ids } = record;
      expect({ card, rates, fees, term_ids }).toEqual({
        card: full.card,
        rates: full.rates,
        fees: full.fees,
        term_ids: full.term_ids,
      });
    }
  });

  it("carries fact_counts on every card record", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([{ id: "card_hsbc_red", score: 0.9 }]),
      { query: "hsbc", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    // 2 rates, 4 terms, 1 fee — all the card's rows, window or not.
    expect(res.records[0].fact_counts).toEqual({
      rates: 2,
      terms: 4,
      fees: 1,
    });
  });

  it("returns compact pointers with detail candidates", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps(
        [{ id: "card_hsbc_red", score: 0.88 }],
        [{ id: "term_hsbc_dining_cap", score: 0.7 }],
      ),
      { query: "食飯卡", detail: "candidates", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("candidates" in res)) return;
    expect(res.candidates).toEqual([
      {
        card_id: "card_hsbc_red",
        similarity: 0.88,
        matched_evidence: { matched_term_ids: ["term_hsbc_dining_cap"] },
      },
    ]);
  });

  it("echoes the query's term hits per card as matched_term_ids", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps(
        [
          { id: "card_hsbc_red", score: 0.9 },
          { id: "card_citi_cash", score: 0.85 },
        ],
        [
          { id: "term_citi_super_cap", score: 0.9 },
          { id: "term_hsbc_dining_cap", score: 0.85 },
          // An expired term and a stale pointer never enter evidence.
          { id: "term_citi_expired_cap", score: 0.8 },
          { id: "term_ghost", score: 0.75 },
        ],
      ),
      { query: "octopus top-up cap", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records[0].matched_evidence.matched_term_ids).toEqual([
      "term_hsbc_dining_cap",
    ]);
    expect(res.records[1].matched_evidence.matched_term_ids).toEqual([
      "term_citi_super_cap",
    ]);
  });

  it("hydrates a card hit list wider than D1's 100-bind cap", async () => {
    const cardRows = [];
    const rateRows = [];
    const hits = [];
    for (let i = 0; i < 100; i++) {
      const cid = `card_bulk_${String(i).padStart(3, "0")}`;
      cardRows.push(`('${cid}', 'Bulk Card ${i}', 'Bulk Bank', 'visa')`);
      rateRows.push(
        `('rate_bulk_${i}', '${cid}', 'rebate_percent', 1, 'percent', ` +
          `'https://example.invalid/cardex-seed/bulk', '2026-10-01', ` +
          `'2026-01-01', NULL)`,
      );
      hits.push({ id: cid, score: 0.9 - i * 0.001 });
    }
    await tenv.DB.batch([
      tenv.DB.prepare(
        `INSERT INTO cards (id, name, issuer, network) VALUES ${cardRows.join(",")}`,
      ),
      tenv.DB.prepare(
        "INSERT INTO rates (id, card_id, kind, value, unit, source_url, " +
          `last_verified_at, effective_from, effective_to) VALUES ${rateRows.join(",")}`,
      ),
    ]);
    const res = await searchCards(tenv.DB, cardDeps(hits), {
      query: "bulk cards",
      detail: "candidates",
      limit: 100,
      as_of: "2026-11-01",
    });
    expect(res.ok).toBe(true);
    if (!res.ok || !("candidates" in res)) return;
    expect(res.candidates).toHaveLength(100);
    expect(res.total).toBe(100);
  });

  it("hydrates term evidence wider than D1's 100-bind cap", async () => {
    const termHits = [];
    const rows = [];
    for (let i = 0; i < 100; i++) {
      const id = `term_bulk_${String(i).padStart(3, "0")}`;
      termHits.push({ id, score: 0.9 - i * 0.001 });
      rows.push(`('${id}', 'card_hsbc_red', 'cap', 'bulk term ${i}')`);
    }
    await tenv.DB.prepare(
      `INSERT INTO terms (id, card_id, kind, text) VALUES ${rows.join(",")}`,
    ).run();
    const res = await searchCards(
      tenv.DB,
      cardDeps([{ id: "card_hsbc_red", score: 0.9 }], termHits),
      { query: "bulk terms", detail: "candidates", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("candidates" in res)) return;
    expect(res.candidates[0].matched_evidence.matched_term_ids).toHaveLength(
      100,
    );
  });

  it("runs one embed and queries card docs then term docs for evidence", async () => {
    let embedCalls = 0;
    const kinds: string[] = [];
    const deps: CardSearchDeps = {
      embed: () => {
        embedCalls += 1;
        return Promise.resolve([[0.5, 0.5]]);
      },
      queryIndex: (_vector, _topK, docKind) => {
        kinds.push(docKind);
        return Promise.resolve(
          docKind === "card" ? [{ id: "card_hsbc_red", score: 0.9 }] : [],
        );
      },
    };
    const res = await searchCards(tenv.DB, deps, {
      query: "octopus",
      as_of: "2026-11-01",
    });
    expect(res.ok).toBe(true);
    expect(embedCalls).toBe(1);
    expect(kinds).toEqual(["card", "term"]);
  });

  it("scopes issuer at hydration through alias resolution", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_hsbc_red", score: 0.9 },
        { id: "card_citi_cash", score: 0.85 },
      ]),
      { query: "回贈卡", issuer: "匯豐", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
    expect(res.dropped_ids).toEqual(["card_citi_cash"]);
    expect(res.filters.issuer_canonical).toEqual(["HSBC"]);
  });

  it("scopes tag_id — a hit whose card carries no rate on the tag drops", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_scb_simply", score: 0.9 },
        { id: "card_hsbc_red", score: 0.85 },
      ]),
      { query: "食飯卡", tag_id: "dining", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    // card_scb_simply only earns on overseas — the index nomination is
    // never trusted over D1.
    expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
    expect(res.dropped_ids).toEqual(["card_scb_simply"]);
  });

  it("scopes tag_id through the as_of window — an expired tagged rate does not count", async () => {
    // card_scb_simply's only dining rate ended before the window; its live
    // overseas rate must not rescue it — scope and window AND on the same
    // rate row, same as lookup_rates.
    await tenv.DB.prepare(
      "INSERT INTO rates (id, card_id, kind, value, unit, source_url, " +
        "last_verified_at, effective_from, effective_to) VALUES " +
        "('rate_scb_dead_dining', 'card_scb_simply', 'rebate_percent', 9, " +
        "'percent', 'https://example.invalid/cardex-seed/dead', " +
        "'2026-10-01', '2026-01-01', '2026-03-31')",
    ).run();
    await tenv.DB.prepare(
      "INSERT INTO rate_tags (rate_id, tag_id) VALUES " +
        "('rate_scb_dead_dining', 'dining')",
    ).run();
    const res = await searchCards(
      tenv.DB,
      cardDeps([{ id: "card_scb_simply", score: 0.9 }]),
      { query: "食飯卡", tag_id: "dining", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.dropped_ids).toEqual(["card_scb_simply"]);
  });

  it("drops a card whose rates are all out-of-window under as_of", async () => {
    await tenv.DB.prepare(
      "INSERT INTO cards (id, name, issuer, network) VALUES " +
        "('card_dead', 'Dead Card', 'Nowhere Bank', 'visa')",
    ).run();
    await tenv.DB.prepare(
      "INSERT INTO rates (id, card_id, kind, value, unit, source_url, " +
        "last_verified_at, effective_from, effective_to) VALUES " +
        "('rate_dead', 'card_dead', 'rebate_percent', 5, 'percent', " +
        "'https://example.invalid/cardex-seed/dead', '2026-10-01', " +
        "'2026-01-01', '2026-03-31')",
    ).run();
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_dead", score: 0.95 },
        { id: "card_hsbc_red", score: 0.8 },
      ]),
      { query: "rebate card", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
    expect(res.dropped_ids).toEqual(["card_dead"]);
  });

  it("drops ghost pointers and echoes dropped_ids", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_ghost", score: 0.95 },
        { id: "card_hsbc_red", score: 0.8 },
      ]),
      { query: "rebate card", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
    expect(res.dropped_ids).toEqual(["card_ghost"]);
  });

  it("returns ok with an empty page when nothing survives revalidation", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([{ id: "card_ghost", score: 0.95 }]),
      { query: "lounge access", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    // Honest empty: "nothing survived revalidation", never an error and
    // never "no such card exists".
    expect(res.records).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.dropped_ids).toEqual(["card_ghost"]);
  });

  it("drops term-doc pointers at hydration even when the index nominates them", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "term_hsbc_dining_cap", score: 0.95 },
        { id: "card_hsbc_red", score: 0.8 },
      ]),
      { query: "dining", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    // doc_kind is re-verified at hydration — a term pointer under the
    // card arm is a stale pointer, not a card.
    expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
    expect(res.dropped_ids).toEqual(["term_hsbc_dining_cap"]);
  });

  it("rejects an empty query with invalid_query", async () => {
    for (const query of ["", "   "]) {
      const res = await searchCards(tenv.DB, cardDeps([]), { query });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_query");
    }
  });

  it("rejects an out-of-range min_similarity with invalid_query", async () => {
    for (const min_similarity of [-0.1, 1.5]) {
      const res = await searchCards(tenv.DB, cardDeps([]), {
        query: "card",
        min_similarity,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_query");
    }
  });

  it("fails search_unavailable when retrieval is unconfigured or errors", async () => {
    const unconfigured = await searchCards(tenv.DB, null, {
      query: "card",
    });
    expect(unconfigured.ok).toBe(false);
    if (!unconfigured.ok) {
      expect(unconfigured.error).toBe("search_unavailable");
    }

    const brokenEmbed = await searchCards(
      tenv.DB,
      cardDeps([], [], {
        embed: () => Promise.reject(new Error("ai down")),
      }),
      { query: "card" },
    );
    expect(brokenEmbed.ok).toBe(false);
    if (!brokenEmbed.ok) {
      expect(brokenEmbed.error).toBe("search_unavailable");
    }

    const brokenIndex = await searchCards(
      tenv.DB,
      cardDeps([], [], {
        queryIndex: () => Promise.reject(new Error("index down")),
      }),
      { query: "card" },
    );
    expect(brokenIndex.ok).toBe(false);
    if (!brokenIndex.ok) {
      expect(brokenIndex.error).toBe("search_unavailable");
    }
  });

  it("degrades with empty evidence when the term-query arm errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await searchCards(
        tenv.DB,
        {
          embed: () => Promise.resolve([[0.5, 0.5]]),
          queryIndex: (_v, _k, docKind) =>
            docKind === "card"
              ? Promise.resolve([{ id: "card_hsbc_red", score: 0.9 }])
              : Promise.reject(new Error("term arm down")),
        },
        { query: "octopus", as_of: "2026-11-01" },
      );
      expect(res.ok).toBe(true);
      if (!res.ok || !("records" in res)) return;
      // Evidence is a soft dep — the card still returns, its evidence
      // is visibly empty, and the echo says which arm degraded.
      expect(res.records[0].matched_evidence.matched_term_ids).toEqual([]);
      expect(res.degraded_arms).toContain("evidence");
    } finally {
      spy.mockRestore();
    }
  });

  it("degrades to the raw query when the expansion lookup errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await tenv.DB.exec("DROP TABLE search_glosses");
    try {
      const res = await searchCards(
        tenv.DB,
        cardDeps([{ id: "card_hsbc_red", score: 0.9 }]),
        { query: "滙豐Red", as_of: "2026-11-01" },
      );
      expect(res.ok).toBe(true);
      if (!res.ok || !("records" in res)) return;
      expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
      expect(res.degraded_arms).toContain("expand");
    } finally {
      spy.mockRestore();
      await tenv.DB.exec(
        "CREATE TABLE search_glosses (surface TEXT PRIMARY KEY, gloss TEXT)",
      );
    }
  });

  it("returns an empty page with unknown_tag_id for an unknown tag scope", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([{ id: "card_hsbc_red", score: 0.9 }]),
      { query: "dining", tag_id: "tag_nope", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect((res as { unknown_tag_id?: string }).unknown_tag_id).toBe(
      "tag_nope",
    );
    expect(res.total).toBe(0);
  });

  it("returns an empty page for an issuer that resolves to nothing", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([{ id: "card_hsbc_red", score: 0.9 }]),
      { query: "rebate", issuer: "notabank", as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.filters.issuer_canonical).toEqual([]);
  });

  it("drops candidates below min_similarity before hydration", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_hsbc_red", score: 0.9 },
        { id: "card_citi_cash", score: 0.4 },
      ]),
      { query: "rebate", min_similarity: 0.5, as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records.map((r) => r.card.id)).toEqual(["card_hsbc_red"]);
    // The floor runs before hydration — it is not a revalidation drop.
    expect(res.dropped_ids).toEqual([]);
    expect(res.total).toBe(1);
  });

  it("honors limit over surviving rows and reports the pre-limit total", async () => {
    const res = await searchCards(
      tenv.DB,
      cardDeps([
        { id: "card_hsbc_red", score: 0.9 },
        { id: "card_citi_cash", score: 0.8 },
        { id: "card_dbs", score: 0.7 },
      ]),
      { query: "dining", limit: 2, as_of: "2026-11-01" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !("records" in res)) return;
    expect(res.records).toHaveLength(2);
    expect(res.total).toBe(3);
  });
});
