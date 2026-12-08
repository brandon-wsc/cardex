import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import fc from "fast-check";
import {
  amendProposal,
  decideProposal,
  getProposal,
  listProposals,
  listReports,
  parsePatch,
  patchStatements,
  pkTokenFor,
  proposeChange,
  quoteSqlIdent,
  validatePatch,
  withdrawProposal,
} from "./maintain";
import { getCard, getTerm } from "./query";

// Specs for the maintenance surface in ADR 0002: structured patches only,
// propose ≠ apply, approve is atomic.
beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

async function seedPendingProposal(
  db: typeof env.DB,
  id: string,
  patches: unknown[],
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO proposals (id, proposed_by, summary, evidence_url, ` +
        `patches, status, created_at) VALUES (?, 'm', 's', ` +
        `'https://e/x', ?, 'pending', ?)`,
    )
    .bind(id, JSON.stringify(patches), new Date().toISOString())
    .run();
}

function batchFailingDb(db: typeof env.DB): typeof env.DB {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return () => Promise.reject(new Error("injected batch failure"));
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("validatePatch", () => {
  it("accepts a well-formed update on a facts table", async () => {
    expect(
      await validatePatch(env.DB, {
        op: "update",
        table: "terms",
        id: "term_dbs_quota",
        set: { quota_n: 15000 },
      }),
    ).toEqual([]);
  });

  it("accepts a well-formed insert on card_fees", async () => {
    expect(
      await validatePatch(env.DB, {
        op: "insert",
        table: "card_fees",
        id: "fee_mox_annual",
        set: {
          card_id: "card_hsbc_red",
          kind: "annual",
          waiver_policy: "on_request",
          text: "Annual fee reportedly waivable on request.",
        },
      }),
    ).toEqual([]);
  });

  it("rejects a card_fees row whose waiver_policy contradicts fee_hkd", async () => {
    for (const [fee_hkd, waiver_policy] of [
      [0, "on_request" as const],
      [800, "not_applicable" as const],
      [null, "not_applicable" as const],
      [-5, "unknown" as const],
    ]) {
      const errors = await validatePatch(env.DB, {
        op: "insert",
        table: "card_fees",
        id: "fee_bad_pair",
        set: {
          card_id: "card_hsbc_red",
          kind: "annual",
          fee_hkd,
          waiver_policy,
          text: "A fee amount and waiver policy must tell the same story.",
        },
      });
      expect(errors).toContain(
        "card_fees row violates fee_hkd/waiver_policy pairing",
      );
    }
  });

  it("rejects an update that would make fee_hkd contradict waiver_policy", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "card_fees",
      id: "fee_scb_simply_annual",
      set: { waiver_policy: "on_request" },
    });
    expect(errors).toContain(
      "card_fees row violates fee_hkd/waiver_policy pairing",
    );
  });

  it("rejects an insert that nulls a required column", async () => {
    const errors = await validatePatch(env.DB, {
      op: "insert",
      table: "card_fees",
      id: "fee_null_policy",
      set: {
        card_id: "card_hsbc_red",
        kind: "annual",
        waiver_policy: null,
        text: "A null waiver policy is not a fact D1 can store.",
      },
    });
    expect(errors).toContain("'waiver_policy' must not be null");
  });

  it("rejects an update that nulls a required column", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "card_fees",
      id: "fee_scb_simply_annual",
      set: { waiver_policy: null },
    });
    expect(errors).toContain("'waiver_policy' must not be null");
  });

  it("still accepts null for a nullable column", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "card_fees",
      id: "fee_scb_simply_annual",
      set: { fee_hkd: null, waiver_policy: "unknown" },
    });
    expect(errors).toEqual([]);
  });

  it("rejects a card_fees update targeting a nonexistent row", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "card_fees",
      id: "fee_does_not_exist",
      set: { fee_hkd: 500 },
    });
    expect(errors).toContain("card_fees row 'fee_does_not_exist' not found");
  });

  it("validates a card_fees update against an insert earlier in the same proposal", async () => {
    const bad = await proposeChange(env.DB, {
      summary: "insert fee then break pairing in same proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert",
          table: "card_fees",
          id: "fee_staged_bad",
          set: {
            card_id: "card_hsbc_red",
            kind: "annual",
            fee_hkd: 0,
            waiver_policy: "not_applicable",
            text: "No annual fee.",
          },
        },
        {
          op: "update",
          table: "card_fees",
          id: "fee_staged_bad",
          set: { fee_hkd: 1200 },
        },
      ],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toBe("invalid_patch");
      expect(bad.detail).toContain(
        "card_fees row violates fee_hkd/waiver_policy pairing",
      );
    }

    const good = await proposeChange(env.DB, {
      summary: "insert fee then update paired fields in same proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert",
          table: "card_fees",
          id: "fee_staged_good",
          set: {
            card_id: "card_hsbc_red",
            kind: "annual",
            fee_hkd: 0,
            waiver_policy: "not_applicable",
            text: "No annual fee.",
          },
        },
        {
          op: "update",
          table: "card_fees",
          id: "fee_staged_good",
          set: { fee_hkd: 1200, waiver_policy: "on_request" },
        },
      ],
    });
    expect(good.ok).toBe(true);
    if (good.ok) {
      const applied = await decideProposal(env.DB, good.proposal_id, {
        decision: "approve",
        decided_by: "owner@cardex.dev",
      });
      expect(applied.ok).toBe(true);
    }

    const afterDelete = await proposeChange(env.DB, {
      summary: "delete fee then update it in same proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "delete",
          table: "card_fees",
          id: "fee_scb_simply_annual",
        },
        {
          op: "update",
          table: "card_fees",
          id: "fee_scb_simply_annual",
          set: { fee_hkd: 1000, waiver_policy: "on_request" },
        },
      ],
    });
    expect(afterDelete.ok).toBe(false);
    if (!afterDelete.ok) {
      expect(afterDelete.error).toBe("invalid_patch");
      expect(afterDelete.detail).toContain(
        "card_fees row 'fee_scb_simply_annual' not found",
      );
    }
  });

  it("rejects duplicate inserts of the same row at propose time", async () => {
    const insert = {
      op: "insert" as const,
      table: "card_fees",
      id: "fee_dup_insert",
      set: {
        card_id: "card_hsbc_red",
        kind: "annual",
        fee_hkd: 0,
        waiver_policy: "not_applicable",
        text: "No annual fee.",
      },
    };
    const result = await proposeChange(env.DB, {
      summary: "insert the same new fee row twice",
      evidence_url: "https://example.invalid/evidence",
      patches: [insert, insert],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("invalid_patch");
      expect(result.detail).toContain(
        "card_fees 'fee_dup_insert' is inserted twice in this proposal",
      );
    }
  });

  it("rejects an insert conflicting with an existing row at propose time", async () => {
    const result = await proposeChange(env.DB, {
      summary: "update a fee then insert over it",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update",
          table: "card_fees",
          id: "fee_scb_simply_annual",
          set: { fee_hkd: 1000, waiver_policy: "on_request" },
        },
        {
          op: "insert",
          table: "card_fees",
          id: "fee_scb_simply_annual",
          set: {
            card_id: "card_scb_simply",
            kind: "annual",
            fee_hkd: 0,
            waiver_policy: "not_applicable",
            text: "No annual fee.",
          },
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("invalid_patch");
      expect(result.detail).toContain(
        "insert into card_fees 'fee_scb_simply_annual' conflicts with an existing row",
      );
    }
  });

  it("accepts delete-then-insert of the same row at propose time", async () => {
    const result = await proposeChange(env.DB, {
      summary: "delete a fee then re-insert it",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "delete",
          table: "card_fees",
          id: "fee_scb_simply_annual",
        },
        {
          op: "insert",
          table: "card_fees",
          id: "fee_scb_simply_annual",
          set: {
            card_id: "card_scb_simply",
            kind: "annual",
            fee_hkd: 0,
            waiver_policy: "not_applicable",
            text: "No annual fee.",
          },
        },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const applied = await decideProposal(env.DB, result.proposal_id, {
        decision: "approve",
        decided_by: "owner@cardex.dev",
      });
      expect(applied.ok).toBe(true);
    }
  });

  it("rejects a table outside the facts whitelist", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "proposals",
      id: "prop_x",
      set: { status: "applied" },
    });
    expect(errors).toEqual([
      "'proposals' is outside the patchable facts whitelist",
    ]);
  });

  it("rejects a column outside the table whitelist", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "terms",
      id: "term_dbs_quota",
      set: { bogus: 1 },
    });
    expect(errors).toEqual(["'bogus' is not a column of terms"]);
  });

  it("rejects timestamps and impossible dates in business-date fact columns", async () => {
    for (const column of [
      "last_verified_at",
      "effective_from",
      "effective_to",
      "register_by",
    ]) {
      for (const value of ["2026-12-31T16:00:00Z", "2026-02-30"]) {
        const errors = await validatePatch(env.DB, {
          op: "update",
          table: "terms",
          id: "term_dbs_register",
          set: { [column]: value },
        });
        expect(errors).toContain(
          `${column} must be a YYYY-MM-DD Hong Kong business date`,
        );
      }
    }

    expect(
      await validatePatch(env.DB, {
        op: "update",
        table: "terms",
        id: "term_dbs_register",
        set: { register_by: "2026-12-31" },
      }),
    ).toEqual([]);
  });

  it("rejects insert missing required columns", async () => {
    const errors = await validatePatch(env.DB, {
      op: "insert",
      table: "rates",
      id: "rate_new",
      set: { card_id: "card_dbs" },
    });
    expect(errors).toContain("insert missing required 'kind'");
  });

  it("rejects update with an empty set and delete carrying a set", async () => {
    expect(
      await validatePatch(env.DB, { op: "update", table: "terms", id: "t", set: {} }),
    ).toEqual(["update requires a non-empty set"]);
    expect(
      await validatePatch(env.DB, {
        op: "delete",
        table: "terms",
        id: "t",
        set: { text: "x" },
      }),
    ).toEqual(["delete must not carry set"]);
  });

  it("requires key for update/delete on composite-pk tables", async () => {
    const missing = await validatePatch(env.DB, {
      op: "delete",
      table: "rate_tags",
      id: "rate_hsbc_dining+dining",
    });
    expect(missing).toEqual([
      "delete on rate_tags must name {rate_id, tag_id} to find the row",
    ]);

    expect(
      await validatePatch(env.DB, {
        op: "delete",
        table: "rate_tags",
        id: "rate_hsbc_dining+dining",
        key: { rate_id: "rate_hsbc_dining", tag_id: "dining" },
      }),
    ).toEqual([]);
  });

  it("rejects a composite key carrying a null component", async () => {
    for (const op of ["update", "delete"] as const) {
      const errors = await validatePatch(env.DB, {
        op,
        table: "rate_tags",
        id: "rate_hsbc_dining+dining",
        key: { rate_id: null, tag_id: "dining" },
        ...(op === "update" ? { set: { tag_id: "x" } } : {}),
      });
      expect(errors).toContain(
        `${op} on rate_tags must name {rate_id, tag_id} to find the row`,
      );
    }
  });

  it("rejects delete of a row still referenced by other rows", async () => {
    const errors = await validatePatch(env.DB, {
      op: "delete",
      table: "cards",
      id: "card_hsbc_red",
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes("still reference"))).toBe(true);
  });

  const insertCard = {
    op: "insert",
    table: "cards",
    id: "card_ephemeral",
    set: { name: "Ephemeral Card", issuer: "Test", network: "visa" },
  };
  const insertRate = {
    op: "insert",
    table: "rates",
    id: "rate_ephemeral",
    set: {
      card_id: "card_ephemeral",
      kind: "rebate_percent",
      value: 4,
      unit: "percent",
    },
  };

  it("accepts deleting child rows before their parent in one proposal", async () => {
    const res = await proposeChange(env.DB, {
      summary: "add then retire a card and its rate in order",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        insertCard,
        insertRate,
        { op: "delete", table: "rates", id: "rate_ephemeral" },
        { op: "delete", table: "cards", id: "card_ephemeral" },
      ],
    });
    expect(res.ok).toBe(true);
  });

  it("rejects deleting a parent before its child rows in one proposal", async () => {
    const res = await proposeChange(env.DB, {
      summary: "retire a card before its rate",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        insertCard,
        insertRate,
        { op: "delete", table: "cards", id: "card_ephemeral" },
        { op: "delete", table: "rates", id: "rate_ephemeral" },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.detail).toContain("still reference");
  });

  it("rejects delete of a parent a same-proposal insert references", async () => {
    const res = await proposeChange(env.DB, {
      summary: "delete a card a new rate uses",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        insertCard,
        insertRate,
        { op: "delete", table: "cards", id: "card_ephemeral" },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.detail).toContain("still reference");
  });

  it("rejects delete when a pipe-bearing id collision would mask a live child", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cards (id, name, issuer, network) VALUES ` +
          `('c', 'Card C', 'Test', 'visa'), ('b|c', 'Card B', 'Test', 'visa')`,
      ),
      env.DB.prepare(`INSERT INTO aliases (text) VALUES ('a'), ('a|b')`),
      env.DB.prepare(
        `INSERT INTO alias_cards (alias_text, card_id) VALUES ` +
          `('a', 'b|c'), ('a|b', 'c')`,
      ),
    ]);
    const res = await proposeChange(env.DB, {
      summary: "delete one alias link and card c",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "delete",
          table: "alias_cards",
          id: "a+b|c",
          key: { alias_text: "a", card_id: "b|c" },
        },
        { op: "delete", table: "cards", id: "c" },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.detail).toContain("still reference");
  });

  it("accepts delete when an earlier update repoints the only child away", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cards (id, name, issuer, network) VALUES ` +
          `('card_tmp', 'Temp Card', 'Test', 'visa')`,
      ),
      env.DB.prepare(
        `INSERT INTO rates (id, card_id, kind, value, unit) VALUES ` +
          `('rate_tmp', 'card_tmp', 'rebate_percent', 4, 'percent')`,
      ),
    ]);
    const res = await proposeChange(env.DB, {
      summary: "move the rate then retire the card",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update",
          table: "rates",
          id: "rate_tmp",
          set: { card_id: "card_dbs" },
        },
        { op: "delete", table: "cards", id: "card_tmp" },
      ],
    });
    expect(res.ok).toBe(true);
  });

  it("accepts delete of a row that does not exist as a no-op", async () => {
    expect(
      await validatePatch(env.DB, {
        op: "delete",
        table: "cards",
        id: "card_not_in_catalog",
      }),
    ).toEqual([]);
  });

  it("rejects an enum value the table CHECK does not list", async () => {
    const errors = await validatePatch(env.DB, {
      op: "insert",
      table: "tags",
      id: "tag_bad_kind",
      set: { label: "Grocery", kind: "merchant" },
    });
    expect(errors).toContain("'kind' must be one of 'channel', 'category'");
  });

  it("rejects an insert whose foreign key does not reference a row", async () => {
    const errors = await validatePatch(env.DB, {
      op: "insert",
      table: "rates",
      id: "rate_missing_card",
      set: {
        card_id: "card_not_in_catalog",
        kind: "rebate_percent",
        value: 4,
        unit: "percent",
      },
    });
    expect(errors).toContain(
      "'card_id' = 'card_not_in_catalog' does not reference cards",
    );
  });

  it("accepts a proposal inserting a card and a rate on it in order", async () => {
    const res = await proposeChange(env.DB, {
      summary: "new card with its first rate in one proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert",
          table: "cards",
          id: "card_staged_parent",
          set: {
            name: "Staged Parent Card",
            issuer: "Test Bank",
            network: "visa",
          },
        },
        {
          op: "insert",
          table: "rates",
          id: "rate_staged_child",
          set: {
            card_id: "card_staged_parent",
            kind: "rebate_percent",
            value: 4,
            unit: "percent",
          },
        },
      ],
    });
    expect(res.ok).toBe(true);
  });

  it("rejects an update that breaks enum on a row inserted earlier in the same proposal", async () => {
    const res = await proposeChange(env.DB, {
      summary: "insert rate then corrupt its kind in one proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert",
          table: "rates",
          id: "rate_staged_enum",
          set: {
            card_id: "card_hsbc_red",
            kind: "rebate_percent",
            value: 4,
            unit: "percent",
          },
        },
        {
          op: "update",
          table: "rates",
          id: "rate_staged_enum",
          set: { kind: "not_a_kind" },
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("invalid_patch");
      expect(res.detail).toContain("'kind' must be one of");
    }
  });

  it("rejects a child referencing a parent deleted earlier in the same proposal", async () => {
    const res = await proposeChange(env.DB, {
      summary: "delete card then add a rate on it in one proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        { op: "delete", table: "cards", id: "card_hsbc_red" },
        {
          op: "insert",
          table: "rates",
          id: "rate_orphaned",
          set: {
            card_id: "card_hsbc_red",
            kind: "rebate_percent",
            value: 4,
            unit: "percent",
          },
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("invalid_patch");
      expect(res.detail).toContain("does not reference cards");
    }
  });

  it("rejects a proposal inserting the child before its parent", async () => {
    const res = await proposeChange(env.DB, {
      summary: "rate references a card inserted only later",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert",
          table: "rates",
          id: "rate_child_first",
          set: {
            card_id: "card_parent_later",
            kind: "rebate_percent",
            value: 4,
            unit: "percent",
          },
        },
        {
          op: "insert",
          table: "cards",
          id: "card_parent_later",
          set: {
            name: "Late Parent Card",
            issuer: "Test Bank",
            network: "visa",
          },
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("invalid_patch");
      expect(res.detail).toContain("does not reference cards");
    }
  });

  it("rejects a non-numeric fee_hkd that waiver pairing does not describe", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "card_fees",
      id: "fee_dbs_annual",
      set: { fee_hkd: "not-a-number" },
    });
    expect(errors).toContain(
      "'fee_hkd' must be null or a number greater than or equal to 0",
    );
  });

  it("rejects a rate whose unit does not belong to its kind", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "rates",
      id: "rate_hsbc_dining",
      set: { unit: "points_per_hkd" },
    });
    expect(errors).toContain(
      "'unit' must be 'percent' for a rebate, or a points unit for points",
    );
  });

  it("rejects an effective window whose start is after its end", async () => {
    const errors = await validatePatch(env.DB, {
      op: "update",
      table: "terms",
      id: "term_dbs_quota",
      set: { effective_from: "2026-12-01", effective_to: "2026-01-01" },
    });
    expect(errors).toContain(
      "effective_from must be on or before effective_to",
    );
  });

  it("requires composite pk columns inside set on insert", async () => {
    const errors = await validatePatch(env.DB, {
      op: "insert",
      table: "term_merchants",
      id: "term_x+KFC",
      set: { merchant: "KFC" },
    });
    expect(errors).toContain("insert missing required 'term_id'");
  });
});

// Property-based specs for the same ADR 0002 boundary: instead of naming
// example rows, these assert invariants over generated inputs — any table
// outside FACT_TABLES is refused, any non-column key is refused, and no key
// shape can locate a row it should not. FACT_TABLES is private to
// maintain.ts; drift between this mirror and the source fails loudly
// because a removed table starts failing the whitelist property.
describe("validatePatch invariants", () => {
  const FACT_TABLE_NAMES = [
    "alias_cards",
    "alias_tags",
    "aliases",
    "cards",
    "card_fees",
    "rate_tags",
    "rate_terms",
    "rates",
    "search_glosses",
    "tags",
    "term_merchants",
    "terms",
  ] as const;

  const scalarArb = fc.oneof(fc.string(), fc.integer(), fc.constant(null));
  const scalarMapArb = fc.dictionary(fc.string(), scalarArb);

  const tableInfo = async (table: string) => {
    const { results } = await env.DB
      .prepare(`PRAGMA table_info(${table})`)
      .all<{ name: string; pk: number }>();
    return results;
  };
  const pkColumns = (rows: { name: string; pk: number }[]) =>
    rows
      .filter((r) => r.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((r) => r.name);

  it("parsePatch accepts only scalar key/set maps, for any input", () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const p = parsePatch(raw);
        if (p === null) return;
        expect(["insert", "update", "delete"]).toContain(p.op);
        expect(typeof p.table).toBe("string");
        expect(typeof p.id).toBe("string");
        for (const m of [p.key, p.set]) {
          if (m === undefined) continue;
          expect(Array.isArray(m)).toBe(false);
          expect(
            Object.values(m).every(
              (v) =>
                v === null || typeof v === "string" || typeof v === "number",
            ),
          ).toBe(true);
        }
      }),
    );
  });

  it("rejects every table outside the facts whitelist", async () => {
    const outside = fc
      .string({ minLength: 1 })
      .filter((t) => !(FACT_TABLE_NAMES as readonly string[]).includes(t));
    await fc.assert(
      fc.asyncProperty(outside, async (table) => {
        const errors = await validatePatch(env.DB, {
          op: "update",
          table,
          id: "x",
          set: { a: 1 },
        });
        expect(errors).toEqual([
          `'${table}' is outside the patchable facts whitelist`,
        ]);
      }),
      { numRuns: 30 },
    );
  });

  it("accepts a search_glosses patch — gloss rows are curated data", async () => {
    const errors = await validatePatch(env.DB, {
      op: "insert",
      table: "search_glosses",
      id: "登記",
      set: { gloss: "register registration" },
    });
    expect(errors).toEqual([]);
  });

  it("rejects every set key that is not a real column", async () => {
    const columns = new Map<string, string[]>();
    for (const t of FACT_TABLE_NAMES) {
      columns.set(t, (await tableInfo(t)).map((r) => r.name));
    }
    const arb = fc.constantFrom(...FACT_TABLE_NAMES).chain((table) =>
      fc.record({
        table: fc.constant(table),
        op: fc.constantFrom("insert" as const, "update" as const),
        bogus: fc
          .string({ minLength: 1 })
          .filter((s) => !(columns.get(table) ?? []).includes(s)),
        set: scalarMapArb,
      }),
    );
    await fc.assert(
      fc.asyncProperty(arb, async ({ table, op, bogus, set }) => {
        const errors = await validatePatch(env.DB, {
          op,
          table,
          id: "prop_x",
          set: { ...set, [bogus]: 1 },
        });
        expect(errors).toContain(`'${bogus}' is not a column of ${table}`);
      }),
      { numRuns: 50 },
    );
  });

  it("rejects updates that write a primary key column", async () => {
    const pks = new Map<string, string[]>();
    for (const t of FACT_TABLE_NAMES) {
      pks.set(t, pkColumns(await tableInfo(t)));
    }
    const arb = fc.constantFrom(...FACT_TABLE_NAMES).chain((table) =>
      fc.record({
        table: fc.constant(table),
        pk: fc.constantFrom(...(pks.get(table) ?? ["id"])),
        set: scalarMapArb,
      }),
    );
    await fc.assert(
      fc.asyncProperty(arb, async ({ table, pk, set }) => {
        const cols = pks.get(table) ?? [];
        const errors = await validatePatch(env.DB, {
          op: "update",
          table,
          id: "row_x",
          key: Object.fromEntries(cols.map((c) => [c, "row_x"])),
          set: { ...set, [pk]: "changed" },
        });
        expect(errors).toContain(`cannot update primary key '${pk}'`);
      }),
      { numRuns: 30 },
    );
  });

  it("rejects update/delete when the key cannot locate the row", async () => {
    const pks = new Map<string, string[]>();
    for (const t of FACT_TABLE_NAMES) {
      pks.set(t, pkColumns(await tableInfo(t)));
    }
    const single = FACT_TABLE_NAMES.filter(
      (t) => (pks.get(t) ?? []).length === 1,
    );
    const composite = FACT_TABLE_NAMES.filter(
      (t) => (pks.get(t) ?? []).length > 1,
    );

    // Single-pk: a key naming a different id can never locate the row.
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...single),
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        async (table, id, other) => {
          fc.pre(other !== id);
          const pk = (pks.get(table) ?? [])[0];
          const errors = await validatePatch(env.DB, {
            op: "update",
            table,
            id,
            key: { [pk]: other },
            set: { x: 1 },
          });
          expect(errors).toContain("key does not match id");
        },
      ),
      { numRuns: 20 },
    );

    // Composite-pk: dropping any pk column leaves the row unfindable.
    const compositeArb = fc.constantFrom(...composite).chain((table) =>
      fc.record({
        table: fc.constant(table),
        drop: fc.constantFrom(...(pks.get(table) ?? [])),
      }),
    );
    await fc.assert(
      fc.asyncProperty(compositeArb, async ({ table, drop }) => {
        const cols = pks.get(table) ?? [];
        const key = Object.fromEntries(
          cols.filter((c) => c !== drop).map((c) => [c, "v"]),
        );
        const errors = await validatePatch(env.DB, {
          op: "delete",
          table,
          id: "x+y",
          key,
        });
        expect(errors).toContain(
          `delete on ${table} must name {${cols.join(", ")}} to find the row`,
        );
      }),
      { numRuns: 20 },
    );
  });

  it("rejects insert when set names a different primary key than the id", async () => {
    const pks = new Map<string, string[]>();
    for (const t of FACT_TABLE_NAMES) {
      pks.set(t, pkColumns(await tableInfo(t)));
    }
    const single = FACT_TABLE_NAMES.filter(
      (t) => (pks.get(t) ?? []).length === 1,
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...single),
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        async (table, id, other) => {
          fc.pre(other !== id);
          const pk = (pks.get(table) ?? [])[0];
          const errors = await validatePatch(env.DB, {
            op: "insert",
            table,
            id,
            set: { [pk]: other },
          });
          expect(errors).toContain(`set.${pk} does not match id`);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("a patch validatePatch accepts is a patch D1 can write", async () => {
    interface ColumnInfo {
      name: string;
      notnull: number;
      pk: number;
      type: string;
    }
    interface BaselineRow {
      table: string;
      id: string;
      key: Record<string, string | number | null>;
      values: Record<string, string | number | null>;
    }

    const columnsByTable = new Map<string, ColumnInfo[]>();
    for (const table of FACT_TABLE_NAMES) {
      const { results } = await env.DB.prepare(
        `PRAGMA table_info(${table})`,
      ).all<ColumnInfo>();
      columnsByTable.set(table, results);
    }

    const loadRows = async (table: string): Promise<BaselineRow[]> => {
      const cols = columnsByTable.get(table) ?? [];
      const pk = cols
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((c) => c.name);
      const { results } = await env.DB.prepare(
        `SELECT * FROM ${table}`,
      ).all<Record<string, string | number | null>>();
      return results.map((row) => ({
        table,
        id: pk.length === 1 ? String(row[pk[0]]) : pk.map((c) => row[c]).join("+"),
        key: Object.fromEntries(pk.map((c) => [c, row[c]])),
        values: Object.fromEntries(cols.map((c) => [c.name, row[c.name]])),
      }));
    };

    const rowsByTable = new Map<string, BaselineRow[]>();
    const refresh = async () => {
      for (const table of FACT_TABLE_NAMES) {
        rowsByTable.set(table, await loadRows(table));
      }
    };
    await refresh();

    const enumValues = (table: string, column: string): string[] => {
      const known: Record<string, Record<string, string[]>> = {
        tags: { kind: ["channel", "category"] },
        rates: {
          kind: ["rebate_percent", "points"],
          unit: ["percent", "points_per_hkd", "hkd_per_mile", "hkd_per_point"],
        },
        terms: {
          kind: [
            "cap",
            "exclusion",
            "fx_fee",
            "min_spend",
            "registration_required",
            "channel",
            "mcc",
            "quota",
            "merchant_list",
            "geo",
            "targeted",
            "eligibility",
            "settlement",
          ],
          ccy_scope: ["non_hkd", "hkd_outside_hk", "local_hkd"],
        },
        card_fees: {
          kind: ["annual"],
          waiver_policy: [
            "not_applicable",
            "first_year",
            "spend_threshold",
            "conditional",
            "on_request",
            "none_known",
            "unknown",
          ],
        },
      };
      return known[table]?.[column] ?? [];
    };

    const sample = <T>(pool: T[], n: number, fallback: T): T =>
      pool.length === 0 ? fallback : pool[n % pool.length];

    let insertSeq = 0;
    const freshId = (prefix: string) => {
      insertSeq += 1;
      return `${prefix}_${insertSeq}_${Math.random().toString(36).slice(2, 8)}`;
    };

    type PatchShape = {
      op: "insert" | "update" | "delete";
      table: string;
      id: string;
      key?: Record<string, string | number | null>;
      set?: Record<string, string | number | null>;
    };

    const pairFee = (
      set: Record<string, string | number | null>,
    ): void => {
      const fee = set.fee_hkd;
      const policy = set.waiver_policy;
      if (fee === 0) set.waiver_policy = "not_applicable";
      else if (fee === null || fee === undefined) {
        if (policy === "not_applicable") set.waiver_policy = "unknown";
      } else if (typeof fee === "number" && policy === "not_applicable") {
        set.waiver_policy = "on_request";
      }
    };

    const DATE_LIKE_COLUMNS = new Set([
      "effective_from",
      "effective_to",
      "last_verified_at",
      "register_by",
    ]);
    const NUMERIC_COLUMNS = new Set([
      "value",
      "fee_hkd",
      "cap_hkd",
      "threshold_hkd",
      "quota_n",
      "post_within_days",
      "anchor_days",
    ]);

    const legalColumnValue = (
      table: string,
      column: string,
      slot: number,
    ): string | number | null => {
      const referent = liveFk(column, slot);
      if (referent) return referent;
      const allowed = enumValues(table, column);
      if (allowed.length > 0) return sample(allowed, slot, allowed[0]);
      if (column === "unit" && table === "rates") {
        return slot % 2 === 0 ? "percent" : "points_per_hkd";
      }
      if (DATE_LIKE_COLUMNS.has(column)) return "2026-06-01";
      if (NUMERIC_COLUMNS.has(column)) return 1 + (slot % 20);
      if (column === "priority" || column === "exclusive_group") return null;
      return `v${slot}`;
    };

    const fkParents: Record<string, { table: string; key: string }> = {
      card_id: { table: "cards", key: "id" },
      rate_id: { table: "rates", key: "id" },
      term_id: { table: "terms", key: "id" },
      tag_id: { table: "tags", key: "id" },
      alias_text: { table: "aliases", key: "text" },
    };

    const liveFk = (column: string, slot: number): string | null => {
      const parent = fkParents[column];
      if (!parent) return null;
      const pool = rowsByTable.get(parent.table) ?? [];
      if (pool.length === 0) return null;
      const row = sample(pool, slot, pool[0]);
      const value = row.key[parent.key] ?? row.values[parent.key];
      return value === null || value === undefined ? null : String(value);
    };

    type ScalarSet = Record<string, string | number | null>;

    const fillBaselineColumn = (
      table: string,
      set: ScalarSet,
      col: ColumnInfo,
      slot: number,
      id: string,
      singlePk: boolean,
    ): void => {
      if (col.pk > 0 && singlePk) {
        set[col.name] = id;
        return;
      }
      const referent = liveFk(col.name, slot + col.pk);
      if (referent) {
        set[col.name] = referent;
        return;
      }
      if (col.notnull !== 1 && col.pk === 0 && slot % 3 !== 0) return;
      set[col.name] = legalColumnValue(table, col.name, slot);
    };

    const TABLE_BASELINE_OVERRIDES: Record<
      string,
      (set: ScalarSet, slot: number) => void
    > = {
      rates: (set, slot) => {
        set.kind = slot % 2 === 0 ? "rebate_percent" : "points";
        set.unit = set.kind === "rebate_percent" ? "percent" : "points_per_hkd";
        set.value = 4;
      },
      terms: (set) => {
        set.kind = "cap";
      },
      card_fees: (set) => {
        set.kind = "annual";
        set.waiver_policy = "on_request";
        set.fee_hkd = 100;
        set.text = "oracle baseline fee";
        pairFee(set);
      },
      tags: (set, slot) => {
        set.kind = slot % 2 === 0 ? "category" : "channel";
      },
    };

    const rotateCompositePk = (
      table: string,
      set: ScalarSet,
      pk: ColumnInfo[],
      slot: number,
    ): void => {
      const occupied = new Set(
        (rowsByTable.get(table) ?? []).map((row) =>
          pk.map((c) => String(row.values[c.name])).join("|"),
        ),
      );
      const rotate = (column: string, n: number): boolean => {
        for (let step = 0; step < 12; step += 1) {
          const next = liveFk(column, slot + n + step);
          if (!next) return false;
          set[column] = next;
          const token = pk.map((c) => String(set[c.name])).join("|");
          if (!occupied.has(token)) return true;
        }
        return false;
      };
      for (const col of pk) {
        if (rotate(col.name, col.pk)) break;
      }
    };

    const insertBaseline = (table: string, slot: number): PatchShape => {
      const cols = columnsByTable.get(table) ?? [];
      const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
      const id = freshId(table);
      const set: ScalarSet = {};
      for (const col of cols) {
        fillBaselineColumn(table, set, col, slot, id, pk.length === 1);
      }
      TABLE_BASELINE_OVERRIDES[table]?.(set, slot);
      if (pk.length > 1) {
        rotateCompositePk(table, set, pk, slot);
        return {
          op: "insert",
          table,
          id: pk.map((c) => String(set[c.name])).join("+"),
          set,
        };
      }
      return { op: "insert", table, id, set };
    };

    const existing = (
      table: string,
      slot: number,
    ): BaselineRow | null => {
      const rows = rowsByTable.get(table) ?? [];
      return rows.length === 0 ? null : sample(rows, slot, rows[0]);
    };

    type Mutation =
      | "none"
      | "null_column"
      | "type_swap"
      | "near_miss_enum"
      | "missing_fk"
      | "negative"
      | "swapped_dates"
      | "unknown_column"
      | "drop_column";

    const mutations: Mutation[] = [
      "none",
      "none",
      "null_column",
      "type_swap",
      "near_miss_enum",
      "missing_fk",
      "negative",
      "swapped_dates",
      "unknown_column",
      "drop_column",
    ];

    const generated = fc.record(
      {
        table: fc.constantFrom(...FACT_TABLE_NAMES),
        op: fc.constantFrom("insert" as const, "update" as const, "delete" as const),
        slot: fc.integer({ min: 0, max: 10_000 }),
        mutation: fc.constantFrom(...mutations),
        columnSlot: fc.integer({ min: 0, max: 40 }),
      },
    );

    type GenShape = {
      table: string;
      op: "insert" | "update" | "delete";
      slot: number;
      mutation: Mutation;
      columnSlot: number;
    };

    const deleteBase = (g: GenShape): PatchShape | null => {
      const row = existing(g.table, g.slot);
      return row
        ? { op: g.op, table: g.table, id: row.id, key: row.key }
        : null;
    };

    const cardFeeUpdateSet = (
      set: ScalarSet,
      row: BaselineRow,
      col: ColumnInfo,
      g: GenShape,
    ): void => {
      set.fee_hkd = typeof row.values.fee_hkd === "number" ? row.values.fee_hkd : 100;
      set.waiver_policy = row.values.waiver_policy ?? "on_request";
      if (col.name !== "fee_hkd" && col.name !== "waiver_policy") {
        set[col.name] = legalColumnValue(g.table, col.name, g.slot);
      }
      pairFee(set);
    };

    const updateBase = (g: GenShape): PatchShape | null => {
      const row = existing(g.table, g.slot);
      if (!row) return null;
      const cols = (columnsByTable.get(g.table) ?? []).filter(
        (c) => c.pk === 0,
      );
      if (cols.length === 0) return null;
      const col = sample(cols, g.columnSlot, cols[0]);
      const set: ScalarSet = {
        [col.name]: legalColumnValue(g.table, col.name, g.slot),
      };
      if (g.table === "card_fees") cardFeeUpdateSet(set, row, col, g);
      if (g.table === "rates" && (col.name === "kind" || col.name === "unit")) {
        set.kind = "rebate_percent";
        set.unit = "percent";
      }
      return { op: g.op, table: g.table, id: row.id, key: row.key, set };
    };

    const baseFor = (g: GenShape): PatchShape | null => {
      if (g.op === "delete") return deleteBase(g);
      if (g.op === "update") return updateBase(g);
      return insertBaseline(g.table, g.slot);
    };

    const mutationApplies = (
      base: PatchShape | null,
      g: GenShape,
    ): base is PatchShape & { set: ScalarSet } =>
      base !== null &&
      g.op !== "delete" &&
      g.mutation !== "none" &&
      "set" in base &&
      base.set !== undefined &&
      base.set !== null;

    type MutCtx = {
      set: ScalarSet;
      table: string;
      cols: ColumnInfo[];
      mutable: ColumnInfo[];
      pick: (
        matches: (column: ColumnInfo) => boolean,
      ) => ColumnInfo | undefined;
    };

    const NEGATIVE_TARGETS = new Set([
      "value",
      "fee_hkd",
      "cap_hkd",
      "priority",
      "quota_n",
    ]);

    const MUTATORS: Record<string, (ctx: MutCtx) => void> = {
      null_column: ({ set, pick }) => {
        const target = pick(() => true);
        if (target) set[target.name] = null;
      },
      type_swap: ({ set, table, pick }) => {
        const target = pick(
          (column) =>
            enumValues(table, column.name).length === 0 &&
            !liveFk(column.name, 0),
        );
        if (target) {
          set[target.name] =
            typeof set[target.name] === "number" ? "not-a-number" : 7;
        }
      },
      near_miss_enum: ({ set, table, pick }) => {
        const target = pick(
          (column) => enumValues(table, column.name).length > 0,
        );
        if (target) {
          set[target.name] = `${enumValues(table, target.name)[0]}_near_miss`;
        }
      },
      missing_fk: ({ set, pick }) => {
        const target = pick((column) => liveFk(column.name, 0) !== null);
        if (target) set[target.name] = `missing_${freshId(target.name)}`;
      },
      negative: ({ set, pick }) => {
        const target = pick((column) => NEGATIVE_TARGETS.has(column.name));
        if (target) set[target.name] = -3;
      },
      swapped_dates: ({ set, mutable }) => {
        if (mutable.some((column) => column.name === "effective_from")) {
          set.effective_from = "2026-12-01";
          set.effective_to = "2026-01-01";
        }
      },
      unknown_column: ({ set }) => {
        set.not_a_column = "x";
      },
      drop_column: ({ set, cols }) => {
        const required = cols.find(
          (c) => c.notnull === 1 && c.pk === 0 && c.name in set,
        );
        if (required) delete set[required.name];
      },
    };

    const build = (g: GenShape): PatchShape | null => {
      const base = baseFor(g);
      if (!mutationApplies(base, g)) return base;
      const cols = columnsByTable.get(g.table) ?? [];
      const mutable = cols.filter((c) => c.pk === 0);
      const pick = (
        matches: (column: ColumnInfo) => boolean,
      ): ColumnInfo | undefined => {
        const hits = mutable.filter(matches);
        return hits.length === 0 ? undefined : sample(hits, g.columnSlot, hits[0]);
      };
      const set = { ...base.set };
      MUTATORS[g.mutation]?.({ set, table: g.table, cols, mutable, pick });
      if (g.table === "card_fees" && g.mutation !== "null_column") pairFee(set);
      return { ...base, set };
    };

    let acceptedAndExecuted = 0;
    await fc.assert(
      fc.asyncProperty(generated, async (g) => {
        const patch = build(g);
        if (!patch) return;
        const errors = await validatePatch(env.DB, patch);
        if (errors.length > 0) return;
        const specRows = columnsByTable.get(patch.table) ?? [];
        const spec = {
          pk: specRows
            .filter((c) => c.pk > 0)
            .sort((a, b) => a.pk - b.pk)
            .map((c) => c.name),
          required: specRows
            .filter((c) => c.notnull === 1 && c.pk === 0)
            .map((c) => c.name),
          columns: specRows.map((c) => c.name),
        };
        const parsed = parsePatch(patch);
        if (!parsed) {
          throw new Error(`accepted patch did not parse: ${JSON.stringify(patch)}`);
        }
        const statements = patchStatements(parsed, spec);
        try {
          acceptedAndExecuted += 1;
          await env.DB.batch(
            statements.map(({ sql, params }) =>
              params.length
                ? env.DB.prepare(sql).bind(...params)
                : env.DB.prepare(sql),
            ),
          );
        } catch (e) {
          throw new Error(
            `validatePatch accepted a patch D1 rejected\n` +
              `patch: ${JSON.stringify(patch)}\n` +
              `cause: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        if (patch.op === "insert" || patch.op === "delete") await refresh();
      }),
      { numRuns: 100 },
    );
    expect(acceptedAndExecuted).toBeGreaterThan(20);
  });
});

