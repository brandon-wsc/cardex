import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import type { Db } from "./db.js";
import { getGuide } from "./guides.js";

import {
  getCard,
  getTerm,
  listTags,
  lookupRates,
  reportIssue,
  resolveAlias,
  scoreCandidates,
  searchCards,
  searchTerms,
} from "./query.js";
import type { CardSearchDeps, TermSearchDeps } from "./query.js";
import type { TermIndexDeps } from "./term-index-sync.js";
import { trackTool, type ToolUsage } from "./usage.js";

const SEED_NOTE =
  "Cited issuer figures; unverified rows are flagged illustrative, not issuer terms. Does not name a best card. Confirm with the issuer.";

const BUSINESS_DATE_NOTE =
  "Returned date-only values (effective_from, effective_to, register_by, last_verified_at, seed_as_of) are Hong Kong business dates in YYYY-MM-DD form; audit timestamps are UTC instants.";

// A strict object whose unrecognized-key error also lists the valid keys —
// zod's default names only the rejected key and leaves the caller guessing
// at the right spelling ("tag" for tag_id, "cards" for card_ids).
export function strictInput<S extends z.ZodRawShape>(shape: S) {
  return z.strictObject(shape, {
    error: (iss) =>
      iss.code === "unrecognized_keys"
        ? `Unrecognized key${iss.keys.length === 1 ? "" : "s"}: ${iss.keys
            .map((k) => JSON.stringify(k))
            .join(", ")}. Valid keys: ${Object.keys(shape).sort().join(", ")}`
        : undefined,
  });
}

// A domain failure (ok:false) is an execution failure, so it also sets the
// MCP isError flag — the structured payload still carries the error detail.
// Partial successes (ok:true with unknown_tag_id(s) or unmatched keys) are
// not flagged: the tool answered, and the flags are part of the answer.
export function payload(value: object) {
  const failed = "ok" in value && value.ok === false;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    structuredContent: value as Record<string, unknown>,
    ...(failed ? { isError: true as const } : {}),
  };
}

const limit = z.number().int().optional();
const asOf = z
  .string()
  .optional()
  .describe(
    "YYYY-MM-DD Hong Kong business date; omitted means the current date in Asia/Hong_Kong",
  );

export const TERM_SEARCH_MODEL = "@cf/baai/bge-m3";

interface EmbeddingBinding {
  run(model: string, inputs: unknown): Promise<unknown>;
}

interface VectorQueryBinding {
  query(
    vector: number[],
    options?: {
      topK?: number;
      filter?: unknown;
      returnMetadata?: unknown;
    },
  ): Promise<{ matches: { id: string; score: number }[] }>;
}

type SearchBindings = { AI?: EmbeddingBinding; TERMS_INDEX?: VectorQueryBinding };

interface VectorIndexBinding extends VectorQueryBinding {
  getByIds: TermIndexDeps["getByIds"];
  upsert: TermIndexDeps["upsert"];
  deleteByIds: TermIndexDeps["deleteByIds"];
}

type TermIndexBindings = {
  AI?: EmbeddingBinding;
  TERMS_INDEX?: VectorIndexBinding;
};

// ADR 0014: wire the deployed bindings into the injected deps the query
// layer uses — a missing binding (or a test calling with no deps) makes the
// tool answer search_unavailable rather than guess at a fallback.
function bgeEmbed(ai: EmbeddingBinding) {
  return async (texts: string[]) => {
    const out = (await ai.run(TERM_SEARCH_MODEL, { text: texts })) as {
      data?: number[][];
    };
    if (!out?.data) {
      throw new Error("bge-m3 returned no embedding data");
    }
    return out.data;
  };
}

// ADR 0024: card docs share this index. $ne (not "term") keeps pre-0024
// vectors — which carry no doc_kind — eligible while excluding card docs;
// hydration re-verifies doc_kind regardless.
const TERM_ARM_FILTER = { doc_kind: { $ne: "card" } };

export function termSearchDeps(env: SearchBindings): TermSearchDeps | null {
  if (!env.AI || !env.TERMS_INDEX) return null;
  const ai = env.AI;
  const index = env.TERMS_INDEX;
  return {
    embed: bgeEmbed(ai),
    queryIndex: async (vector, topK) => {
      const res = await index.query(vector, {
        topK,
        filter: TERM_ARM_FILTER,
        returnMetadata: "none",
      });
      return res.matches.map((match) => ({ id: match.id, score: match.score }));
    },
  };
}

// ADR 0024: card discovery uses the same bindings — the embed is shared,
// and queryIndex pins the doc_kind filter per arm.
export function cardSearchDeps(env: SearchBindings): CardSearchDeps | null {
  if (!env.AI || !env.TERMS_INDEX) return null;
  const ai = env.AI;
  const index = env.TERMS_INDEX;
  return {
    embed: bgeEmbed(ai),
    queryIndex: async (vector, topK, docKind) => {
      const res = await index.query(vector, {
        topK,
        // The term arm reuses the same $ne filter as search_terms — a
        // strict "term" match would silently empty evidence until the
        // first post-0024 reconcile re-embeds every term vector.
        filter: docKind === "term" ? TERM_ARM_FILTER : { doc_kind: docKind },
        returnMetadata: "none",
      });
      return res.matches.map((match) => ({ id: match.id, score: match.score }));
    },
  };
}

