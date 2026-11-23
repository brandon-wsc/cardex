import { ISSUER_ALIASES, NETWORK_ALIASES } from "./aliases";
import { clauseFamilies, GATE_FIELDS } from "./clause-family";
import type { FamilyTerm } from "./clause-family";
import { Dec } from "./decimal";
import { ftsRankOrEmpty, fuseRankings } from "./term-fts";
import { termDocument } from "./term-index-sync";

// ADR 0005: illustrative is per-record — a rate or term is verified when
// source_url is a real URL (not the example.invalid placeholder host the
// synthetic seed fabricates) and last_verified_at is set. The envelope
// provenance summarizes the fact records each payload returned.
const PLACEHOLDER_HOST = "example.invalid";

export interface Provenance {
  kind: "synthetic-seed" | "mixed-seed" | "cited-seed";
  illustrative: boolean;
  note: string;
}

const PROVENANCE: Provenance = {
  kind: "synthetic-seed",
  illustrative: true,
  note: "Invented numbers for tool shape. Not current issuer terms. Confirm with the issuer.",
};

function isIllustrative(
  sourceUrl: string | null,
  verifiedAt: string | null,
): boolean {
  if (!sourceUrl || !verifiedAt) return true;
  try {
    const host = new URL(sourceUrl).hostname;
    return host === PLACEHOLDER_HOST || host.endsWith(`.${PLACEHOLDER_HOST}`);
  } catch {
    return true;
  }
}