describe("proposeChange", () => {
  const good = {
    summary: "DBS quota raised to 15,000",
    evidence_url: "https://example.invalid/evidence",
    excerpt: "the first 15,000 registered cardholders",
    patches: [
      {
        op: "update" as const,
        table: "terms",
        id: "term_dbs_quota",
        set: { quota_n: 15000 },
      },
    ],
  };

  it("inserts a pending proposal and returns its id", async () => {
    const res = await proposeChange(env.DB, good);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const view = await getProposal(env.DB, res.proposal_id);
    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.proposal).toMatchObject({
      status: "pending",
      proposed_by: "maintainer",
    });
  });

  it("stamps the credential identity on the proposal", async () => {
    const res = await proposeChange(env.DB, good);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const view = await getProposal(env.DB, res.proposal_id);
    if (!view.ok) return;
    expect(view.proposal).toMatchObject({ proposed_by: "maintainer" });
  });

  it("rejects when evidence_url is missing", async () => {
    const res = await proposeChange(env.DB, { ...good, evidence_url: "" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("invalid_proposal");
  });

  it("rejects a non-http(s) evidence_url", async () => {
    for (const evidence_url of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com/x",
      "not-a-url",
    ]) {
      const res = await proposeChange(env.DB, { ...good, evidence_url });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_proposal");
    }
  });

  it("rejects overlong free text and oversized patch lists", async () => {
    for (const input of [
      { summary: "s".repeat(501) },
      { excerpt: "e".repeat(4001) },
      { evidence_url: "https://example.com/" + "a".repeat(2048) },
    ]) {
      const res = await proposeChange(env.DB, { ...good, ...input });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_proposal");
    }

    const many = await proposeChange(env.DB, {
      ...good,
      patches: Array.from({ length: 51 }, () => good.patches[0]),
    });
    expect(many.ok).toBe(false);
    if (!many.ok) expect(many.error).toBe("invalid_proposal");
  });

  it("rejects new proposals once the pending queue is full", async () => {
    await env.DB.prepare(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 100)
       INSERT INTO proposals (id, proposed_by, summary, evidence_url, patches, status, created_at)
       SELECT 'prop_fill_' || x, 'grokbot', 's', 'https://e/x', '[]', 'pending', ?1 FROM c`,
    )
      .bind(new Date().toISOString())
      .run();

    const res = await proposeChange(env.DB, good);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("invalid_proposal");
  });

  it("rejects when any patch fails validation", async () => {
    const res = await proposeChange(env.DB, {
      ...good,
      patches: [
        ...good.patches,
        { op: "update" as const, table: "nope", id: "x", set: { a: 1 } },
      ],
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe("invalid_patch");
    expect(res.detail).toContain("nope");
  });
});

describe("proposeChange idempotency", () => {
  const base = {
    summary: "DBS quota raised to 15,000",
    evidence_url: "https://example.invalid/evidence",
    excerpt: "the first 15,000 registered cardholders",
    patches: [
      {
        op: "update" as const,
        table: "terms",
        id: "term_dbs_quota",
        set: { quota_n: 15000 },
      },
    ],
  };

  const pendingCount = async () => {
    const row = await env.DB
      .prepare(`SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'`)
      .first<{ n: number }>();
    return row?.n ?? 0;
  };

  const statusOf = async (id: string) =>
    await env.DB
      .prepare(`SELECT status, dedup_key FROM proposals WHERE id = ?`)
      .bind(id)
      .first<{ status: string; dedup_key: string | null }>();

  const tagInsert = {
    summary: "add a probe tag",
    evidence_url: "https://example.invalid/evidence",
    patches: [
      {
        op: "insert" as const,
        table: "tags",
        id: "tag_probe",
        set: { label: "Probe", kind: "category" },
      },
    ],
  };

  const claimHookedDb = (hook: () => Promise<void>): D1Database => {
    let fired = false;
    const wrapRun = (stmt: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(stmt, {
        get(target, prop, recv) {
          if (prop === "run") {
            return async () => {
              const res = await target.run();
              if (!fired) {
                fired = true;
                await hook();
              }
              return res;
            };
          }
          if (prop === "bind") {
            return (...args: unknown[]) => wrapRun(target.bind(...args));
          }
          return Reflect.get(target, prop, recv);
        },
      });
    return new Proxy(env.DB, {
      get(target, prop, recv) {
        if (prop === "prepare") {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            return sql.includes("SET status = 'approved'")
              ? wrapRun(stmt)
              : stmt;
          };
        }
        return Reflect.get(target, prop, recv);
      },
    });
  };

  it("collapses an identical resubmission while pending", async () => {
    const before = await pendingCount();
    const first = await proposeChange(env.DB, base);
    const again = await proposeChange(env.DB, { ...base });
    expect(again.ok).toBe(true);
    if (!first.ok || !again.ok) return;
    expect(again.proposal_id).toBe(first.proposal_id);
    expect(again.deduplicated).toBe(true);
    expect(again.status).toBe("pending");
    expect(await pendingCount()).toBe(before + 1);
  });

  it("returns deduplicated: false and status pending on a fresh proposal", async () => {
    const res = await proposeChange(env.DB, base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.deduplicated).toBe(false);
    expect(res.status).toBe("pending");
  });

  it("treats reordered set and patch fields as identical content", async () => {
    const first = await proposeChange(env.DB, {
      ...base,
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 15000, kind: "quota" },
        },
      ],
    });
    const again = await proposeChange(env.DB, {
      ...base,
      patches: [
        {
          set: { kind: "quota", quota_n: 15000 },
          id: "term_dbs_quota",
          table: "terms",
          op: "update" as const,
        },
      ],
    });
    expect(again.ok).toBe(true);
    if (!first.ok || !again.ok) return;
    expect(again.proposal_id).toBe(first.proposal_id);
    expect(again.deduplicated).toBe(true);
  });

  it("treats a reordered patch array as distinct content", async () => {
    const second = {
      op: "update" as const,
      table: "terms",
      id: "term_dbs_min_spend",
      set: { cap_hkd: 100 },
    };
    const first = await proposeChange(env.DB, {
      ...base,
      patches: [...base.patches, second],
    });
    const again = await proposeChange(env.DB, {
      ...base,
      patches: [second, ...base.patches],
    });
    expect(first.ok && again.ok).toBe(true);
    if (!first.ok || !again.ok) return;
    expect(again.proposal_id).not.toBe(first.proposal_id);
    expect(again.deduplicated).toBe(false);
  });

  it("lets a burst of distinct proposals through", async () => {
    const before = await pendingCount();
    const ids = new Set<string>();
    for (const summary of [
      "HSBC fee waiver change",
      "Citi FX fee term update",
      "SCB dining rate correction",
    ]) {
      const res = await proposeChange(env.DB, { ...base, summary });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.deduplicated).toBe(false);
      ids.add(res.proposal_id);
    }
    expect(ids.size).toBe(3);
    expect(await pendingCount()).toBe(before + 3);
  });

  it("collapses a retry even when the pending queue is full", async () => {
    const first = await proposeChange(env.DB, base);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const pending = await pendingCount();
    await env.DB
      .prepare(
        `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?1)
         INSERT INTO proposals (id, proposed_by, summary, evidence_url, ` +
          `patches, status, created_at)
         SELECT 'prop_fill_' || x, 'grokbot', 's', 'https://e/x', '[]', ` +
          `'pending', ?2 FROM c`,
      )
      .bind(100 - pending, new Date().toISOString())
      .run();

    const again = await proposeChange(env.DB, { ...base });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.proposal_id).toBe(first.proposal_id);
    expect(again.deduplicated).toBe(true);
  });

  it("treats an identical resubmission after the owner decides as a new proposal", async () => {
    const first = await proposeChange(env.DB, base);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const decided = await decideProposal(env.DB, first.proposal_id, {
      decision: "reject",
      decided_by: "owner@cardex.dev",
      note: "source could not be verified",
    });
    expect(decided.ok).toBe(true);

    const again = await proposeChange(env.DB, { ...base });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.proposal_id).not.toBe(first.proposal_id);
    expect(again.deduplicated).toBe(false);
    expect(again.status).toBe("pending");
  });

  it("collapses concurrent identical submissions to one row", async () => {
    const before = await pendingCount();
    const [a, b] = await Promise.all([
      proposeChange(env.DB, base),
      proposeChange(env.DB, { ...base }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.proposal_id).toBe(b.proposal_id);
    expect(await pendingCount()).toBe(before + 1);
  });

  it("lands an amended-away resubmission as a new row", async () => {
    const first = await proposeChange(env.DB, base);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const amended = await amendProposal(env.DB, first.proposal_id, {
      ...base,
      summary: "DBS quota raised to 16,000",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 16000 },
        },
      ],
    });
    expect(amended.ok).toBe(true);

    const again = await proposeChange(env.DB, { ...base });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.proposal_id).not.toBe(first.proposal_id);
    expect(again.deduplicated).toBe(false);
  });

  it("fails invalid_proposal when amend makes a proposal identical to another pending one", async () => {
    const a = await proposeChange(env.DB, base);
    const b = await proposeChange(env.DB, {
      ...base,
      summary: "HSBC fee waiver change",
    });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    const res = await amendProposal(env.DB, b.proposal_id, { ...base });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("invalid_proposal");
  });

  it("fails identically on resubmission when the proposal never landed", async () => {
    const before = await pendingCount();
    const bad = {
      ...base,
      patches: [
        ...base.patches,
        { op: "update" as const, table: "nope", id: "x", set: { a: 1 } },
      ],
    };
    for (const res of [
      await proposeChange(env.DB, bad),
      await proposeChange(env.DB, { ...bad }),
    ]) {
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_patch");
    }
    expect(await pendingCount()).toBe(before);
  });

  it("dedups a resubmission during the approve claim and releases a failed apply to pending", async () => {
    const first = await proposeChange(env.DB, tagInsert);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    await env.DB
      .prepare(
        `INSERT INTO tags (id, label, kind) ` +
          `VALUES ('tag_probe', 'Probe', 'category')`,
      )
      .run();

    let twinId: string | null = null;
    const hooked = claimHookedDb(async () => {
      const twin = await proposeChange(env.DB, tagInsert);
      expect(twin.ok).toBe(true);
      if (twin.ok) {
        twinId = twin.proposal_id;
        expect(twin.deduplicated).toBe(true);
        expect(twin.status).toBe("approved");
      }
    });

    const res = await decideProposal(hooked, first.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });

    expect(twinId).toBe(first.proposal_id);
    expect(res.ok).toBe(false);

    expect((await statusOf(first.proposal_id))?.status).toBe("pending");
    const again = await decideProposal(env.DB, first.proposal_id, {
      decision: "reject",
      decided_by: "owner@cardex.dev",
      note: "cleanup",
    });
    expect(again.ok).toBe(true);
  });

  it("dedups a resubmission during the approve claim that then applies cleanly", async () => {
    const before = await pendingCount();
    const first = await proposeChange(env.DB, tagInsert);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    let twinId: string | null = null;
    const hooked = claimHookedDb(async () => {
      const twin = await proposeChange(env.DB, tagInsert);
      if (twin.ok) twinId = twin.proposal_id;
    });

    const res = await decideProposal(hooked, first.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });

    expect(res.ok).toBe(true);
    expect(twinId).toBe(first.proposal_id);
    expect((await statusOf(first.proposal_id))?.status).toBe("applied");
    expect(await pendingCount()).toBe(before);
  });

  it("fails invalid_proposal when amend makes a proposal identical to a claimed one", async () => {
    const a = await proposeChange(env.DB, base);
    const b = await proposeChange(env.DB, {
      ...base,
      summary: "HSBC fee waiver change",
    });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    await env.DB
      .prepare(`UPDATE proposals SET status = 'approved' WHERE id = ?`)
      .bind(a.proposal_id)
      .run();

    const res = await amendProposal(env.DB, b.proposal_id, { ...base });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("invalid_proposal");
  });
});