// ADR 0015: the scheduled reconcile needs the same embed plus the index's
// mutation surface. Same fail-closed rule — absent bindings mean no run.
export function termIndexDeps(env: TermIndexBindings): TermIndexDeps | null {
  if (!env.AI || !env.TERMS_INDEX) return null;
  const ai = env.AI;
  const index = env.TERMS_INDEX;
  return {
    embed: bgeEmbed(ai),
    getByIds: (ids) => index.getByIds(ids),
    upsert: (vectors) => index.upsert(vectors),
    deleteByIds: (ids) => index.deleteByIds(ids),
  };
}

// The public read tools, shared between /mcp and /maintainer (ADR 0002 —
// the maintainer surface exposes fact reads plus its own write-lite tools).
// Every input schema is strict: an unrecognized key is an InvalidParams
// error, never a silently stripped filter.
export interface SearchDeps {
  terms?: TermSearchDeps | null;
  cards?: CardSearchDeps | null;
}

export function registerReadTools(
  server: McpServer,
  db: Db,
  deps: SearchDeps = {},
): void {
  const { terms: searchDeps = null, cards: cardDeps = null } = deps;
  server.registerTool(
    "lookup_rates",
    {
      description: `Rates for a tag, card, or issuer. Requires at least one of tag_id, card_ids, issuer — a filter-less call returns missing_filter instead of the catalog. issuer takes the canonical issuer name or a known alias (never substring), and the response echoes the applied filters. Compact page. ${BUSINESS_DATE_NOTE} ${SEED_NOTE}`,
      inputSchema: strictInput({
        tag_id: z.string().optional(),
        card_ids: z.array(z.string()).optional(),
        issuer: z.string().optional(),
        as_of: asOf,
        limit,
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await lookupRates(db, args)),
  );

  server.registerTool(
    "get_card",
    {
      description: `One card by id, plus its rate summaries, term ids, and fee records. ${BUSINESS_DATE_NOTE} ${SEED_NOTE}`,
      inputSchema: strictInput({ id: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await getCard(db, args.id)),
  );

  server.registerTool(
    "get_term",
    {
      description: `One term by id: a condition on a card or rate (cap, exclusion, or another kind), with its text, source URL, and effective dates. ${BUSINESS_DATE_NOTE} ${SEED_NOTE}`,
      inputSchema: strictInput({ id: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await getTerm(db, args.id)),
  );

  server.registerTool(
    "list_tags",
    {
      description: `Known spend tags (channel or category). ${SEED_NOTE}`,
      inputSchema: strictInput({ limit }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await listTags(db, args)),
  );

  server.registerTool(
    "resolve_alias",
    {
      description: `Map a free-text name to tag ids and card ids. No match returns an empty list. ${SEED_NOTE}`,
      inputSchema: strictInput({ query: z.string(), limit }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await resolveAlias(db, args)),
  );

  server.registerTool(
    "search_terms",
    {
      description: `Discovery of relevant terms by free-text query (e.g. 粵語 descriptions of a condition). Candidates come from vector search fused with a lexical arm — the query first gains English tokens from curated glosses and aliases — then revalidated against D1. Surviving terms are grouped into clause families — one representative per family is returned; sibling_term_ids lists every other active same-family term corpus-wide for a get_term fan-out. detail "terms" (default) returns the terms, "candidates" returns compact {term_id, card_id, kind, similarity, sibling_term_ids} pointers for a get_term follow-up. limit counts representatives and total counts the surviving families — total larger than the returned count means more families exist than the page shows; for enumeration-style questions (which cards carry a clause) a larger limit — up to total (limit itself clamps at 100) — covers more of them. similarity is the dense score — a raw retrieval signal, not a confidence measure; hits arriving via the lexical arm alone carry similarity: null. No calibrated cutoff exists, and low-scored hits may be plausible-sounding noise. min_similarity (0-1) is an optional caller-side floor on that score, not a relevance guarantee. A hit means "possibly relevant", never that the term applies to a spend; an empty answer means nothing survived revalidation. ${BUSINESS_DATE_NOTE} ${SEED_NOTE}`,
      inputSchema: strictInput({
        query: z.string(),
        card_id: z.string().optional(),
        as_of: asOf,
        detail: z.enum(["terms", "candidates"]).optional(),
        min_similarity: z.number().min(0).max(1).optional(),
        limit,
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await searchTerms(db, searchDeps, args)),
  );

  server.registerTool(
    "search_cards",
    {
      description: `Discovery of cards by free-text query (e.g. 粵語 descriptions of what the card is for, with no card name needed). Candidates come from dense vector search over per-card summary docs; every hit is then revalidated against D1 — issuer (alias-resolved like lookup_rates), tag_id, and the as_of window (the card must carry at least one in-window rate) apply at hydration, so the index can only narrow, never supply a fact. detail "cards" (default) returns each card in the get_card shape plus matched_evidence and fact_counts; "candidates" returns compact {card_id, similarity, matched_evidence} pointers for a get_card follow-up. matched_evidence.matched_term_ids lists the same query's term hits on that card — evidence of why it surfaced, never a vote in ranking. similarity is a raw retrieval signal, not a confidence measure; min_similarity (0-1) is an optional caller-side floor. A hit means "possibly relevant", never that the card is best; an empty answer means nothing survived revalidation, never that no such card exists. ${BUSINESS_DATE_NOTE} ${SEED_NOTE}`,
      inputSchema: strictInput({
        query: z.string(),
        issuer: z.string().optional(),
        tag_id: z.string().optional(),
        as_of: asOf,
        detail: z.enum(["cards", "candidates"]).optional(),
        min_similarity: z.number().min(0).max(1).optional(),
        limit,
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await searchCards(db, cardDeps, args)),
  );

  server.registerTool(
    "score_candidates",
    {
      description: `Calculate rebate for a spend under explicit assumptions. Lists exclusions it could not check. Tag ids that do not resolve are echoed as unknown_tag_ids. A merchant that maps to no tag fails unmapped_merchant with the valid tag list — it is never guessed. Spend is amount_hkd, or amount + currency + assumptions.hkd_per_foreign_unit for non-HKD billing; merchant_outside_hk marks an HKD bill at a merchant outside Hong Kong (the cross-border fee class). Does not pick a winner. ${BUSINESS_DATE_NOTE} ${SEED_NOTE}`,
      inputSchema: strictInput({
        amount_hkd: z.number().optional(),
        amount: z.number().optional(),
        currency: z.string().optional(),
        tag_ids: z.array(z.string()).optional(),
        card_ids: z.array(z.string()).optional(),
        alias: z.string().optional(),
        merchant: z.string().optional(),
        merchant_outside_hk: z.boolean().optional(),
        as_of: asOf,
        assumptions: strictInput({
            month_to_date_rebate_hkd: z.number().nonnegative().optional(),
            month_to_date_spend_hkd: z.number().nonnegative().optional(),
            hkd_per_point: z.number().nonnegative().optional(),
            hkd_per_foreign_unit: z.number().positive().optional(),
            checked_exclusions: z.array(z.string()).optional(),
          })
          .optional(),
        limit,
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => payload(await scoreCandidates(db, args)),
  );
}

// ADR 0016: intercept registerTool so every call site keeps its inferred
// args while each tool call emits one usage datapoint — arg key names only,
// never values. Patched once per server, before any registration.
export function trackServerTools(
  server: McpServer,
  usage: ToolUsage | undefined,
): void {
  if (!usage?.sink) return;
  const register = server.registerTool.bind(server) as (
    name: string,
    config: unknown,
    cb: (args: unknown, ctx: unknown) => unknown,
  ) => unknown;
  server.registerTool = ((
    name: string,
    config: unknown,
    cb: (args: unknown, ctx: unknown) => unknown,
  ) =>
    register(name, config, (args, ctx) =>
      trackTool(usage, name, args, () => cb(args, ctx)),
    )) as unknown as McpServer["registerTool"];
}

export const SERVER_VERSION = "1.4.0";

const SERVER_INSTRUCTIONS =
  "TapClause returns curated Hong Kong credit-card facts only — it never names a best card or stores user wallets. Confirm which cards the user holds before treating alias or search hits as held. Pass currency and merchant_outside_hk to score_candidates whenever known, never quote a rate with failed_terms as available, and always surface unresolved unknown_exclusions and illustrative flags. Call get_guide for Hong Kong credit-card mechanics (CBF/DCC, e-wallets, cap windows, reward currencies, issuer conventions, annual fee waivers).";

export function buildServer(
  db: Db,
  deps: SearchDeps = {},
  usage?: ToolUsage,
): McpServer {
  const server = new McpServer(
    { name: "tapclause", version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  trackServerTools(server, usage);
  registerReadTools(server, db, deps);

  server.registerTool(
    "get_guide",
    {
      description:
        "Read curated Hong Kong credit-card domain guides (settlement scopes, CBF/DCC, reward currencies, wallets, and issuer mechanics). Omit slug to list available guides; pass slug for the full Markdown guide. Guides explain mechanics, not card-specific D1 figures.",
      inputSchema: strictInput({
        slug: z
          .string()
          .optional()
          .describe("Guide slug; omit to list available guides"),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ slug }) => payload(getGuide(slug)),
  );

  server.registerTool(
    "report_issue",
    {
      description: `Report a wrong or stale fact for the maintenance queue. Exactly one of card_id, rate_id, term_id plus field and claimed_value. Evidence URL helps triage. Do not include personal data. ${SEED_NOTE}`,
      inputSchema: strictInput({
        card_id: z.string().optional(),
        rate_id: z.string().optional(),
        term_id: z.string().optional(),
        field: z.string(),
        claimed_value: z.string(),
        evidence_url: z.string().optional(),
        note: z.string().optional(),
      }),
    },
    async (args) => payload(await reportIssue(db, args)),
  );

  return server;
}