function provenanceFor(records: { illustrative: boolean }[]): Provenance {
  if (records.length === 0 || records.every((r) => r.illustrative)) {
    return PROVENANCE;
  }
  if (records.every((r) => !r.illustrative)) {
    return {
      kind: "cited-seed",
      illustrative: false,
      note: "All returned records carry a real source_url and last_verified_at.",
    };
  }
  return {
    kind: "mixed-seed",
    illustrative: true,
    note: "Some returned records are unverified — see each record's illustrative flag.",
  };
}

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 100;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Public intake writes (report_issue here, propose_change in maintain.ts)
// carry free text into tables the admin portal renders. Evidence URLs must
// be http(s): a javascript: href would execute in the admin origin, so it
// is rejected at write time rather than stored.
export function isHttpUrl(s: string): boolean {
  try {
    const p = new URL(s).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
}

const INTAKE_MAX = { url: 2048, field: 100, claimed_value: 500, note: 2000 };
const REPORT_DAILY_CAP = 500;

const evidenceUrlOk = (url: string | undefined): boolean =>
  url === undefined ||
  (url.length <= INTAKE_MAX.url && isHttpUrl(url));

function reportBoundsError(input: {
  field: string;
  claimed_value: string;
  note?: string;
  evidence_url?: string;
}): string | null {
  if (input.field.length > INTAKE_MAX.field) return "field too long";
  if (input.claimed_value.length > INTAKE_MAX.claimed_value)
    return "claimed_value too long";
  if (input.note !== undefined && input.note.length > INTAKE_MAX.note)
    return "note too long";
  if (!evidenceUrlOk(input.evidence_url))
    return "evidence_url must be an http(s) URL of at most 2048 chars";
  return null;
}

export interface Assumptions {
  month_to_date_rebate_hkd?: number;
  month_to_date_spend_hkd?: number;
  hkd_per_point?: number;
  hkd_per_foreign_unit?: number;
  checked_exclusions?: string[];
}

type FailureCode =
  | "not_found"
  | "invalid_limit"
  | "invalid_amount"
  | "invalid_currency"
  | "invalid_date"
  | "invalid_report"
  | "missing_filter"
  | "missing_spend"
  | "unmapped_merchant"
  | "missing_fx_rate"
  | "invalid_query"
  | "search_unavailable";

export interface Failure {
  ok: false;
  provenance: Provenance;
  seed_as_of: string | null;
  error: FailureCode;
  detail?: string;
}

interface LimitApplied {
  limit: number;
  limit_requested: number | null;
  clamped: boolean;
}

interface CardRow {
  id: string;
  name: string;
  issuer: string;
  network: string;
}

interface RateRow {
  id: string;
  card_id: string;
  kind: "rebate_percent" | "points";
  value: number;
  unit: string;
  source_url: string | null;
  last_verified_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
  exclusive_group: string | null;
  priority: number | null;
}

type TermKind =
  | "cap"
  | "exclusion"
  | "fx_fee"
  | "min_spend"
  | "registration_required"
  | "channel"
  | "mcc"
  | "quota"
  | "merchant_list"
  | "geo"
  | "targeted"
  | "eligibility"
  | "settlement";

type SettlementClass = "non_hkd" | "hkd_outside_hk" | "local_hkd";

export interface TermRow {
  id: string;
  card_id: string;
  kind: TermKind;
  text: string;
  source_url: string | null;
  last_verified_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
  cap_hkd: number | null;
  threshold_hkd: number | null;
  quota_n: number | null;
  register_by: string | null;
  post_within_days: number | null;
  anchor: string | null;
  anchor_days: number | null;
  period: string | null;
  exclusion_key: string | null;
  ccy_scope: SettlementClass | null;
}

// ADR 0012: a fee is a record on the card, not a rate condition — it lives
// in card_fees beside terms. waiver_policy is a closed vocabulary; the
// waiver claim keeps its own citation (community posts are acceptable) so
// source_url stays the fee's issuer citation.
export type WaiverPolicy =
  | "not_applicable"
  | "first_year"
  | "spend_threshold"
  | "conditional"
  | "on_request"
  | "none_known"
  | "unknown";

interface FeeRow {
  id: string;
  card_id: string;
  kind: "annual";
  fee_hkd: number | null;
  waiver_policy: WaiverPolicy;
  waiver_source_url: string | null;
  text: string;
  source_url: string | null;
  last_verified_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
}

interface TagRow {
  id: string;
  label: string;
  kind: "channel" | "category";
}

interface AliasRow {
  text: string;
  tag_ids: string[];
  card_ids: string[];
}

interface AliasMatch extends AliasRow {
  issuers: string[];
  networks: string[];
}

function fail(
  error: FailureCode,
  detail?: string,
  seed: string | null = null,
): Failure {
  return detail === undefined
    ? { ok: false, provenance: PROVENANCE, seed_as_of: seed, error }
    : { ok: false, provenance: PROVENANCE, seed_as_of: seed, error, detail };
}

async function seedDate(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM meta WHERE key = 'seed_as_of'")
    .first<{ value: string }>();
  return row?.value ?? null;
}

export function applyLimit(
  requested: number | undefined,
  seed: string | null = null,
): LimitApplied | Failure {
  if (requested === undefined) {
    return { limit: DEFAULT_LIMIT, limit_requested: null, clamped: false };
  }
  if (!Number.isInteger(requested) || requested < 1) {
    return fail("invalid_limit", "limit must be a positive integer", seed);
  }
  if (requested > MAX_LIMIT) {
    return { limit: MAX_LIMIT, limit_requested: requested, clamped: true };
  }
  return { limit: requested, limit_requested: requested, clamped: false };
}

function checkAsOf(
  asOf: string | undefined,
  seed: string | null = null,
): string | Failure {
  if (asOf === undefined) return new Date().toISOString().slice(0, 10);
  if (!ISO_DATE.test(asOf)) {
    return fail("invalid_date", "as_of must be a YYYY-MM-DD date", seed);
  }
  return asOf;
}

// A record is active when its window contains the date; NULL means open-ended.
function windowContains(column: string): string {
  return `(${column}_from IS NULL OR ${column}_from <= ?) AND (${column}_to IS NULL OR ${column}_to >= ?)`;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function aliasHits(query: string, alias: string): boolean {
  const q = normalizeText(query);
  const a = normalizeText(alias);
  if (q === a) return q !== "";
  if ([...q].length < 2 || [...a].length < 2) return false;
  return q.includes(a) || a.includes(q);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

async function groupRefsByOwner(
  db: D1Database,
  table: "rate_tags" | "rate_terms" | "alias_tags" | "alias_cards" | "term_merchants",
  ownerColumn: string,
  refColumn: string,
  ownerIds: string[],
): Promise<Map<string, string[]>> {
  const grouped = new Map<string, string[]>();
  if (ownerIds.length === 0) return grouped;
  const { results } = await db
    .prepare(
      `SELECT ${ownerColumn} AS owner_id, ${refColumn} AS ref_id FROM ${table} ` +
        `WHERE ${ownerColumn} IN (${placeholders(ownerIds.length)}) ORDER BY ${refColumn}`,
    )
    .bind(...ownerIds)
    .all<{ owner_id: string; ref_id: string }>();
  for (const row of results) {
    const list = grouped.get(row.owner_id) ?? [];
    list.push(row.ref_id);
    grouped.set(row.owner_id, list);
  }
  return grouped;
}

function rateRow(
  rate: RateRow & { card_name: string; issuer: string },
  tagIds: string[],
  termIds: string[],
) {
  return {
    rate_id: rate.id,
    card_id: rate.card_id,
    card_name: rate.card_name,
    issuer: rate.issuer,
    kind: rate.kind,
    value: rate.value,
    unit: rate.unit,
    tag_ids: tagIds,
    term_ids: termIds,
    effective_from: rate.effective_from,
    effective_to: rate.effective_to,
    exclusive_group: rate.exclusive_group,
    priority: rate.priority,
    source_url: rate.source_url,
    last_verified_at: rate.last_verified_at,
    illustrative: isIllustrative(rate.source_url, rate.last_verified_at),
  };
}

async function rateRowsWithRefs(
  db: D1Database,
  rows: (RateRow & { card_name: string; issuer: string })[],
) {
  const ids = rows.map((row) => row.id);
  const [tagIds, termIds] = await Promise.all([
    groupRefsByOwner(db, "rate_tags", "rate_id", "tag_id", ids),
    groupRefsByOwner(db, "rate_terms", "rate_id", "term_id", ids),
  ]);
  return rows.map((row) => rateRow(row, tagIds.get(row.id) ?? [], termIds.get(row.id) ?? []));
}

const RATE_COLS =
  "r.id, r.card_id, r.kind, r.value, r.unit, r.source_url, r.last_verified_at, " +
  "r.effective_from, r.effective_to, r.exclusive_group, r.priority, " +
  "c.name AS card_name, c.issuer";

// Issuer matching is never SQL substring: the caller's words resolve
// through the issuer alias map with the same aliasHits rule as
// resolve_alias (normalized exact, or either-contains when both sides
// are at least 2 chars) plus the normalized input itself, so a canonical
// name works even when it is not a known alias. issuer:"a" hits nothing
// instead of matching every issuer whose name contains the letter.
function resolveIssuers(query: string): { params: string[]; canonical: string[] } {
  const params = new Set<string>([query]);
  const canonical = new Set<string>();
  for (const [text, issuer] of Object.entries(ISSUER_ALIASES)) {
    if (!aliasHits(query, text)) continue;
    params.add(normalizeText(issuer));
    canonical.add(issuer);
  }
  return {
    params: [...params].sort(),
    canonical: [...canonical].sort(),
  };
}

// eslint-disable-next-line complexity -- WHERE/filter composition stays linear: each active filter appends one clause
export async function lookupRates(
  db: D1Database,
  input: {
    tag_id?: string;
    card_ids?: string[];
    issuer?: string;
    as_of?: string;
    limit?: number;
  },
) {
  const seed = await seedDate(db);
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;
  const asOf = checkAsOf(input.as_of, seed);
  if (typeof asOf !== "string") return asOf;

  // A filter-less call must not default to a catalog dump — the caller
  // either mistyped a key (which strict input now rejects upstream) or
  // meant to narrow and sent nothing.
  const issuerQuery = input.issuer === undefined ? null : normalizeText(input.issuer);
  const cardIds = input.card_ids?.length ? input.card_ids : null;
  if (!input.tag_id && !cardIds && !issuerQuery) {
    return fail(
      "missing_filter",
      "pass at least one of tag_id, card_ids, or issuer",
      seed,
    );
  }
  const issuer = issuerQuery ? resolveIssuers(issuerQuery) : null;

  const filters = {
    tag_id: input.tag_id || null,
    card_ids: cardIds,
    issuer: issuer ? input.issuer! : null,
    issuer_canonical: issuer ? issuer.canonical : null,
    as_of: asOf,
  };

  if (input.tag_id) {
    const tag = await db.prepare("SELECT id FROM tags WHERE id = ?").bind(input.tag_id).first();
    if (!tag) {
      return {
        ok: true as const,
        provenance: provenanceFor([]),
        seed_as_of: seed,
        ...page,
        filters,
        total: 0,
        unknown_tag_id: input.tag_id,
        records: [],
      };
    }
  }

  const where: string[] = [windowContains("r.effective")];
  const params: unknown[] = [asOf, asOf];
  if (input.tag_id) {
    where.push(
      "EXISTS (SELECT 1 FROM rate_tags rt WHERE rt.rate_id = r.id AND rt.tag_id = ?)",
    );
    params.push(input.tag_id);
  }
  if (cardIds) {
    where.push(`r.card_id IN (${placeholders(cardIds.length)})`);
    params.push(...cardIds);
  }
  if (issuer) {
    where.push(`lower(c.issuer) IN (${placeholders(issuer.params.length)})`);
    params.push(...issuer.params);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;

  const totalRow = await db
    .prepare(`SELECT count(*) AS n FROM rates r JOIN cards c ON c.id = r.card_id ${whereSql}`)
    .bind(...params)
    .first<{ n: number }>();

  const { results } = await db
    .prepare(
      `SELECT ${RATE_COLS} FROM rates r JOIN cards c ON c.id = r.card_id ${whereSql} ` +
        `ORDER BY r.card_id, r.id LIMIT ?`,
    )
    .bind(...params, page.limit)
    .all<RateRow & { card_name: string; issuer: string }>();

  const records = await rateRowsWithRefs(db, results);
  return {
    ok: true as const,
    provenance: provenanceFor(records),
    seed_as_of: seed,
    ...page,
    filters,
    total: totalRow?.n ?? 0,
    records,
  };
}

export async function getCard(db: D1Database, id: string) {
  const seed = await seedDate(db);
  const card = await db
    .prepare("SELECT id, name, issuer, network FROM cards WHERE id = ?")
    .bind(id)
    .first<CardRow>();
  if (!card) return fail("not_found", id, seed);

  const { results } = await db
    .prepare(
      `SELECT r.id, r.card_id, r.kind, r.value, r.unit, r.source_url, ` +
        `r.last_verified_at, r.effective_from, r.effective_to, ` +
        `r.exclusive_group, r.priority, ? AS card_name, ? AS issuer ` +
        `FROM rates r WHERE r.card_id = ? ORDER BY r.id`,
    )
    .bind(card.name, card.issuer, id)
    .all<RateRow & { card_name: string; issuer: string }>();

  const { results: feeRows } = await db
    .prepare("SELECT * FROM card_fees WHERE card_id = ? ORDER BY id")
    .bind(id)
    .all<FeeRow>();
  // Like the rate rows, fees come back regardless of their effective
  // window — get_card is an audit fetch, and no row at all is the explicit
  // "not researched" answer (ADR 0012).
  const fees = feeRows.map((fee) => ({
    ...fee,
    illustrative: isIllustrative(fee.source_url, fee.last_verified_at),
  }));

  const rates = await rateRowsWithRefs(db, results);
  return {
    ok: true as const,
    provenance: provenanceFor([...rates, ...fees]),
    seed_as_of: seed,
    card,
    rates,
    fees,
    term_ids: [...new Set(rates.flatMap((rate) => rate.term_ids))],
  };
}

export async function getTerm(db: D1Database, id: string) {
  const seed = await seedDate(db);
  const term = await db.prepare("SELECT * FROM terms WHERE id = ?").bind(id).first<TermRow>();
  if (!term) return fail("not_found", id, seed);
  const illustrative = isIllustrative(term.source_url, term.last_verified_at);
  return {
    ok: true as const,
    provenance: provenanceFor([{ illustrative }]),
    seed_as_of: seed,
    term: { ...term, illustrative },
  };
}

// ADR 0014 (experimental): semantic Term discovery. The vector index only
// ever nominates candidate term ids — hydration applies the card_id filter
// and the as_of window against D1, so the index can shrink the result set
// (stale/expired pointers drop out as dropped_ids) but can never widen it
// or supply a fact. Every hit carries its raw retrieval `similarity` —
// a rank signal for the caller, never a fact, confidence, or an
// applicability claim; no calibrated cutoff exists, so the optional
// min_similarity floor is a caller knob, not a Cardex policy.
export interface TermSearchDeps {
  embed(texts: string[]): Promise<number[][]>;
  queryIndex(
    vector: number[],
    topK: number,
  ): Promise<{ id: string; score: number }[]>;
  // ADR 0021: optional cross-encoder — scores the query against each
  // document and returns one score per doc, aligned to input order.
  rerank?(query: string, docs: string[]): Promise<number[]>;
}

// topK 100 is Vectorize's max without values/metadata; over-fetching versus
// limit buys room for the ids hydration will drop.
const SEARCH_TOPK_CAP = 100;

async function rankedCandidates(
  deps: TermSearchDeps,
  query: string,
  topK: number,
): Promise<{ order: string[]; scoreById: Map<string, number> }> {
  const [vector] = await deps.embed([query]);
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error("empty embedding");
  }
  const seen = new Set<string>();
  const order: string[] = [];
  const scoreById = new Map<string, number>();
  for (const hit of await deps.queryIndex(vector, topK)) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    order.push(hit.id);
    scoreById.set(hit.id, hit.score);
  }
  return { order, scoreById };
}

type HydratedTerm = TermRow & { card_name: string };

async function hydrateTerms(
  db: D1Database,
  order: string[],
  cardId: string | undefined,
  asOf: string,
): Promise<{ surviving: HydratedTerm[]; droppedIds: string[] }> {
  const params: unknown[] = [...order];
  const where = [
    order.length ? `t.id IN (${placeholders(order.length)})` : "0",
    windowContains("t.effective"),
  ];
  params.push(asOf, asOf);
  if (cardId !== undefined) {
    where.push("t.card_id = ?");
    params.push(cardId);
  }
  const { results } = await db
    .prepare(
      `SELECT t.*, c.name AS card_name FROM terms t ` +
        `JOIN cards c ON c.id = t.card_id WHERE ${where.join(" AND ")}`,
    )
    .bind(...params)
    .all<HydratedTerm>();
  const byId = new Map(results.map((row) => [row.id, row]));
  const surviving = order.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  return {
    surviving,
    droppedIds: order.filter((id) => !byId.has(id)),
  };
}

// ADR 0021: the cross-encoder reorders already-validated rows, never the
// set itself. Same posture as the lexical arm (ADR 0018) — a failed or
// missing arm degrades to the fused order with a logged error.
async function rerankOrOriginal(
  deps: TermSearchDeps,
  query: string,
  rows: HydratedTerm[],
): Promise<HydratedTerm[]> {
  if (rows.length < 2) return rows;
  if (!deps.rerank) {
    console.error("search_terms: rerank arm not configured — fused order");
    return rows;
  }
  try {
    // Same projection the dense index embeds (ADR 0015 doc shape).
    const scores = await deps.rerank(query, rows.map(termDocument));
    return rows
      .map((row, i) => ({ row, i, score: scores[i] }))
      // eslint-disable-next-line cardex/money-math -- reranker scores and pool positions, not money
      .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.i - b.i)
      .map((scored) => scored.row);
  } catch (e) {
    console.error("search_terms: rerank arm failed", e);
    // audit-allow(ERR-01): rerank is optional augmentation — the fused
    // order is still a valid pre-0021 result (ADR 0021 §4).
    return rows;
  }
}

async function groupByClauseFamily(
  db: D1Database,
  surviving: HydratedTerm[],
  asOf: string,
): Promise<{
  representatives: HydratedTerm[];
  siblingIds: Map<string, string[]>;
}> {
  const representatives: HydratedTerm[] = [];
  const siblingIds = new Map<string, string[]>();
  if (surviving.length === 0) return { representatives, siblingIds };
  const { results: familyRows } = await db
    .prepare(
      `SELECT t.id, t.card_id, t.text, ` +
        `t.${GATE_FIELDS.join(", t.")}, ` +
        `c.name AS card_name FROM terms t ` +
        `JOIN cards c ON c.id = t.card_id ` +
        `WHERE ${windowContains("t.effective")} ORDER BY t.id`,
    )
    .bind(asOf, asOf)
    .all<FamilyTerm>();
  const index = clauseFamilies(familyRows);
  const seen = new Set<string>();
  for (const row of surviving) {
    const root = index.rootOf(row.id);
    if (seen.has(root)) continue;
    seen.add(root);
    representatives.push(row);
  }
  for (const row of representatives) {
    siblingIds.set(
      row.id,
      index
        .membersOf(index.rootOf(row.id))
        .filter((id) => id !== row.id),
    );
  }
  return { representatives, siblingIds };
}

function emptyTermPage(
  seed: string | null,
  page: LimitApplied,
  query: string,
  detail: "terms" | "candidates",
  cardId: string,
  asOf: string,
) {
  return {
    ok: true as const,
    provenance: PROVENANCE,
    seed_as_of: seed,
    ...page,
    query,
    detail,
    filters: { card_id: cardId, as_of: asOf },
    total: 0,
    unknown_card_id: cardId,
    dropped_ids: [] as string[],
    ...(detail === "candidates"
      ? { candidates: [] as never[] }
      : { records: [] as never[] }),
  };
}

// eslint-disable-next-line complexity -- request pipeline: validate → retrieve → hydrate → shape, each step linear
export async function searchTerms(
  db: D1Database,
  deps: TermSearchDeps | null,
  input: {
    query?: string;
    as_of?: string;
    card_id?: string;
    limit?: number;
    detail?: "terms" | "candidates";
    min_similarity?: number;
  },
) {
  const seed = await seedDate(db);
  if (!deps) {
    return fail(
      "search_unavailable",
      "term search is not configured on this deployment",
      seed,
    );
  }
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;
  const asOf = checkAsOf(input.as_of, seed);
  if (typeof asOf !== "string") return asOf;
  const query = input.query?.trim() ?? "";
  if (!query) {
    return fail("invalid_query", "query must be non-empty text", seed);
  }
  const detail = input.detail ?? "terms";
  const minSimilarity = input.min_similarity;
  if (
    minSimilarity !== undefined &&
    (!Number.isFinite(minSimilarity) || minSimilarity < 0 || minSimilarity > 1)
  ) {
    return fail(
      "invalid_query",
      "min_similarity must be a number between 0 and 1",
      seed,
    );
  }

  if (input.card_id !== undefined) {
    const card = await db
      .prepare("SELECT id FROM cards WHERE id = ?")
      .bind(input.card_id)
      .first();
    if (!card) {
      return emptyTermPage(
        seed, page, query, detail, input.card_id, asOf,
      );
    }
  }

  let ranked: { order: string[]; scoreById: Map<string, number> };
  try {
    // eslint-disable-next-line cardex/money-math -- topK is a result count, not a money value
    const topK = Math.min(Math.max(page.limit * 4, 32), SEARCH_TOPK_CAP);
    const dense = await rankedCandidates(deps, query, topK);
    const ftsOrder = await ftsRankOrEmpty(db, query, topK);
    ranked = {
      // The fused union can exceed topK; hydration binds it into one
      // IN (...) clause under D1's 100-parameter limit.
      order: fuseRankings(dense.order, ftsOrder).slice(0, topK),
      scoreById: dense.scoreById,
    };
  } catch {
    return fail("search_unavailable", "embed or index query failed", seed);
  }
  // Caller-set floor: sub-threshold ids are removed before hydration, so
  // they never reach D1 and are not echoed in dropped_ids.
  const order =
    minSimilarity === undefined
      ? ranked.order
      : ranked.order.filter(
          // eslint-disable-next-line cardex/money-math -- cosine similarity, not money
          (id) => (ranked.scoreById.get(id) ?? 0) >= minSimilarity,
        );
  const { surviving, droppedIds } = await hydrateTerms(
    db,
    order,
    input.card_id,
    asOf,
  );

  const { representatives, siblingIds } = await groupByClauseFamily(
    db,
    await rerankOrOriginal(deps, query, surviving),
    asOf,
  );
  const pageRows = representatives.slice(0, page.limit);

  const envelope = {
    ok: true as const,
    seed_as_of: seed,
    ...page,
    query,
    detail,
    filters: { card_id: input.card_id ?? null, as_of: asOf },
    total: representatives.length,
    dropped_ids: droppedIds,
  };
  if (detail === "candidates") {
    return {
      ...envelope,
      provenance: provenanceFor(
        pageRows.map((row) => ({
          illustrative: isIllustrative(row.source_url, row.last_verified_at),
        })),
      ),
      candidates: pageRows.map((row) => ({
        term_id: row.id,
        card_id: row.card_id,
        kind: row.kind,
        similarity: ranked.scoreById.get(row.id) ?? null,
        sibling_term_ids: siblingIds.get(row.id) ?? [],
      })),
    };
  }
  const records = pageRows.map((row) => {
    const { card_name: _cardName, ...term } = row;
    return {
      ...term,
      similarity: ranked.scoreById.get(row.id) ?? null,
      sibling_term_ids: siblingIds.get(row.id) ?? [],
      illustrative: isIllustrative(row.source_url, row.last_verified_at),
    };
  });
  return {
    ...envelope,
    provenance: provenanceFor(records),
    records,
  };
}

export async function listTags(db: D1Database, input: { limit?: number } = {}) {
  const seed = await seedDate(db);
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;
  const totalRow = await db.prepare("SELECT count(*) AS n FROM tags").first<{ n: number }>();
  const { results } = await db
    .prepare("SELECT id, label, kind FROM tags ORDER BY id LIMIT ?")
    .bind(page.limit)
    .all<TagRow>();
  return {
    ok: true as const,
    provenance: PROVENANCE,
    seed_as_of: seed,
    ...page,
    total: totalRow?.n ?? 0,
    records: results,
  };
}

async function allAliases(db: D1Database): Promise<AliasRow[]> {
  const { results } = await db.prepare("SELECT text FROM aliases ORDER BY text").all<{
    text: string;
  }>();
  const texts = results.map((row) => row.text);
  const [tagIds, cardIds] = await Promise.all([
    groupRefsByOwner(db, "alias_tags", "alias_text", "tag_id", texts),
    groupRefsByOwner(db, "alias_cards", "alias_text", "card_id", texts),
  ]);
  return texts.map((text) => ({
    text,
    tag_ids: tagIds.get(text) ?? [],
    card_ids: cardIds.get(text) ?? [],
  }));
}

// Issuer and network aliases come from the code-side maps in ./aliases, not D1.
function staticAliasHits(query: string): AliasMatch[] {
  const rows = new Map<string, AliasMatch>();
  const merge = (map: Record<string, string>, field: "issuers" | "networks") => {
    for (const [text, value] of Object.entries(map)) {
      if (!aliasHits(query, text)) continue;
      const row = rows.get(text) ?? {
        text,
        tag_ids: [],
        card_ids: [],
        issuers: [],
        networks: [],
      };
      row[field].push(value);
      rows.set(text, row);
    }
  };
  merge(ISSUER_ALIASES, "issuers");
  merge(NETWORK_ALIASES, "networks");
  return [...rows.values()];
}

export async function matchingAliases(db: D1Database, query: string): Promise<AliasRow[]> {
  const aliases = await allAliases(db);
  return aliases.filter((alias) => aliasHits(query, alias.text));
}

export async function resolveAlias(
  db: D1Database,
  input: { query: string; limit?: number },
) {
  const seed = await seedDate(db);
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;
  const hits = new Map<string, AliasMatch>();
  for (const alias of await matchingAliases(db, input.query)) {
    hits.set(alias.text, { ...alias, issuers: [], networks: [] });
  }
  for (const row of staticAliasHits(input.query)) {
    const existing = hits.get(row.text);
    if (existing) {
      existing.issuers.push(...row.issuers);
      existing.networks.push(...row.networks);
    } else {
      hits.set(row.text, row);
    }
  }
  const merged = [...hits.values()];
  return {
    ok: true as const,
    provenance: PROVENANCE,
    seed_as_of: seed,
    query: input.query,
    ...page,
    total: merged.length,
    matches: merged.slice(0, page.limit).map((alias) => ({
      text: alias.text,
      tag_ids: alias.tag_ids,
      card_ids: alias.card_ids,
      issuers: alias.issuers,
      networks: alias.networks,
    })),
  };
}

// eslint-disable-next-line complexity -- scoring pipeline: resolve scope, load terms, evaluate each rate
export async function scoreCandidates(
  db: D1Database,
  input: {
    amount_hkd?: number;
    amount?: number;
    currency?: string;
    tag_ids?: string[];
    card_ids?: string[];
    alias?: string;
    merchant?: string;
    merchant_outside_hk?: boolean;
    assumptions?: Assumptions;
    as_of?: string;
    limit?: number;
  },
) {
  const seed = await seedDate(db);
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;

  // ADR 0006: the spend is either already HKD (amount_hkd) or foreign
  // (amount in currency units, converted by the caller-declared
  // hkd_per_foreign_unit). Cardex never picks an FX rate itself.
  const hasAmountHkd = input.amount_hkd !== undefined;
  const hasAmount = input.amount !== undefined;
  if (hasAmountHkd === hasAmount) {
    return fail(
      "invalid_amount",
      "supply exactly one of amount_hkd or amount",
      seed,
    );
  }
  const spend = (hasAmountHkd ? input.amount_hkd : input.amount)!;
  if (!Number.isFinite(spend) || spend <= 0) {
    return fail("invalid_amount", "amount must be a finite positive number", seed);
  }

  const currency = (input.currency ?? "HKD").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return fail("invalid_currency", "currency must be a three-letter code", seed);
  }
  const txnClasses: ReadonlySet<SettlementClass> =
    input.currency === undefined
      ? new Set<SettlementClass>(["non_hkd", "hkd_outside_hk", "local_hkd"])
      : currency !== "HKD"
        ? new Set<SettlementClass>(["non_hkd"])
        : input.merchant_outside_hk === true
          ? new Set<SettlementClass>(["hkd_outside_hk"])
          : input.merchant_outside_hk === false
            ? new Set<SettlementClass>(["local_hkd"])
            : new Set<SettlementClass>(["local_hkd", "hkd_outside_hk"]);
  const assumptions = input.assumptions ?? {};
  // ADR 0011: money moves through Dec (BigInt rational), never raw float.
  // A non-finite assumption is rejected up front rather than poisoning
  // a comparison downstream; the fx rate gets its own failure code.
  if (
    [
      assumptions.month_to_date_rebate_hkd,
      assumptions.month_to_date_spend_hkd,
      assumptions.hkd_per_point,
    ].some((v) => v !== undefined && !Number.isFinite(v))
  ) {
    return fail(
      "invalid_amount",
      "numeric assumptions must be finite",
      seed,
    );
  }
  const fxRate = assumptions.hkd_per_foreign_unit ?? null;
  if (fxRate !== null && !Number.isFinite(fxRate)) {
    return fail(
      "missing_fx_rate",
      "assumptions.hkd_per_foreign_unit must be finite",
      seed,
    );
  }
  let amountHkdDec = Dec.of(spend);
  if (currency !== "HKD" && hasAmount) {
    if (fxRate === null || fxRate <= 0) {
      return fail(
        "missing_fx_rate",
        "non-HKD amount needs a finite assumptions.hkd_per_foreign_unit",
        seed,
      );
    }
    amountHkdDec = Dec.of(spend).mul(fxRate).round(2);
  }

  const asOf = checkAsOf(input.as_of, seed);
  if (typeof asOf !== "string") return asOf;

  // Alias hits contribute spend tags and card scope together — resolving
  // "hsbc red" narrows the scored set just like an explicit card_ids list.
  const spendTags = new Set(input.tag_ids ?? []);
  const cardScope = new Set(input.card_ids ?? []);
  if (input.alias) {
    for (const alias of await matchingAliases(db, input.alias)) {
      for (const tagId of alias.tag_ids) spendTags.add(tagId);
      for (const cardId of alias.card_ids) cardScope.add(cardId);
    }
  }
  if (spendTags.size === 0) {
    // A merchant the alias map does not cover is a clarification, not a
    // guess: echo it and hand back the real tag vocabulary so the caller
    // can ask its user which class the spend belongs to.
    if (input.merchant !== undefined) {
      const { results: tagRows } = await db
        .prepare("SELECT id FROM tags ORDER BY id")
        .all<{ id: string }>();
      return {
        ...fail(
          "unmapped_merchant",
          `merchant ${JSON.stringify(input.merchant)} does not resolve to a spend tag — classify the spend with tag_ids or an alias`,
          seed,
        ),
        merchant: input.merchant,
        valid_tag_ids: tagRows.map((row) => row.id),
      };
    }
    return fail(
      "missing_spend",
      "supply tag_ids or an alias that resolves to a tag",
      seed,
    );
  }
  const tagList = [...spendTags];

  // Same contract as lookup_rates' unknown_tag_id: an unrecognized tag
  // never errors the call — the caller gets the rows its known tags earned
  // plus an explicit list of what did not resolve.
  const { results: knownTagRows } = await db
    .prepare(`SELECT id FROM tags WHERE id IN (${placeholders(tagList.length)})`)
    .bind(...tagList)
    .all<{ id: string }>();
  const knownTags = new Set(knownTagRows.map((row) => row.id));
  const unknownTagIds = tagList.filter((id) => !knownTags.has(id)).sort();

  const where: string[] = [
    `EXISTS (SELECT 1 FROM rate_tags rt WHERE rt.rate_id = r.id ` +
      `AND rt.tag_id IN (${placeholders(tagList.length)}))`,
    windowContains("r.effective"),
  ];
  const params: unknown[] = [...tagList, asOf, asOf];
  if (cardScope.size > 0) {
    where.push(`r.card_id IN (${placeholders(cardScope.size)})`);
    params.push(...cardScope);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;

  const totalRow = await db
    .prepare(`SELECT count(*) AS n FROM rates r ${whereSql}`)
    .bind(...params)
    .first<{ n: number }>();

  const { results } = await db
    .prepare(
      `SELECT ${RATE_COLS} ` +
        `FROM rates r JOIN cards c ON c.id = r.card_id ${whereSql} ` +
        `ORDER BY r.card_id, r.id LIMIT ?`,
    )
    .bind(...params, page.limit)
    .all<RateRow & { card_name: string; issuer: string }>();

  const rateIds = results.map((row) => row.id);
  const termIdsByRate = await groupRefsByOwner(db, "rate_terms", "rate_id", "term_id", rateIds);
  const allTermIds = [...new Set([...termIdsByRate.values()].flat())];
  const termsById = new Map<string, TermRow>();
  if (allTermIds.length) {
    const { results: termRows } = await db
      .prepare(`SELECT * FROM terms WHERE id IN (${placeholders(allTermIds.length)})`)
      .bind(...allTermIds)
      .all<TermRow>();
    for (const term of termRows) termsById.set(term.id, term);
  }

  // Merchant whitelists are fetched only for terms that need them.
  const merchantTermIds = allTermIds.filter(
    (id) => termsById.get(id)?.kind === "merchant_list",
  );
  const merchantsByTerm = await groupRefsByOwner(
    db,
    "term_merchants",
    "term_id",
    "merchant",
    merchantTermIds,
  );

  const checked = new Set(assumptions.checked_exclusions ?? []);
  // ADR 0009: an asserted key is "consumed" when it settles a term on any
  // scored rate. Keys nobody consumed are flagged on the envelope — a typo
  // or stale id must surface, never settle silently.
  const consumed = new Set<string>();
  const consume = (key: string): boolean => {
    if (!checked.has(key)) return false;
    consumed.add(key);
    return true;
  };

  const inWindow = (row: { effective_from: string | null; effective_to: string | null }) =>
    (!row.effective_from || row.effective_from <= asOf) &&
    (!row.effective_to || row.effective_to >= asOf);

  type ConditionStatus =
    | "passed"
    | "applied"
    | "failed"
    | "unchecked"
    | "caller_settled"
    | "outside_window";

  // eslint-disable-next-line complexity -- per-term-kind evaluation state machine
  const candidates = results.map((rate) => {
    const unknown: string[] = [];
    const failed: string[] = [];
    const conditions: {
      term_id: string;
      kind: string;
      key: string;
      status: ConditionStatus;
    }[] = [];
    let calculated: Dec | null = null;

    if (!Number.isFinite(rate.value)) {
      unknown.push("rate_value");
    } else if (rate.kind === "rebate_percent") {
      calculated = amountHkdDec.mul(rate.value).div(100);
    } else if (assumptions.hkd_per_point === undefined) {
      unknown.push("points_value");
    } else if (rate.unit === "points_per_hkd") {
      calculated = amountHkdDec.mul(rate.value).mul(assumptions.hkd_per_point);
    } else if (rate.unit === "hkd_per_mile" || rate.unit === "hkd_per_point") {
      calculated = amountHkdDec.div(rate.value).mul(assumptions.hkd_per_point);
    } else {
      unknown.push(`points_unit:${rate.unit}`);
    }

    for (const termId of termIdsByRate.get(rate.id) ?? []) {
      const term = termsById.get(termId);
      if (!term) continue;
      // key is the checked_exclusions token that settles the condition;
      // status mirrors the evaluation into the row's audit trail (ADR 0009).
      const key =
        term.kind === "exclusion" && term.exclusion_key
          ? term.exclusion_key
          : `${term.kind}:${term.id}`;
      const condition = (status: ConditionStatus) =>
        conditions.push({ term_id: term.id, kind: term.kind, key, status });

      if (!inWindow(term)) {
        unknown.push(`term_outside_window:${term.id}`);
        condition("outside_window");
        continue;
      }
      if (term.kind === "cap") {
        if (consume(`cap:${term.id}`)) {
          condition("caller_settled");
          continue;
        }
        if (assumptions.month_to_date_rebate_hkd === undefined) {
          unknown.push(`cap_remaining:${term.id}`);
          condition("unchecked");
          continue;
        }
        if (
          calculated === null ||
          term.cap_hkd === null ||
          !Number.isFinite(term.cap_hkd)
        ) {
          condition("passed");
          continue;
        }
        const remainingDec = Dec.max(
          Dec.of(term.cap_hkd).sub(assumptions.month_to_date_rebate_hkd),
          Dec.of(0),
        );
        calculated = Dec.min(calculated, remainingDec);
        condition("applied");
        continue;
      }
      if (term.kind === "exclusion") {
        const settled =
          consume(`exclusion:${term.id}`) ||
          (term.exclusion_key !== null && consume(term.exclusion_key));
        if (settled) {
          condition("caller_settled");
          continue;
        }
        if (term.exclusion_key) unknown.push(term.exclusion_key);
        condition("unchecked");
        continue;
      }
      // min_spend is checkable: per-transaction gates compare with the amount;
      // cumulative gates compare with the caller's month_to_date_spend_hkd.
      if (term.kind === "min_spend") {
        if (consume(`min_spend:${term.id}`)) {
          condition("caller_settled");
          continue;
        }
        if (term.threshold_hkd === null || !Number.isFinite(term.threshold_hkd)) {
          unknown.push(key);
          condition("unchecked");
          continue;
        }
        if (term.period === "per_transaction") {
          if (amountHkdDec.cmp(term.threshold_hkd) < 0) {
            failed.push(`min_spend_unmet:${term.id}`);
            calculated = null;
            condition("failed");
          } else {
            condition("passed");
          }
          continue;
        }
        const mtdSpend = assumptions.month_to_date_spend_hkd;
        if (mtdSpend === undefined) {
          unknown.push(key);
          condition("unchecked");
          continue;
        }
        if (amountHkdDec.add(mtdSpend).cmp(term.threshold_hkd) < 0) {
          failed.push(`min_spend_unmet:${term.id}`);
          calculated = null;
          condition("failed");
        } else {
          condition("passed");
        }
        continue;
      }
      // merchant_list is a named whitelist. A fuzzy match can prove membership
      // but never non-membership: a hit clears the term, a miss keeps it
      // unknown, and the payload echoes merchant_checked.
      if (term.kind === "merchant_list") {
        if (consume(`merchant_list:${term.id}`)) {
          condition("caller_settled");
          continue;
        }
        const merchant = input.merchant;
        if (merchant === undefined) {
          unknown.push(key);
          condition("unchecked");
          continue;
        }
        const members = merchantsByTerm.get(term.id) ?? [];
        if (!members.some((member) => aliasHits(merchant, member))) {
          unknown.push(key);
          condition("unchecked");
          continue;
        }
        condition("passed");
        continue;
      }
      if (term.kind === "fx_fee") {
        const scope = term.ccy_scope ?? "non_hkd";
        if (!txnClasses.has(scope)) {
          consume(`fx_fee:${term.id}`);
          condition("passed");
          continue;
        }
        if (consume(`fx_fee:${term.id}`)) {
          condition("caller_settled");
          continue;
        }
        unknown.push(`fx_fee:${term.id}`);
        condition("unchecked");
        continue;
      }
      if (term.kind === "settlement") {
        if (consume(`settlement:${term.id}`)) {
          condition("caller_settled");
          continue;
        }
        const scope = term.ccy_scope ?? "non_hkd";
        if (!txnClasses.has(scope)) {
          failed.push(`settlement_unmet:${term.id}`);
          calculated = null;
          condition("failed");
          continue;
        }
        if (txnClasses.size === 1) {
          condition("passed");
          continue;
        }
        unknown.push(`settlement:${term.id}`);
        condition("unchecked");
        continue;
      }
      // Any other kind (registration_required, channel, mcc, quota,
      // geo, targeted, eligibility, and kinds added later) is a term the
      // caller must settle: it is cleared by listing `<kind>:<term id>` in
      // checked_exclusions.
      if (consume(`${term.kind}:${term.id}`)) {
        condition("caller_settled");
        continue;
      }
      unknown.push(`${term.kind}:${term.id}`);
      condition("unchecked");
    }

    return {
      rate_id: rate.id,
      card_id: rate.card_id,
      card_name: rate.card_name,
      kind: rate.kind,
      value: rate.value,
      unit: rate.unit,
      calculated_rebate_hkd: calculated === null ? null : calculated.round(2).toNumber(),
      unknown_exclusions: unknown,
      failed_terms: failed,
      conditions,
      effective_from: rate.effective_from,
      effective_to: rate.effective_to,
      exclusive_group: rate.exclusive_group,
      priority: rate.priority,
      source_url: rate.source_url,
      last_verified_at: rate.last_verified_at,
      illustrative: isIllustrative(rate.source_url, rate.last_verified_at),
      assumptions_used: {
        month_to_date_rebate_hkd: assumptions.month_to_date_rebate_hkd ?? null,
        month_to_date_spend_hkd: assumptions.month_to_date_spend_hkd ?? null,
        hkd_per_point: assumptions.hkd_per_point ?? null,
        hkd_per_foreign_unit: fxRate,
        checked_exclusions: [...checked],
      },
    };
  });

  const unmatchedChecked = [...checked].filter((k) => !consumed.has(k)).sort();
  return {
    ok: true as const,
    provenance: provenanceFor(candidates),
    seed_as_of: seed,
    amount_hkd: amountHkdDec.toNumber(),
    currency,
    fx_rate: fxRate,
    tag_ids: tagList,
    ...(unknownTagIds.length > 0 ? { unknown_tag_ids: unknownTagIds } : {}),
    ...(unmatchedChecked.length > 0
      ? { unmatched_checked_exclusions: unmatchedChecked }
      : {}),
    as_of: asOf,
    merchant_checked: input.merchant ?? null,
    merchant_outside_hk: input.merchant_outside_hk ?? null,
    ...page,
    total: totalRow?.n ?? 0,
    candidates,
  };
}

interface ReportTarget {
  kind: string;
  id: string;
  table: "cards" | "rates" | "terms";
}

function reportTarget(input: {
  card_id?: string;
  rate_id?: string;
  term_id?: string;
}): ReportTarget | null {
  const targets = (
    [
      ["card", input.card_id, "cards"],
      ["rate", input.rate_id, "rates"],
      ["term", input.term_id, "terms"],
    ] as const
  ).flatMap(([kind, id, table]) =>
    id === undefined ? [] : [{ kind, id, table }],
  );
  return targets.length === 1 ? targets[0] : null;
}

interface ReportInput {
  card_id?: string;
  rate_id?: string;
  term_id?: string;
  field?: string;
  claimed_value?: string;
  evidence_url?: string;
  note?: string;
}

// Intake cap: unauthenticated writes to quarantine are rate-limited by
// volume, not caller. Old rows age out of the window, so triage drains it.
async function reportQueueFull(db: D1Database): Promise<boolean> {
  const recent = await db
    .prepare(`SELECT COUNT(*) AS n FROM reports WHERE reported_at > ?`)
    .bind(new Date(Date.now() - 86_400_000).toISOString())
    .first<{ n: number }>();
  return (recent?.n ?? 0) >= REPORT_DAILY_CAP;
}

async function insertReport(
  db: D1Database,
  target: ReportTarget,
  input: ReportInput & { field: string; claimed_value: string },
  seed: string | null,
) {
  if (await reportQueueFull(db)) {
    return fail(
      "invalid_report",
      "report queue is full — try again later",
      seed,
    );
  }
  const exists = await db
    .prepare(`SELECT id FROM ${target.table} WHERE id = ?`)
    .bind(target.id)
    .first();
  if (!exists) {
    return fail("not_found", `${target.kind}:${target.id}`, seed);
  }

  const reportId = `rpt_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO reports (id, target_kind, target_id, field, claimed_value, ` +
        `evidence_url, note, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      reportId,
      target.kind,
      target.id,
      input.field,
      input.claimed_value,
      input.evidence_url ?? null,
      input.note ?? null,
      new Date().toISOString(),
    )
    .run();

  return {
    ok: true as const,
    provenance: PROVENANCE,
    seed_as_of: seed,
    report_id: reportId,
  };
}

export async function reportIssue(db: D1Database, input: ReportInput) {
  const seed = await seedDate(db);
  const target = reportTarget(input);
  if (
    !target ||
    input.field === undefined ||
    input.claimed_value === undefined
  ) {
    return fail(
      "invalid_report",
      "supply exactly one of card_id, rate_id, term_id, plus field and claimed_value",
      seed,
    );
  }

  const bounds = reportBoundsError({
    field: input.field,
    claimed_value: input.claimed_value,
    note: input.note,
    evidence_url: input.evidence_url,
  });
  if (bounds) return fail("invalid_report", bounds, seed);

  return insertReport(
    db,
    target,
    { ...input, field: input.field, claimed_value: input.claimed_value },
    seed,
  );
}