describe("listReports / listProposals / getProposal", () => {
  it("listReports returns the seeded quarantine row", async () => {
    const res = await listReports(env.DB, {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.reports.map((r) => r.id)).toEqual(["rpt_seed_001"]);
  });

  it("listReports pages by offset and reports the unfiltered total", async () => {
    await env.DB.batch(
      Array.from({ length: 60 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO reports (id, target_kind, target_id, field, ` +
            `claimed_value, reported_at) VALUES (?, 'card', 'card_dbs', ` +
            `'name', 'x', ?)`,
        ).bind(
          `rpt_fill_${i}`,
          `2026-10-10T${String(i % 24).padStart(2, "0")}:00:00Z`,
        ),
      ),
    );

    const first = await listReports(env.DB, { limit: 50 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.total).toBe(61);
    expect(first.reports).toHaveLength(50);

    const rest = await listReports(env.DB, { limit: 50, offset: 50 });
    expect(rest.ok).toBe(true);
    if (!rest.ok) return;
    expect(rest.total).toBe(61);
    expect(rest.reports).toHaveLength(11);
  });

  it("listReports keyset-pages past rows that arrive mid-export", async () => {
    await env.DB.batch(
      Array.from({ length: 60 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO reports (id, target_kind, target_id, field, ` +
            `claimed_value, reported_at) VALUES (?, 'card', 'card_dbs', ` +
            `'name', 'x', ?)`,
        ).bind(
          `rpt_fill_${String(i).padStart(3, "0")}`,
          `2026-10-10T00:00:${String(i).padStart(2, "0")}Z`,
        ),
      ),
    );

    const first = await listReports(env.DB, { limit: 50 });
    if (!first.ok) return;

    // A report lands between pages — the offset page would repeat the tail
    // row; the cursor page must not.
    await env.DB.prepare(
      `INSERT INTO reports (id, target_kind, target_id, field, ` +
        `claimed_value, reported_at) VALUES ('rpt_new', 'card', ` +
        `'card_dbs', 'name', 'x', '2027-01-01T00:00:00Z')`,
    ).run();

    const last = first.reports[first.reports.length - 1];
    const rest = await listReports(env.DB, {
      limit: 50,
      cursor: { before: last.reported_at as string, beforeId: last.id as string },
    });
    expect(rest.ok).toBe(true);
    if (!rest.ok) return;
    expect(rest.total).toBe(62);
    expect(rest.reports.map((r) => r.id)).not.toContain(last.id);

    const seen = new Set([
      ...first.reports.map((r) => r.id),
      ...rest.reports.map((r) => r.id),
    ]);
    expect(seen.size).toBe(61);
    expect(seen.has("rpt_new")).toBe(false);
    expect(seen.has("rpt_seed_001")).toBe(true);
  });

  it("listProposals filters by status", async () => {
    const res = await listProposals(env.DB, { status: "pending" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.proposals.map((p) => p.id)).toEqual(["prop_seed_001"]);
    expect(res.proposals.every((p) => p.status === "pending")).toBe(true);
  });

  it("listProposals scopes to proposed_by — seed 'grokbot' rows are not the maintainer's", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "a real maintainer proposal",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 15000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);

    const res = await listProposals(env.DB, {
      status: "pending",
      proposed_by: "maintainer",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const ids = res.proposals.map((p) => p.id);
    expect(ids).not.toContain("prop_seed_001");
    if (proposed.ok) expect(ids).toContain(proposed.proposal_id);
  });

  it("getProposal hides rows outside the requested proposer identity", async () => {
    const res = await getProposal(env.DB, "prop_seed_001", "maintainer");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("not_found");
  });

  it("getProposal parses patches and joins the current row as old", async () => {
    const res = await getProposal(env.DB, "prop_seed_001");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.proposal.patches[0].op).toBe("update");
    const old = res.proposal.patches[0].old as { quota_n: number } | null;
    expect(old?.quota_n).toBe(10000);
  });

  it("getProposal returns not_found for an unknown id", async () => {
    const res = await getProposal(env.DB, "prop_nope");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("not_found");
  });

  it("shows the existing row as old on an insert that would collide", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "insert a tag another proposal beats us to",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert" as const,
          table: "tags",
          id: "zz_collision",
          set: { label: "Collision", kind: "category" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    await env.DB.prepare(
      `INSERT INTO tags (id, label, kind) VALUES ('zz_collision', 'Collision', 'category')`,
    ).run();

    const res = await getProposal(env.DB, proposed.proposal_id);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.proposal.patches[0].old).toMatchObject({
      id: "zz_collision",
      label: "Collision",
      kind: "category",
    });
  });
});

// Model-based keyset spec: for any cursor, the page must equal the same
// (reported_at DESC, id DESC) ordering recomputed in JS over the live
// table — no duplicates, no gaps, regardless of timestamp collisions.
describe("listReports keyset invariants", () => {
  it("returns exactly the rows strictly after the cursor", async () => {
    const stamps = fc.sample(
      fc.constantFrom(
        "2026-09-30T00:00:00Z",
        "2026-10-01T00:00:00Z",
        "2026-10-02T00:00:00Z",
      ),
      40,
    );
    await env.DB.batch(
      stamps.map((ts, i) =>
        env.DB
          .prepare(
            `INSERT INTO reports (id, target_kind, target_id, field, ` +
              `claimed_value, reported_at) VALUES (?, 'card', 'card_dbs', ` +
              `'name', 'x', ?)`,
          )
          .bind(`rpt_pbt_${String(i).padStart(2, "0")}`, ts),
      ),
    );

    const { results: all } = await env.DB
      .prepare("SELECT id, reported_at FROM reports")
      .all<{ id: string; reported_at: string }>();
    const ordered = [...all].sort(
      (a, b) =>
        b.reported_at.localeCompare(a.reported_at) ||
        b.id.localeCompare(a.id),
    );

    const cursorArb = fc.oneof(
      fc
        .constantFrom(...all)
        .map((r) => ({ before: r.reported_at, beforeId: r.id })),
      fc.record({
        before: fc.constantFrom(
          "2026-09-30T00:00:00Z",
          "2026-10-01T00:00:00Z",
          "2026-10-02T00:00:00Z",
          "2026-11-01T00:00:00Z",
        ),
        beforeId: fc.string({ minLength: 1, maxLength: 12 }),
      }),
    );
    let nonEmpty = 0;
    await fc.assert(
      fc.asyncProperty(
        cursorArb,
        fc.integer({ min: 1, max: 60 }),
        async (cursor, limit) => {
          const res = await listReports(env.DB, {
            cursor: { before: cursor.before, beforeId: cursor.beforeId },
            limit,
          });
          if (!res.ok) throw new Error("unreachable");
          const expected = ordered
            .filter(
              (r) =>
                r.reported_at < cursor.before ||
                (r.reported_at === cursor.before && r.id < cursor.beforeId),
            )
            .map((r) => r.id)
            .slice(0, limit);
          if (res.reports.length > 0) nonEmpty += 1;
          expect(res.reports.map((r) => r.id)).toEqual(expected);
        },
      ),
      { numRuns: 40 },
    );
    // Coverage floor: most cursors sit mid-table, so empty pages should
    // be the minority — a generator regression starving them is caught.
    expect(nonEmpty).toBeGreaterThanOrEqual(10);
  });

});

describe("listProposals invariants", () => {
  it("returns only the requested status, newest first, capped by limit", async () => {
    const statuses = ["pending", "applied", "rejected"] as const;
    await env.DB.batch(
      Array.from({ length: 12 }, (_, i) =>
        env.DB
          .prepare(
            `INSERT INTO proposals (id, proposed_by, summary, evidence_url, ` +
              `patches, status, created_at) VALUES (?, 'm', 's', ` +
              `'https://e/x', '[]', ?, ?)`,
          )
          .bind(
            `prop_pbt_${String(i).padStart(2, "0")}`,
            statuses[i % 3],
            `2026-10-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
          ),
      ),
    );
    const { results: all } = await env.DB
      .prepare("SELECT id, status, created_at FROM proposals")
      .all<{ id: string; status: string; created_at: string }>();

    await fc.assert(
      fc.asyncProperty(
        fc.option(
          fc.constantFrom("pending", "applied", "rejected", "bogus"),
          { nil: undefined },
        ),
        fc.integer({ min: -5, max: 150 }),
        async (status, limit) => {
          const res = await listProposals(env.DB, { status, limit });
          if (!res.ok) return;
          const pageLimit = Math.min(Math.max(limit, 1), 100);
          const expected = all
            .filter((r) => status === undefined || r.status === status)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(0, pageLimit)
            .map((r) => r.id);
          expect(res.proposals.map((p) => p.id)).toEqual(expected);
        },
      ),
      { numRuns: 30 },
    );
  });
});

// Defense in depth for the apply path: validatePatch whitelists identifiers,
// and patchStatements quotes them so a skipped-validation caller fails
// closed instead of executing a smuggled fragment. TableSpec is private, so
// the spec is rebuilt from the same PRAGMA the source reads.
describe("patchStatements identifier quoting", () => {
  const specFor = async (table: string) => {
    const { results } = await env.DB
      .prepare(`PRAGMA table_info(${table})`)
      .all<{
        name: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>();
    const pk = results
      .filter((r) => r.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((r) => r.name);
    const nonKeyRequired = results
      .filter((r) => r.notnull === 1 && r.dflt_value === null && r.pk === 0)
      .map((r) => r.name);
    return {
      pk,
      required: [...pk, ...nonKeyRequired],
      columns: results.map((r) => r.name),
    };
  };

  it("quoteSqlIdent wraps identifiers and escapes embedded quotes", () => {
    expect(quoteSqlIdent("quota_n")).toBe('"quota_n"');
    expect(quoteSqlIdent('quota"n')).toBe('"quota""n"');
  });

  it("pkTokenFor distinguishes rows whose join encoding would collide", () => {
    const spec = { pk: ["a", "b"], required: ["a", "b"], columns: ["a", "b"] };
    expect(pkTokenFor(spec, { a: "x", b: "y|z" })).not.toBe(
      pkTokenFor(spec, { a: "x|y", b: "z" }),
    );
  });

  it("quotes the table and column identifiers in a generated INSERT", async () => {
    const spec = await specFor("terms");
    const [stmt] = patchStatements(
      {
        op: "insert",
        table: "terms",
        id: "term_new",
        set: { card_id: "card_dbs", kind: "quota", text: "t" },
      },
      spec,
    );
    expect(stmt.sql).toBe(
      'INSERT INTO "terms" ("card_id", "id", "kind", "text") ' +
        "VALUES (?, ?, ?, ?)",
    );
    expect(stmt.params).toEqual(["card_dbs", "term_new", "quota", "t"]);
  });

  it("quotes identifiers in generated UPDATE and DELETE", async () => {
    const spec = await specFor("terms");
    const [upd] = patchStatements(
      {
        op: "update",
        table: "terms",
        id: "term_dbs_quota",
        set: { quota_n: 1 },
      },
      spec,
    );
    expect(upd.sql).toBe(
      'UPDATE "terms" SET "quota_n" = ? WHERE "id" = ?',
    );
    expect(upd.params).toEqual([1, "term_dbs_quota"]);

    const [del] = patchStatements(
      { op: "delete", table: "terms", id: "term_dbs_quota" },
      spec,
    );
    expect(del.sql).toBe('DELETE FROM "terms" WHERE "id" = ?');
    expect(del.params).toEqual(["term_dbs_quota"]);
  });

  it("quotes every pk column in the WHERE of a composite-key patch", async () => {
    const spec = await specFor("rate_tags");
    const [del] = patchStatements(
      {
        op: "delete",
        table: "rate_tags",
        id: "rate_hsbc_dining+dining",
        key: { rate_id: "rate_hsbc_dining", tag_id: "dining" },
      },
      spec,
    );
    expect(del.sql).toBe(
      'DELETE FROM "rate_tags" WHERE "rate_id" = ? AND "tag_id" = ?',
    );
    expect(del.params).toEqual(["rate_hsbc_dining", "dining"]);
  });

  it("turns a bogus set key into an inert quoted identifier", async () => {
    const spec = await specFor("terms");
    const [stmt] = patchStatements(
      {
        op: "update",
        table: "terms",
        id: "term_dbs_quota",
        set: { "quota_n = 0, kind": 1 },
      },
      spec,
    );
    // The whole bogus key is one quoted identifier — no `=` escapes it.
    expect(stmt.sql).toBe(
      'UPDATE "terms" SET "quota_n = 0, kind" = ? WHERE "id" = ?',
    );
    // Fails closed against the real database instead of applying.
    await expect(
      env.DB.prepare(stmt.sql)
        .bind(...stmt.params)
        .run(),
    ).rejects.toThrow();
  });
});

describe("decideProposal", () => {
  it("approve applies the patch and records the decider", async () => {
    const res = await decideProposal(env.DB, "prop_seed_001", {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);

    // The applied write is observable through the public get_term tool.
    const term = await getTerm(env.DB, "term_dbs_quota");
    expect(term.ok).toBe(true);
    if (!term.ok) return;
    expect(term.term.quota_n).toBe(15000);
    expect(term.term.last_verified_at).toBe("2026-11-01");

    const prop = await getProposal(env.DB, "prop_seed_001");
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;
    expect(prop.proposal).toMatchObject({
      status: "applied",
      decided_by: "owner@cardex.dev",
      decided_at: expect.any(String),
    });
  });

  it("approve applies a card_fees insert, visible through get_card", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "add HSBC Red annual fee",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert" as const,
          table: "card_fees",
          id: "fee_prop_annual",
          set: {
            card_id: "card_hsbc_red",
            kind: "annual",
            fee_hkd: 2000,
            waiver_policy: "on_request",
            text: "Fee added via proposal.",
          },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);

    const card = await getCard(env.DB, "card_hsbc_red");
    expect(card.ok).toBe(true);
    if (!card.ok) return;
    const fee = card.fees.find((f) => f.id === "fee_prop_annual");
    expect(fee?.fee_hkd).toBe(2000);
    expect(fee?.waiver_policy).toBe("on_request");
  });

  it("reject requires a decision note", async () => {
    const res = await decideProposal(env.DB, "prop_seed_001", {
      decision: "reject",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("note_required");

    const ok = await decideProposal(env.DB, "prop_seed_001", {
      decision: "reject",
      decided_by: "owner@cardex.dev",
      note: "affiliate source, cannot verify",
    });
    expect(ok.ok).toBe(true);
    const prop = await getProposal(env.DB, "prop_seed_001");
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;
    expect(prop.proposal).toMatchObject({
      status: "rejected",
      decision_note: "affiliate source, cannot verify",
    });
  });

  it("refuses to decide a proposal that is not pending", async () => {
    await decideProposal(env.DB, "prop_seed_001", {
      decision: "reject",
      decided_by: "owner@cardex.dev",
      note: "no",
    });
    const again = await decideProposal(env.DB, "prop_seed_001", {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toBe("already_decided");
  });

  it("fails cleanly when an insert target already exists", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "insert a tag another proposal beats us to",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert" as const,
          table: "tags",
          id: "zz_race",
          set: { label: "Race", kind: "category" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    await env.DB.prepare(
      `INSERT INTO tags (id, label, kind) VALUES ('zz_race', 'Race', 'category')`,
    ).run();

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe("invalid_patch");
    // Contract: the failure names the colliding row, not a raw SQLITE dump.
    expect(res.detail).toContain("zz_race");

    const prop = await getProposal(env.DB, proposed.proposal_id);
    expect(prop.ok).toBe(true);
    if (prop.ok) expect(prop.proposal).toMatchObject({ status: "pending" });
  });

  it("fails cleanly on a duplicate insert inside one proposal", async () => {
    await seedPendingProposal(env.DB, "prop_dup_insert", [
      {
        op: "insert",
        table: "tags",
        id: "japan",
        set: { label: "Japan spend", kind: "category" },
      },
      {
        op: "insert",
        table: "tags",
        id: "japan",
        set: { label: "Japan spend", kind: "category" },
      },
    ]);

    const res = await decideProposal(env.DB, "prop_dup_insert", {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe("invalid_patch");
    expect(res.detail).toContain("japan");
  });

  it("applies delete-then-insert of the same row in one proposal", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "re-link citi overseas fx fee term",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "delete" as const,
          table: "rate_terms",
          id: "rate_citi_overseas+term_citi_fx_fee",
          key: { rate_id: "rate_citi_overseas", term_id: "term_citi_fx_fee" },
        },
        {
          op: "insert" as const,
          table: "rate_terms",
          id: "rate_citi_overseas+term_citi_fx_fee",
          set: { rate_id: "rate_citi_overseas", term_id: "term_citi_fx_fee" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
  });

  it("releases the claim and reports apply_failed when the batch fails", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "a valid term edit whose apply batch fails",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 15000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(
      batchFailingDb(env.DB),
      proposed.proposal_id,
      {
        decision: "approve",
        decided_by: "owner@cardex.dev",
      },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe("apply_failed");

    const term = await getTerm(env.DB, "term_dbs_quota");
    expect(term.ok).toBe(true);
    if (term.ok) expect(term.term.quota_n).toBe(10000);

    const prop = await getProposal(env.DB, proposed.proposal_id);
    expect(prop.ok).toBe(true);
    if (prop.ok)
      expect(prop.proposal).toMatchObject({
        status: "pending",
        decided_by: null,
      });
  });

  // Both SELECTs are issued before either decide write exists, so both
  // callers observe 'pending' and the race the lifecycle model warns
  // about is exercised deterministically (issue #130).
  it("decides a proposal exactly once when two approves overlap", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "raise the dbs quota",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 16000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const [first, second] = await Promise.all([
      decideProposal(env.DB, proposed.proposal_id, {
        decision: "approve",
        decided_by: "owner@cardex.dev",
      }),
      decideProposal(env.DB, proposed.proposal_id, {
        decision: "approve",
        decided_by: "second@cardex.dev",
      }),
    ]);

    expect([first, second].filter((r) => r.ok)).toHaveLength(1);
    const loser = [first, second].find((r) => !r.ok);
    expect(loser?.ok).toBe(false);
    if (loser && !loser.ok) expect(loser.error).toBe("already_decided");

    const prop = await getProposal(env.DB, proposed.proposal_id);
    expect(prop.ok).toBe(true);
    if (prop.ok) expect(prop.proposal).toMatchObject({ status: "applied" });
  });

  it("keeps the winning decision when approve and reject overlap", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "raise the dbs quota",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 16000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const [approve, reject] = await Promise.all([
      decideProposal(env.DB, proposed.proposal_id, {
        decision: "approve",
        decided_by: "owner@cardex.dev",
      }),
      decideProposal(env.DB, proposed.proposal_id, {
        decision: "reject",
        decided_by: "second@cardex.dev",
        note: "source is stale",
      }),
    ]);

    expect([approve, reject].filter((r) => r.ok)).toHaveLength(1);

    const prop = await getProposal(env.DB, proposed.proposal_id);
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;
    const term = await getTerm(env.DB, "term_dbs_quota");
    expect(term.ok).toBe(true);
    if (!term.ok) return;
    if (approve.ok) {
      expect(prop.proposal).toMatchObject({ status: "applied" });
      expect(term.term.quota_n).toBe(16000);
    } else {
      // A rejected proposal must not have landed its patches — the audit
      // trail and the facts cannot tell two different stories.
      expect(prop.proposal).toMatchObject({ status: "rejected" });
      expect(term.term.quota_n).not.toBe(16000);
    }
  });

  it("refuses to decide a proposal whose approve claim is held", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "raise the dbs quota",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 16000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    await env.DB.prepare(
      "UPDATE proposals SET status = 'approved' WHERE id = ?",
    )
      .bind(proposed.proposal_id)
      .run();

    for (const input of [
      { decision: "approve" as const, decided_by: "owner@cardex.dev" },
      {
        decision: "reject" as const,
        decided_by: "owner@cardex.dev",
        note: "no",
      },
    ]) {
      const res = await decideProposal(env.DB, proposed.proposal_id, input);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("already_decided");
    }
  });
});

// ADR 0015 + 0024: an approved patch that can change an embedded document
// — a term's "card_name kind text" or a card's summary doc — lands a
// search_index_dirty row (doc_kind, doc_id) in the same atomic batch as the
// facts write; the scheduled reconcile drains them. Marks form a set
// (primary-key dedupe), and a failed apply leaves none behind.
describe("decideProposal index dirty marks", () => {
  const dirtyIds = async (kind: "term" | "card" = "term") => {
    const { results } = await env.DB
      .prepare(
        "SELECT doc_id FROM search_index_dirty WHERE doc_kind = ? ORDER BY doc_id",
      )
      .bind(kind)
      .all<{ doc_id: string }>();
    return results.map((r) => r.doc_id);
  };

  const dirtyRow = async (id: string) => {
    const { results } = await env.DB
      .prepare(
        "SELECT doc_id, queued_at FROM search_index_dirty " +
          "WHERE doc_kind = 'term' AND doc_id = ?",
      )
      .bind(id)
      .all<{ doc_id: string; queued_at: string }>();
    return results[0];
  };

  it("queues the touched term ids into search_index_dirty in the same atomic batch", async () => {
    const res = await decideProposal(env.DB, "prop_seed_001", {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds()).toEqual(["term_dbs_quota"]);
  });

  it("queues every term of a card whose row was patched, plus the card doc itself", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "rename HSBC Red",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "cards",
          id: "card_hsbc_red",
          set: { name: "HSBC Red Card (renamed)" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("term")).toEqual([
      "term_hsbc_dining_cap",
      "term_hsbc_merchant_list",
      "term_hsbc_octopus",
      "term_hsbc_register",
    ]);
    // The card doc embeds the card's own name — it goes stale too.
    expect(await dirtyIds("card")).toEqual(["card_hsbc_red"]);
  });

  it("marks a term whose patch deletes it — the reconcile reads that as deleteByIds", async () => {
    // Every seeded term has a rate_terms or term_merchants row, so the
    // delete target is a fresh orphan — an FK refusal would fail the apply.
    await env.DB
      .prepare(
        "INSERT INTO terms (id, card_id, kind, text, source_url, last_verified_at) " +
          "VALUES ('term_orphan_delete', 'card_hsbc_red', 'cap', 'doomed term', " +
          "'https://example.invalid', '2026-11-01')",
      )
      .run();
    const proposed = await proposeChange(env.DB, {
      summary: "delete the orphaned term",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        { op: "delete" as const, table: "terms", id: "term_orphan_delete" },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds()).toEqual(["term_orphan_delete"]);
    const { results } = await env.DB
      .prepare(
        "SELECT COUNT(*) AS n FROM terms WHERE id = 'term_orphan_delete'",
      )
      .all<{ n: number }>();
    expect(results[0].n).toBe(0);
  });

  it("refuses a proposal that tries to patch search_index_dirty itself", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "ops state is not a facts table",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "search_index_dirty",
          id: "term_dbs_quota",
          set: { queued_at: "backdated" },
        },
      ],
    });
    expect(proposed.ok).toBe(false);
    if (proposed.ok) return;
    expect(proposed.error).toBe("invalid_patch");
    expect(proposed.detail).toContain(
      "'search_index_dirty' is outside the patchable facts whitelist",
    );
  });

  it("leaves search_index_dirty empty when no patch touches an embedded doc", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "add a retrieval gloss",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert" as const,
          table: "search_glosses",
          id: "登記",
          set: { surface: "登記", gloss: "register registration" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("term")).toEqual([]);
    expect(await dirtyIds("card")).toEqual([]);
  });

  it("marks the card doc when a rate row is patched — its text embeds the rate", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "bump the HSBC dining rate",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "rates",
          id: "rate_hsbc_dining",
          set: { value: 9 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("card")).toEqual(["card_hsbc_red"]);
    expect(await dirtyIds("term")).toEqual([]);
  });

  it("marks the card doc when a fee row is patched", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "update the HSBC annual fee",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "card_fees",
          id: "fee_hsbc_red_annual",
          set: { fee_hkd: 1500 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("card")).toEqual(["card_hsbc_red"]);
  });

  it("marks the card doc when a card alias is added", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "add a Red card nickname",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert" as const,
          table: "aliases",
          id: "紅卡",
          set: { text: "紅卡" },
        },
        {
          op: "insert" as const,
          table: "alias_cards",
          id: "紅卡+card_hsbc_red",
          set: { alias_text: "紅卡", card_id: "card_hsbc_red" },
        },
      ],
    });
    if (!proposed.ok) throw new Error(proposed.detail ?? proposed.error);
    expect(proposed.ok).toBe(true);

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("card")).toEqual(["card_hsbc_red"]);
  });

  it("marks the card doc when a rate-tag link is deleted — the label is embedded", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "drop the dining tag from the HSBC dining rate",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "delete" as const,
          table: "rate_tags",
          id: "rate_hsbc_dining+dining",
          key: { rate_id: "rate_hsbc_dining", tag_id: "dining" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("card")).toEqual(["card_hsbc_red"]);
  });

  it("marks every card with a rate on a relabelled tag — the label is embedded", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "relabel the dining tag",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "tags",
          id: "dining",
          set: { label: "Dining & restaurants" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds("card")).toEqual([
      "card_aeon",
      "card_dbs",
      "card_hsbc_red",
    ]);
  });

  it("dedupes repeated marks for the same term id in one proposal", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "two edits to the same term",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 16000 },
        },
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { text: "re-edited quota term text" },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    expect(await dirtyIds()).toEqual(["term_dbs_quota"]);
  });

  it("restamps a re-marked term with a fresh token so an in-flight drain cannot wipe it", async () => {
    const first = await decideProposal(env.DB, "prop_seed_001", {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(first.ok).toBe(true);
    const before = await dirtyRow("term_dbs_quota");
    expect(before?.queued_at).toMatch(/#/);

    const proposed = await proposeChange(env.DB, {
      summary: "second edit to the same term",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 20000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const second = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(second.ok).toBe(true);
    const after = await dirtyRow("term_dbs_quota");
    // Millisecond timestamps can collide across two approvals; the
    // token suffix keeps the re-mark distinct from the snapshot the
    // reconcile is draining.
    expect(after?.queued_at).toMatch(/#/);
    expect(after?.queued_at).not.toBe(before?.queued_at);
  });

  it("writes no dirty marks when the apply batch fails", async () => {
    const proposed = await proposeChange(env.DB, {
      summary: "a valid term edit whose apply batch fails",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 16000 },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const res = await decideProposal(
      batchFailingDb(env.DB),
      proposed.proposal_id,
      {
        decision: "approve",
        decided_by: "owner@cardex.dev",
      },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe("apply_failed");
    // A rolled-back facts write leaves no dirty marks to reconcile.
    expect(await dirtyIds()).toEqual([]);
  });

  it("sweeps the clause_family row when an applied patch deletes a term", async () => {
    // clause_family carries no FK on purpose (ADR 0026): the mapping is
    // derived state, swept by the rebuild that runs after each apply.
    const proposed = await proposeChange(env.DB, {
      summary: "add a temporary term",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "insert" as const,
          table: "terms",
          id: "term_prop_tmp",
          set: {
            card_id: "card_dbs",
            kind: "cap",
            text: "Illustrative temporary cap term.",
          },
        },
      ],
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const applied = await decideProposal(env.DB, proposed.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(applied.ok).toBe(true);
    const mapped = await env.DB
      .prepare(
        "SELECT family_id FROM clause_family WHERE term_id = 'term_prop_tmp'",
      )
      .all<{ family_id: string }>();
    expect(mapped.results).toHaveLength(1);

    const drop = await proposeChange(env.DB, {
      summary: "drop the temporary term",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        { op: "delete" as const, table: "terms", id: "term_prop_tmp" },
      ],
    });
    expect(drop.ok).toBe(true);
    if (!drop.ok) return;
    const res = await decideProposal(env.DB, drop.proposal_id, {
      decision: "approve",
      decided_by: "owner@cardex.dev",
    });
    expect(res.ok).toBe(true);
    const orphan = await env.DB
      .prepare(
        "SELECT family_id FROM clause_family WHERE term_id = 'term_prop_tmp'",
      )
      .all<{ family_id: string }>();
    expect(orphan.results).toHaveLength(0);
  });
});

describe("amendProposal", () => {
  const base = {
    summary: "DBS quota raised to 15,000",
    evidence_url: "https://example.invalid/evidence",
    patches: [
      {
        op: "update" as const,
        table: "terms",
        id: "term_dbs_quota",
        set: { quota_n: 15000 },
      },
    ],
  };

  const propose = async () => {
    const res = await proposeChange(env.DB, base);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("setup failed");
    return res.proposal_id;
  };

  it("replaces a pending proposal's content, keeping identity and created_at", async () => {
    const id = await propose();
    const before = await getProposal(env.DB, id);
    if (!before.ok) throw new Error("setup failed");

    const res = await amendProposal(env.DB, id, {
      summary: "DBS quota raised to 18,000",
      evidence_url: "https://example.invalid/new-evidence",
      excerpt: "18,000 per the updated page",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 18000 },
        },
      ],
    });
    expect(res.ok).toBe(true);

    const after = await getProposal(env.DB, id);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.proposal).toMatchObject({
      status: "pending",
      proposed_by: "maintainer",
      summary: "DBS quota raised to 18,000",
      evidence_url: "https://example.invalid/new-evidence",
      excerpt: "18,000 per the updated page",
      created_at: (before.proposal as Record<string, unknown>).created_at,
    });
    expect(after.proposal.patches[0]).toMatchObject({
      set: { quota_n: 18000 },
    });
  });

  it("rejects an amend whose patches fail validation and keeps the row", async () => {
    const id = await propose();
    const res = await amendProposal(env.DB, id, {
      ...base,
      patches: [
        { op: "update" as const, table: "nope", id: "x", set: { a: 1 } },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("invalid_patch");

    const view = await getProposal(env.DB, id);
    if (!view.ok) return;
    expect(view.proposal.patches[0]).toMatchObject({
      set: { quota_n: 15000 },
    });
  });

  it("rejects an amend that violates proposal bounds", async () => {
    const id = await propose();
    for (const input of [
      { ...base, summary: "s".repeat(501) },
      { ...base, evidence_url: "javascript:alert(1)" },
      { ...base, patches: [] },
    ]) {
      const res = await amendProposal(env.DB, id, input);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_proposal");
    }
  });

  it("returns not_found for an unknown id", async () => {
    const res = await amendProposal(env.DB, "prop_ghost", base);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("not_found");
  });

  it("fails already_decided once the proposal is decided", async () => {
    const id = await propose();
    await decideProposal(env.DB, id, {
      decision: "reject",
      decided_by: "owner@cardex.dev",
      note: "no",
    });
    const res = await amendProposal(env.DB, id, {
      ...base,
      summary: "too late",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("already_decided");
  });

  it("fails already_decided while an approve claim is held", async () => {
    const id = await propose();
    await env.DB.prepare(
      "UPDATE proposals SET status = 'approved' WHERE id = ?",
    )
      .bind(id)
      .run();
    const res = await amendProposal(env.DB, id, base);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("already_decided");
  });

  it("returns not_found for a proposal outside the maintainer identity", async () => {
    const res = await amendProposal(env.DB, "prop_seed_001", base, "maintainer");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("not_found");
  });
});

describe("withdrawProposal", () => {
  const propose = async () => {
    const res = await proposeChange(env.DB, {
      summary: "DBS quota raised to 15,000",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 15000 },
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("setup failed");
    return res.proposal_id;
  };

  it("marks a pending proposal rejected under the maintainer identity", async () => {
    const id = await propose();
    const res = await withdrawProposal(env.DB, id, {});
    expect(res.ok).toBe(true);

    const view = await getProposal(env.DB, id);
    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.proposal).toMatchObject({
      status: "rejected",
      decided_by: "maintainer",
      decision_note: "withdrawn",
      decided_at: expect.any(String),
    });
  });

  it("records the maintainer's note when given", async () => {
    const id = await propose();
    const res = await withdrawProposal(env.DB, id, {
      note: "wrong issuer — resubmitting",
    });
    expect(res.ok).toBe(true);
    const view = await getProposal(env.DB, id);
    if (!view.ok) return;
    expect(view.proposal).toMatchObject({
      decision_note: "wrong issuer — resubmitting",
    });
  });

  it("returns not_found for an unknown id", async () => {
    const res = await withdrawProposal(env.DB, "prop_ghost", {});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("not_found");
  });

  it("fails already_decided on a decided proposal", async () => {
    const id = await propose();
    await decideProposal(env.DB, id, {
      decision: "reject",
      decided_by: "owner@cardex.dev",
      note: "no",
    });
    const res = await withdrawProposal(env.DB, id, {});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("already_decided");
  });

  it("fails already_decided while an approve claim is held", async () => {
    const id = await propose();
    await env.DB.prepare(
      "UPDATE proposals SET status = 'approved' WHERE id = ?",
    )
      .bind(id)
      .run();
    const res = await withdrawProposal(env.DB, id, {});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("already_decided");
  });

  it("returns not_found for a proposal outside the maintainer identity", async () => {
    const res = await withdrawProposal(
      env.DB,
      "prop_seed_001",
      {},
      "maintainer",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("not_found");
  });

  it("rejects a note over the free-text bound", async () => {
    const id = await propose();
    const res = await withdrawProposal(env.DB, id, {
      note: "n".repeat(501),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("invalid_proposal");
  });

  it("frees the pending-queue slot so a new proposal can land", async () => {
    const id = await propose();
    const pending = await env.DB
      .prepare(`SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'`)
      .first<{ n: number }>();
    const fillers = 100 - (pending?.n ?? 0);
    await env.DB.prepare(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?1)
       INSERT INTO proposals (id, proposed_by, summary, evidence_url, patches, status, created_at)
       SELECT 'prop_fill_' || x, 'grokbot', 's', 'https://e/x', '[]', 'pending', ?2 FROM c`,
    )
      .bind(fillers, new Date().toISOString())
      .run();
    const res = await withdrawProposal(env.DB, id, {});
    expect(res.ok).toBe(true);
    const next = await proposeChange(env.DB, {
      summary: "queue has room again",
      evidence_url: "https://example.invalid/evidence",
      patches: [
        {
          op: "update" as const,
          table: "terms",
          id: "term_dbs_quota",
          set: { quota_n: 15000 },
        },
      ],
    });
    expect(next.ok).toBe(true);
  });
});
