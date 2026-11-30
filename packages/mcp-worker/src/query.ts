import { ISSUER_ALIASES, NETWORK_ALIASES } from "./aliases";
import { Dec } from "./decimal";
import { ftsRankOrEmpty, fuseRankings } from "./term-fts";

// ADR 0005: illustrative is per-record — a rate or term is verified when
// source_url is a real URL (not the example.invalid placeholder host) and
// last_verified_at is set. The envelope provenance summarizes the fact
// records each payload returned.
const PLACEHOLDER_HOST = "example.invalid";

export interface Provenance {
  kind: "synthetic-seed" | "mixed-seed" | "cited-seed";
  illustrative: boolean;
  note: string;
}

const PROVENANCE: Provenance = {
  kind: "synthetic-seed",
  illustrative: true,
  note: "No verified issuer figures in this payload. Confirm with the issuer.",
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
export function windowContains(column: string): string {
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

// D1 binds at most 100 parameters per query. A JSON array rides json_each
// as one bind whatever the list length, so caller- and index-sized IN (?)
// lists go through it instead of one placeholder per id — an over-long
// list narrows results, never errors.
function inJsonList(column: string): string {
  return `${column} IN (SELECT value FROM json_each(?))`;
}

function pushMapped<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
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
        `WHERE ${inJsonList(ownerColumn)} ORDER BY ${refColumn}`,
    )
    .bind(JSON.stringify(ownerIds))
    .all<{ owner_id: string; ref_id: string }>();
  for (const row of results) {
    pushMapped(grouped, row.owner_id, row.ref_id);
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

interface RateScope {
  tagId: string | null;
  cardIds: string[] | null;
  issuer: { params: string[]; canonical: string[] } | null;
  issuerEcho: string | null;
}

function issuerScopeOf(
  rawIssuer: string | undefined,
): { params: string[]; canonical: string[] } | null {
  const query = rawIssuer === undefined ? null : normalizeText(rawIssuer);
  return query ? resolveIssuers(query) : null;
}

function rateScope(input: {
  tag_id?: string;
  card_ids?: string[];
  issuer?: string;
}): RateScope {
  const issuer = issuerScopeOf(input.issuer);
  return {
    tagId: input.tag_id || null,
    cardIds: input.card_ids?.length ? input.card_ids : null,
    issuer,
    issuerEcho: issuer === null ? null : input.issuer!,
  };
}

// A filter-less call must not default to a catalog dump — the caller
// either mistyped a key (which strict input now rejects upstream) or
// meant to narrow and sent nothing.
function hasRateFilter(scope: RateScope): boolean {
  return scope.tagId !== null || scope.cardIds !== null || scope.issuer !== null;
}

function rateFilters(scope: RateScope, asOf: string) {
  return {
    tag_id: scope.tagId,
    card_ids: scope.cardIds,
    issuer: scope.issuerEcho,
    issuer_canonical: scope.issuer?.canonical ?? null,
    as_of: asOf,
  };
}

// WHERE/filter composition stays linear: each active filter appends one clause.
function rateWhere(
  scope: RateScope,
  asOf: string,
): { whereSql: string; params: unknown[] } {
  const where: string[] = [windowContains("r.effective")];
  const params: unknown[] = [asOf, asOf];
  if (scope.tagId) {
    where.push(
      "EXISTS (SELECT 1 FROM rate_tags rt WHERE rt.rate_id = r.id AND rt.tag_id = ?)",
    );
    params.push(scope.tagId);
  }
  if (scope.cardIds) {
    where.push(inJsonList("r.card_id"));
    params.push(JSON.stringify(scope.cardIds));
  }
  if (scope.issuer) {
    where.push(`lower(c.issuer) IN (${placeholders(scope.issuer.params.length)})`);
    params.push(...scope.issuer.params);
  }
  return { whereSql: `WHERE ${where.join(" AND ")}`, params };
}

async function tagExists(db: D1Database, tagId: string): Promise<boolean> {
  const tag = await db
    .prepare("SELECT id FROM tags WHERE id = ?")
    .bind(tagId)
    .first();
  return tag !== null;
}

async function runRateLookup(
  db: D1Database,
  scope: RateScope,
  asOf: string,
  seed: string | null,
  page: LimitApplied,
) {
  const filters = rateFilters(scope, asOf);
  if (scope.tagId !== null && !(await tagExists(db, scope.tagId))) {
    return {
      ok: true as const,
      provenance: provenanceFor([]),
      seed_as_of: seed,
      ...page,
      filters,
      total: 0,
      unknown_tag_id: scope.tagId,
      records: [],
    };
  }

  const { whereSql, params } = rateWhere(scope, asOf);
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

  const scope = rateScope(input);
  if (!hasRateFilter(scope)) {
    return fail(
      "missing_filter",
      "pass at least one of tag_id, card_ids, or issuer",
      seed,
    );
  }
  return runRateLookup(db, scope, asOf, seed, page);
}

// Rates and fees for a card set in one batch — the get_card payload minus
// its envelope, which search_cards detail "cards" returns per hit
// (ADR 0024). Fees come back regardless of their effective window: the
// payload is an audit fetch, and no row at all is the explicit
// "not researched" answer (ADR 0012).
async function cardBundles(db: D1Database, cards: CardRow[]) {
  const jsonIds = JSON.stringify(cards.map((card) => card.id));
  const [rateRes, feeRes] = await db.batch([
    db
      .prepare(
        `SELECT ${RATE_COLS} ` +
          `FROM rates r JOIN cards c ON c.id = r.card_id ` +
          `WHERE ${inJsonList("r.card_id")} ORDER BY r.card_id, r.id`,
      )
      .bind(jsonIds),
    db
      .prepare(
        `SELECT * FROM card_fees WHERE ${inJsonList("card_id")} ` +
          "ORDER BY card_id, id",
      )
      .bind(jsonIds),
  ]);
  const rates = await rateRowsWithRefs(
    db,
    rateRes.results as (RateRow & { card_name: string; issuer: string })[],
  );
  const ratesByCard = new Map<string, typeof rates>();
  for (const rate of rates) {
    pushMapped(ratesByCard, rate.card_id, rate);
  }
  const feesByCard = new Map<
    string,
    (FeeRow & { illustrative: boolean })[]
  >();
  for (const fee of feeRes.results as FeeRow[]) {
    pushMapped(feesByCard, fee.card_id, {
      ...fee,
      illustrative: isIllustrative(fee.source_url, fee.last_verified_at),
    });
  }
  return new Map(
    cards.map((card) => {
      const cardRates = ratesByCard.get(card.id) ?? [];
      return [
        card.id,
        {
          card,
          rates: cardRates,
          fees: feesByCard.get(card.id) ?? [],
          term_ids: [...new Set(cardRates.flatMap((rate) => rate.term_ids))],
        },
      ];
    }),
  );
}

export async function getCard(db: D1Database, id: string) {
  const seed = await seedDate(db);
  const card = await db
    .prepare("SELECT id, name, issuer, network FROM cards WHERE id = ?")
    .bind(id)
    .first<CardRow>();
  if (!card) return fail("not_found", id, seed);

  const bundle = (await cardBundles(db, [card])).get(card.id)!;
  return {
    ok: true as const,
    provenance: provenanceFor([...bundle.rates, ...bundle.fees]),
    seed_as_of: seed,
    ...bundle,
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
  const hits = dedupeHits(await deps.queryIndex(vector, topK));
  return {
    order: hits.map((h) => h.id),
    scoreById: new Map(hits.map((h) => [h.id, h.score])),
  };
}

type HydratedTerm = TermRow & { card_name: string };

async function hydrateTerms(
  db: D1Database,
  order: string[],
  cardId: string | undefined,
  asOf: string,
): Promise<{ surviving: HydratedTerm[]; droppedIds: string[] }> {
  const params: unknown[] = [JSON.stringify(order)];
  const where = [inJsonList("t.id"), windowContains("t.effective")];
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
  return partitionHits(order, results);
}

function expansionTokens(
  sources: readonly (readonly [string, string])[],
  normalizedQuery: string,
): string[] {
  const extra = new Set<string>();
  const sorted = [...sources].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  for (const [surface, english] of sorted) {
    const s = normalizeText(surface);
    if ([...s].length < 2 || !normalizedQuery.includes(s)) continue;
    for (const tok of english.toLowerCase().split(/\s+/)) {
      if (tok) extra.add(tok);
    }
  }
  return [...extra];
}

// ADR 0023: curated surfaces in the caller's query contribute English
// retrieval tokens. Same posture as the lexical arm (ADR 0018 §5) — a
// failed lookup degrades to the raw query with a logged error.
// The throwing core of expansion — search_terms wraps it as a silent
// degrade; search_cards catches it itself so it can echo degraded_arms.
async function expandQuery(db: D1Database, query: string): Promise<string> {
  const [glosses, cardAliases, tagAliases] = await db.batch([
    db.prepare("SELECT surface, gloss FROM search_glosses"),
    db.prepare(
      "SELECT ac.alias_text AS surface, c.name AS card_name " +
        "FROM alias_cards ac JOIN cards c ON c.id = ac.card_id",
    ),
    db.prepare(
      "SELECT at.alias_text AS surface, t.id AS tag_id, t.label " +
        "FROM alias_tags at JOIN tags t ON t.id = at.tag_id",
    ),
  ]);
  const sources = [
    ...(glosses.results as { surface: string; gloss: string }[]).map(
      (r) => [r.surface, r.gloss] as const,
    ),
    ...(cardAliases.results as { surface: string; card_name: string }[]).map(
      (r) => [r.surface, r.card_name] as const,
    ),
    ...(tagAliases.results as {
      surface: string;
      tag_id: string;
      label: string;
    }[]).map((r) => [r.surface, `${r.tag_id} ${r.label}`] as const),
  ];
  const extra = expansionTokens(sources, normalizeText(query));
  return extra.length === 0 ? query : `${query} ${extra.join(" ")}`;
}

async function expandQueryOrOriginal(
  db: D1Database,
  query: string,
): Promise<string> {
  try {
    return await expandQuery(db, query);
  } catch (e) {
    console.error("search_terms: query expansion failed", e);
    // audit-allow(ERR-01): expansion is optional augmentation — the raw
    // query is still a valid pre-0023 request (ADR 0023 §4).
    return query;
  }
}

async function familyIdsOf(
  db: D1Database,
  termIds: string[],
): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT term_id, family_id FROM clause_family ` +
        `WHERE ${inJsonList("term_id")}`,
    )
    .bind(JSON.stringify(termIds))
    .all<{ term_id: string; family_id: string }>();
  return new Map(results.map((r) => [r.term_id, r.family_id]));
}

async function activeFamilyMembers(
  db: D1Database,
  familyIds: string[],
  asOf: string,
): Promise<Map<string, string[]>> {
  const { results } = await db
    .prepare(
      `SELECT cf.family_id, cf.term_id FROM clause_family cf ` +
        `JOIN terms t ON t.id = cf.term_id ` +
        `WHERE ${inJsonList("cf.family_id")} AND ` +
        windowContains("t.effective"),
    )
    .bind(JSON.stringify(familyIds), asOf, asOf)
    .all<{ family_id: string; term_id: string }>();
  const members = new Map<string, string[]>();
  for (const { family_id, term_id } of results) {
    pushMapped(members, family_id, term_id);
  }
  for (const list of members.values()) list.sort();
  return members;
}

// ADR 0026: grouping reads the materialized clause_family partition
// instead of clustering the corpus per request — a hit with no row is
// its own family. Siblings join back to terms so the request's as_of
// window stays exact even though membership is the current partition.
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
  const map = await familyIdsOf(db, surviving.map((row) => row.id));
  const familyOf = (id: string) => map.get(id) ?? id;
  const seen = new Set<string>();
  for (const row of surviving) {
    if (seen.has(familyOf(row.id))) continue;
    seen.add(familyOf(row.id));
    representatives.push(row);
  }
  const members = await activeFamilyMembers(db, [...seen], asOf);
  for (const row of representatives) {
    siblingIds.set(
      row.id,
      (members.get(familyOf(row.id)) ?? []).filter((id) => id !== row.id),
    );
  }
  return { representatives, siblingIds };
}

function emptyPage(
  seed: string | null,
  page: LimitApplied,
  query: string,
  detail: string,
  filters: Record<string, unknown>,
) {
  return {
    ok: true as const,
    provenance: PROVENANCE,
    seed_as_of: seed,
    ...page,
    query,
    detail,
    filters,
    total: 0,
    dropped_ids: [] as string[],
    ...(detail === "candidates"
      ? { candidates: [] as never[] }
      : { records: [] as never[] }),
  };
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
    ...emptyPage(seed, page, query, detail, {
      card_id: cardId,
      as_of: asOf,
    }),
    unknown_card_id: cardId,
  };
}

// Shared search preamble — limit and as_of gates every search entry runs
// before anything touches retrieval.
function searchPageAndAsOf(
  input: { limit?: number; as_of?: string },
  seed: string | null,
): { page: LimitApplied; asOf: string } | Failure {
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;
  const asOf = checkAsOf(input.as_of, seed);
  if (typeof asOf !== "string") return asOf;
  return { page, asOf };
}

function searchParams<D extends string>(
  input: { query?: string; detail?: D; min_similarity?: number },
  seed: string | null,
  defaultDetail: D,
): { query: string; detail: D; minSimilarity: number | undefined } | Failure {
  const query = input.query?.trim() ?? "";
  if (!query) {
    return fail("invalid_query", "query must be non-empty text", seed);
  }
  const detail = input.detail ?? defaultDetail;
  const minSimilarity = minSimilarityOrFail(input.min_similarity, seed);
  if (typeof minSimilarity === "object") return minSimilarity;
  return { query, detail, minSimilarity };
}

// Caller-set floor: sub-threshold ids are removed before hydration, so
// they never reach D1 and are not echoed in dropped_ids.
function aboveThreshold(
  order: string[],
  scoreById: Map<string, number>,
  minSimilarity: number | undefined,
): string[] {
  if (minSimilarity === undefined) return order;
  return order.filter(
    // eslint-disable-next-line cardex/money-math -- cosine similarity, not money
    (id) => (scoreById.get(id) ?? 0) >= minSimilarity,
  );
}

async function unknownTermCardPage(
  db: D1Database,
  cardId: string | undefined,
  req: {
    seed: string | null;
    page: LimitApplied;
    query: string;
    detail: "terms" | "candidates";
    asOf: string;
  },
) {
  if (cardId === undefined) return null;
  const card = await db
    .prepare("SELECT id FROM cards WHERE id = ?")
    .bind(cardId)
    .first();
  if (card) return null;
  return emptyTermPage(req.seed, req.page, req.query, req.detail, cardId, req.asOf);
}

async function rankTermHits(
  db: D1Database,
  deps: TermSearchDeps,
  query: string,
  limit: number,
  seed: string | null,
) {
  const expanded = await expandQueryOrOriginal(db, query);
  try {
    // eslint-disable-next-line cardex/money-math -- topK is a result count, not a money value
    const topK = Math.min(Math.max(limit * 4, 32), SEARCH_TOPK_CAP);
    const [dense, ftsOrder] = await Promise.all([
      rankedCandidates(deps, expanded, topK),
      ftsRankOrEmpty(db, expanded, topK),
    ]);
    return {
      order: fuseRankings(dense.order, ftsOrder).slice(0, topK),
      scoreById: dense.scoreById,
    };
  } catch {
    return fail("search_unavailable", "embed or index query failed", seed);
  }
}

async function shapeTermPage(
  db: D1Database,
  args: {
    seed: string | null;
    page: LimitApplied;
    query: string;
    detail: "terms" | "candidates";
    cardId: string | undefined;
    asOf: string;
    order: string[];
    scoreById: Map<string, number>;
  },
) {
  const { seed, page, query, detail, cardId, asOf, order, scoreById } = args;
  let surviving: HydratedTerm[];
  let droppedIds: string[];
  try {
    ({ surviving, droppedIds } = await hydrateTerms(db, order, cardId, asOf));
  } catch {
    return fail("search_unavailable", "hydration failed", seed);
  }

  const { representatives, siblingIds } = await groupByClauseFamily(
    db,
    surviving,
    asOf,
  );
  const pageRows = representatives.slice(0, page.limit);

  const envelope = {
    ok: true as const,
    seed_as_of: seed,
    ...page,
    query,
    detail,
    filters: { card_id: cardId ?? null, as_of: asOf },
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
        similarity: scoreById.get(row.id) ?? null,
        sibling_term_ids: siblingIds.get(row.id) ?? [],
      })),
    };
  }
  const records = pageRows.map((row) => {
    const { card_name: _cardName, ...term } = row;
    return {
      ...term,
      similarity: scoreById.get(row.id) ?? null,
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

// Retrieve → shape tail: the index nominates ids, hydration against D1
// decides what survives (ADR 0024).
async function termSearchTail(
  db: D1Database,
  deps: TermSearchDeps,
  args: {
    seed: string | null;
    page: LimitApplied;
    query: string;
    detail: "terms" | "candidates";
    minSimilarity: number | undefined;
    cardId: string | undefined;
    asOf: string;
  },
) {
  const { seed, page, query, detail, minSimilarity, cardId, asOf } = args;
  const ranked = await rankTermHits(db, deps, query, page.limit, seed);
  if ("ok" in ranked) return ranked;
  return shapeTermPage(db, {
    seed,
    page,
    query,
    detail,
    cardId,
    asOf,
    order: aboveThreshold(ranked.order, ranked.scoreById, minSimilarity),
    scoreById: ranked.scoreById,
  });
}

// Request pipeline: validate → retrieve → hydrate → shape, each step linear.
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
  const pre = searchPageAndAsOf(input, seed);
  if ("ok" in pre) return pre;
  const params = searchParams(input, seed, "terms");
  if ("ok" in params) return params;
  const unknownCard = await unknownTermCardPage(db, input.card_id, {
    seed,
    page: pre.page,
    query: params.query,
    detail: params.detail,
    asOf: pre.asOf,
  });
  if (unknownCard) return unknownCard;
  return termSearchTail(db, deps, {
    seed,
    page: pre.page,
    query: params.query,
    detail: params.detail,
    minSimilarity: params.minSimilarity,
    cardId: input.card_id,
    asOf: pre.asOf,
  });
}

// ADR 0024 (experimental): semantic Card discovery. Same contract as
// search_terms — the index only nominates ids; hydration enforces the
// issuer / tag_id / as_of scopes against D1, so the index can shrink the
// result set (stale or foreign pointers drop out as dropped_ids) but can
// never widen it or supply a fact. Retrieval is a single dense arm —
// no lexical arm, and expansion is a soft dep that can only append
// tokens. matched_term_ids echoes the same query's term hits on the
// card — evidence of why it surfaced, never a vote in ranking.
export interface CardSearchDeps {
  embed(texts: string[]): Promise<number[][]>;
  // docKind selects which side of the shared cardex-terms index to query.
  // The server wires it to a metadata filter; hydration re-verifies it —
  // a term pointer under the card arm is a stale pointer, not a card.
  queryIndex(
    vector: number[],
    topK: number,
    docKind: "card" | "term",
  ): Promise<{ id: string; score: number }[]>;
}

// as_of applies to the card's rates: a discovery must carry at least one
// in-window rate. issuer is alias-resolved exactly as lookup_rates does —
// index-side text is never trusted for scope.
function hydrateCardsStmt(
  db: D1Database,
  order: string[],
  scope: {
    issuerParams: string[] | null;
    tagId: string | undefined;
    asOf: string;
  },
): D1PreparedStatement {
  const params: unknown[] = [JSON.stringify(order)];
  const where = [
    inJsonList("c.id"),
    `EXISTS (SELECT 1 FROM rates r WHERE r.card_id = c.id AND ${windowContains("r.effective")})`,
  ];
  params.push(scope.asOf, scope.asOf);
  if (scope.issuerParams) {
    where.push(
      `lower(c.issuer) IN (${placeholders(scope.issuerParams.length)})`,
    );
    params.push(...scope.issuerParams);
  }
  if (scope.tagId) {
    // The tag must be proven by an in-window rate on it — same conjunctive
    // scope+window as lookup_rates, so an expired tagged rate can't be
    // rescued by an unrelated live one.
    where.push(
      "EXISTS (SELECT 1 FROM rates r JOIN rate_tags rt ON rt.rate_id = r.id " +
        `WHERE r.card_id = c.id AND rt.tag_id = ? AND ${windowContains("r.effective")})`,
    );
    params.push(scope.tagId, scope.asOf, scope.asOf);
  }
  return db
    .prepare(
      `SELECT c.id, c.name, c.issuer, c.network FROM cards c ` +
        `WHERE ${where.join(" AND ")}`,
    )
    .bind(...params);
}

// Evidence hydration: term hits keep rank order per card; stale pointers
// and out-of-window terms silently vanish — dropped_ids tracks only the
// card arm, so a failed evidence pointer leaves no echo.
function hydrateEvidenceStmt(
  db: D1Database,
  termOrder: string[],
  asOf: string,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT t.id, t.card_id FROM terms t ` +
        `WHERE ${inJsonList("t.id")} AND ` +
        windowContains("t.effective"),
    )
    .bind(JSON.stringify(termOrder), asOf, asOf);
}

function evidenceByCard(
  rows: { id: string; card_id: string }[],
  termOrder: string[],
): Map<string, string[]> {
  const cardByTerm = new Map(rows.map((row) => [row.id, row.card_id]));
  const evidence = new Map<string, string[]>();
  for (const id of termOrder) {
    const cardId = cardByTerm.get(id);
    if (!cardId) continue;
    pushMapped(evidence, cardId, id);
  }
  return evidence;
}

function emptyCardPage(
  seed: string | null,
  page: LimitApplied,
  query: string,
  detail: "cards" | "candidates",
  tagId: string,
  asOf: string,
  issuer: string | null,
  issuerCanonical: string[] | null,
) {
  return {
    ...emptyPage(seed, page, query, detail, {
      issuer,
      issuer_canonical: issuerCanonical,
      tag_id: tagId,
      as_of: asOf,
    }),
    unknown_tag_id: tagId,
    degraded_arms: [] as string[],
  };
}

type MinSimilarity = number | undefined;

function minSimilarityOrFail(
  value: number | undefined,
  seed: string | null,
): MinSimilarity | ReturnType<typeof fail> {
  if (
    value !== undefined &&
    (!Number.isFinite(value) || value < 0 || value > 1)
  ) {
    return fail(
      "invalid_query",
      "min_similarity must be a number between 0 and 1",
      seed,
    );
  }
  return value;
}

interface CardAnnResult {
  order: string[];
  termOrder: string[];
  scoreById: Map<string, number>;
  evidenceFailed: boolean;
}

function dedupeHits<T extends { id: string }>(hits: T[]): T[] {
  const seen = new Set<string>();
  return hits.filter((h) => !seen.has(h.id) && !!seen.add(h.id));
}

// Shared hydration tail: survivors keep index rank order; any id D1
// doesn't hand back is a dropped pointer, echoed in dropped_ids.
function partitionHits<T extends { id: string }>(
  order: string[],
  rows: T[],
): { surviving: T[]; droppedIds: string[] } {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    surviving: order.flatMap((id) => byId.get(id) ?? []),
    droppedIds: order.filter((id) => !byId.has(id)),
  };
}

// One embed, two ANN calls: the card arm is the hard dep (its failure
// throws to the caller), the term arm only gathers evidence and degrades
// to none.
async function cardAnnHits(
  deps: CardSearchDeps,
  expanded: string,
  topK: number,
): Promise<CardAnnResult> {
  const [vector] = await deps.embed([expanded]);
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error("empty embedding");
  }
  const cardHitsP = deps.queryIndex(vector, topK, "card");
  const termResultP = deps.queryIndex(vector, topK, "term").then(
    (hits) => ({ ok: true as const, hits }),
    (err: unknown) => ({ ok: false as const, err }),
  );
  const cardHits = dedupeHits(await cardHitsP);
  const termResult = await termResultP;

  const order = cardHits.map((h) => h.id);
  const scoreById = new Map(cardHits.map((h) => [h.id, h.score]));
  if (!termResult.ok) {
    console.error("search_cards: evidence term-query failed", termResult.err);
    return { order, termOrder: [], scoreById, evidenceFailed: true };
  }
  const termOrder = dedupeHits(termResult.hits).map((h) => h.id);
  return { order, termOrder, scoreById, evidenceFailed: false };
}

async function shapeCardPage<E extends Record<string, unknown>>(
  db: D1Database,
  args: {
    envelope: E;
    detail: "cards" | "candidates";
    pageCards: CardRow[];
    scoreById: Map<string, number>;
    evidence: Map<string, string[]>;
  },
) {
  const { envelope, detail, pageCards, scoreById, evidence } = args;
  if (detail === "candidates") {
    return {
      ...envelope,
      provenance: PROVENANCE,
      candidates: pageCards.map((card) => ({
        card_id: card.id,
        similarity: scoreById.get(card.id) ?? null,
        matched_evidence: {
          matched_term_ids: evidence.get(card.id) ?? [],
        },
      })),
    };
  }
  const records = await cardRecords(db, pageCards, scoreById, evidence);
  return {
    ...envelope,
    provenance: provenanceFor(
      records.flatMap((r) => [...r.rates, ...r.fees]),
    ),
    records,
  };
}

async function cardRecords(
  db: D1Database,
  cards: CardRow[],
  scoreById: Map<string, number>,
  evidence: Map<string, string[]>,
) {
  const [bundles, countRes] = await Promise.all([
    cardBundles(db, cards),
    db
      .prepare(
        `SELECT card_id, count(*) AS n FROM terms ` +
          `WHERE ${inJsonList("card_id")} GROUP BY card_id`,
      )
      .bind(JSON.stringify(cards.map((card) => card.id)))
      .all<{ card_id: string; n: number }>(),
  ]);
  const termCountByCard = new Map(
    countRes.results.map((row) => [row.card_id, row.n]),
  );
  return cards.map((card) => {
    const bundle = bundles.get(card.id)!;
    return {
      ...bundle,
      similarity: scoreById.get(card.id) ?? null,
      matched_evidence: { matched_term_ids: evidence.get(card.id) ?? [] },
      fact_counts: {
        rates: bundle.rates.length,
        terms: termCountByCard.get(card.id) ?? 0,
        fees: bundle.fees.length,
      },
    };
  });
}

interface CardIssuerScope {
  raw: string | null;
  canonical: string[] | null;
  params: string[] | null;
}

function cardIssuerScope(input: { issuer?: string }): CardIssuerScope {
  const issuer = issuerScopeOf(input.issuer);
  return {
    raw: input.issuer || null,
    canonical: issuer === null ? null : issuer.canonical,
    params: issuer === null ? null : issuer.params,
  };
}

async function unknownTagCardPage(
  db: D1Database,
  tagId: string | undefined,
  req: {
    seed: string | null;
    page: LimitApplied;
    query: string;
    detail: "cards" | "candidates";
    asOf: string;
    issuer: string | null;
    issuerCanonical: string[] | null;
  },
) {
  if (tagId === undefined) return null;
  const tag = await db
    .prepare("SELECT id FROM tags WHERE id = ?")
    .bind(tagId)
    .first();
  if (tag) return null;
  return emptyCardPage(
    req.seed,
    req.page,
    req.query,
    req.detail,
    tagId,
    req.asOf,
    req.issuer,
    req.issuerCanonical,
  );
}

interface CardHits {
  degraded: string[];
  surviving: CardRow[];
  droppedIds: string[];
  evidence: Map<string, string[]>;
  scoreById: Map<string, number>;
}

// Expand → ANN → hydrate. Expansion and the term arm are soft deps that
// degrade; embed/index/hydration failures are search_unavailable.
async function retrieveCardHits(
  db: D1Database,
  deps: CardSearchDeps,
  args: {
    query: string;
    minSimilarity: number | undefined;
    issuerParams: string[] | null;
    tagId: string | undefined;
    asOf: string;
    limit: number;
    seed: string | null;
  },
): Promise<CardHits | Failure> {
  const { query, minSimilarity, issuerParams, tagId, asOf, limit, seed } = args;
  const degraded: string[] = [];
  let expanded = query;
  try {
    expanded = await expandQuery(db, query);
  } catch (e) {
    console.error("search_cards: query expansion failed", e);
    // audit-allow(ERR-01): expansion is optional augmentation — the raw
    // query is still a valid request (ADR 0023 §4).
    degraded.push("expand");
  }

  let ann: CardAnnResult;
  try {
    // eslint-disable-next-line cardex/money-math -- topK is a result count, not a money value
    const topK = Math.min(Math.max(limit * 4, 32), SEARCH_TOPK_CAP);
    ann = await cardAnnHits(deps, expanded, topK);
  } catch {
    return fail("search_unavailable", "embed or index query failed", seed);
  }
  if (ann.evidenceFailed) degraded.push("evidence");
  const { order, termOrder, scoreById } = ann;
  const candidates = aboveThreshold(order, scoreById, minSimilarity);

  try {
    const [cardRows, evidenceRows] = await db.batch([
      hydrateCardsStmt(db, candidates, { issuerParams, tagId, asOf }),
      hydrateEvidenceStmt(db, termOrder, asOf),
    ]);
    const { surviving, droppedIds } = partitionHits(
      candidates,
      cardRows.results as CardRow[],
    );
    const evidence = evidenceByCard(
      evidenceRows.results as { id: string; card_id: string }[],
      termOrder,
    );
    return { degraded, surviving, droppedIds, evidence, scoreById };
  } catch {
    return fail("search_unavailable", "hydration failed", seed);
  }
}

function cardSearchEnvelope(args: {
  seed: string | null;
  page: LimitApplied;
  query: string;
  detail: "cards" | "candidates";
  scope: CardIssuerScope;
  tagId: string | undefined;
  asOf: string;
  total: number;
  droppedIds: string[];
  degraded: string[];
}) {
  return {
    ok: true as const,
    seed_as_of: args.seed,
    ...args.page,
    query: args.query,
    detail: args.detail,
    filters: {
      issuer: args.scope.raw,
      issuer_canonical: args.scope.canonical,
      tag_id: args.tagId ?? null,
      as_of: args.asOf,
    },
    total: args.total,
    dropped_ids: args.droppedIds,
    degraded_arms: args.degraded,
  };
}

// Request pipeline: validate → retrieve → hydrate → shape, each step linear.
export async function searchCards(
  db: D1Database,
  deps: CardSearchDeps | null,
  input: {
    query?: string;
    as_of?: string;
    issuer?: string;
    tag_id?: string;
    limit?: number;
    detail?: "cards" | "candidates";
    min_similarity?: number;
  },
) {
  const seed = await seedDate(db);
  if (!deps) {
    return fail(
      "search_unavailable",
      "card search is not configured on this deployment",
      seed,
    );
  }
  const pre = searchPageAndAsOf(input, seed);
  if ("ok" in pre) return pre;
  const params = searchParams(input, seed, "cards");
  if ("ok" in params) return params;
  const scope = cardIssuerScope(input);

  const unknownTag = await unknownTagCardPage(db, input.tag_id, {
    seed,
    page: pre.page,
    query: params.query,
    detail: params.detail,
    asOf: pre.asOf,
    issuer: scope.raw,
    issuerCanonical: scope.canonical,
  });
  if (unknownTag) return unknownTag;

  const hits = await retrieveCardHits(db, deps, {
    query: params.query,
    minSimilarity: params.minSimilarity,
    issuerParams: scope.params,
    tagId: input.tag_id,
    asOf: pre.asOf,
    limit: pre.page.limit,
    seed,
  });
  if ("ok" in hits) return hits;

  return shapeCardPage(db, {
    envelope: cardSearchEnvelope({
      seed,
      page: pre.page,
      query: params.query,
      detail: params.detail,
      scope,
      tagId: input.tag_id,
      asOf: pre.asOf,
      total: hits.surviving.length,
      droppedIds: hits.droppedIds,
      degraded: hits.degraded,
    }),
    detail: params.detail,
    pageCards: hits.surviving.slice(0, pre.page.limit),
    scoreById: hits.scoreById,
    evidence: hits.evidence,
  });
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

interface ScoreRequest {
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
}

interface ScoreSpend {
  amountHkdDec: Dec;
  currency: string;
  fxRate: number | null;
  txnClasses: ReadonlySet<SettlementClass>;
  assumptions: Assumptions;
  asOf: string;
}

// ADR 0006: the spend is either already HKD (amount_hkd) or foreign
// (amount in currency units, converted by the caller-declared
// hkd_per_foreign_unit). Cardex never picks an FX rate itself.
function spendAmount(
  input: ScoreRequest,
  seed: string | null,
): { spend: number; hasAmount: boolean } | Failure {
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
  return { spend, hasAmount };
}

function spendCurrency(
  input: ScoreRequest,
  seed: string | null,
): string | Failure {
  const currency = (input.currency ?? "HKD").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return fail("invalid_currency", "currency must be a three-letter code", seed);
  }
  return currency;
}

function txnClassesFor(
  input: ScoreRequest,
  currency: string,
): ReadonlySet<SettlementClass> {
  if (input.currency === undefined) {
    return new Set<SettlementClass>(["non_hkd", "hkd_outside_hk", "local_hkd"]);
  }
  if (currency !== "HKD") return new Set<SettlementClass>(["non_hkd"]);
  if (input.merchant_outside_hk === true) {
    return new Set<SettlementClass>(["hkd_outside_hk"]);
  }
  if (input.merchant_outside_hk === false) {
    return new Set<SettlementClass>(["local_hkd"]);
  }
  return new Set<SettlementClass>(["local_hkd", "hkd_outside_hk"]);
}

// ADR 0011: money moves through Dec (BigInt rational), never raw float.
// A non-finite assumption is rejected up front rather than poisoning
// a comparison downstream; the fx rate gets its own failure code.
function checkScoreAssumptions(
  assumptions: Assumptions,
  seed: string | null,
): { fxRate: number | null } | Failure {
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
  return { fxRate };
}

function resolveAssumptions(
  input: ScoreRequest,
  seed: string | null,
): { assumptions: Assumptions; fxRate: number | null } | Failure {
  const assumptions = input.assumptions ?? {};
  const checked = checkScoreAssumptions(assumptions, seed);
  if ("ok" in checked) return checked;
  return { assumptions, fxRate: checked.fxRate };
}

function amountHkdDec(
  spend: number,
  hasAmount: boolean,
  currency: string,
  fxRate: number | null,
  seed: string | null,
): Dec | Failure {
  if (currency === "HKD" || !hasAmount) return Dec.of(spend);
  if (fxRate === null || fxRate <= 0) {
    return fail(
      "missing_fx_rate",
      "non-HKD amount needs a finite assumptions.hkd_per_foreign_unit",
      seed,
    );
  }
  return Dec.of(spend).mul(fxRate).round(2);
}

// Validation ladder: amount → currency → assumptions → fx conversion → as_of.
function resolveScoreSpend(
  input: ScoreRequest,
  seed: string | null,
): ScoreSpend | Failure {
  const amt = spendAmount(input, seed);
  if ("ok" in amt) return amt;
  const currency = spendCurrency(input, seed);
  if (typeof currency !== "string") return currency;
  const resolved = resolveAssumptions(input, seed);
  if ("ok" in resolved) return resolved;
  const hkd = amountHkdDec(
    amt.spend,
    amt.hasAmount,
    currency,
    resolved.fxRate,
    seed,
  );
  if (!(hkd instanceof Dec)) return hkd;
  const asOf = checkAsOf(input.as_of, seed);
  if (typeof asOf !== "string") return asOf;
  return {
    amountHkdDec: hkd,
    currency,
    fxRate: resolved.fxRate,
    txnClasses: txnClassesFor(input, currency),
    assumptions: resolved.assumptions,
    asOf,
  };
}

interface ScoreScope {
  tagList: string[];
  cardScope: Set<string>;
  unknownTagIds: string[];
}

async function addAliasSpendTagsAndCardScope(
  db: D1Database,
  alias: string,
  spendTags: Set<string>,
  cardScope: Set<string>,
): Promise<void> {
  for (const row of await matchingAliases(db, alias)) {
    for (const tagId of row.tag_ids) spendTags.add(tagId);
    for (const cardId of row.card_ids) cardScope.add(cardId);
  }
}

interface UnmappedMerchant extends Failure {
  merchant: string;
  valid_tag_ids: string[];
}

async function resolveScoreScope(
  db: D1Database,
  input: ScoreRequest,
  seed: string | null,
): Promise<ScoreScope | Failure> {
  const spendTags = new Set(input.tag_ids ?? []);
  const cardScope = new Set(input.card_ids ?? []);
  if (input.alias) {
    await addAliasSpendTagsAndCardScope(db, input.alias, spendTags, cardScope);
  }
  if (spendTags.size === 0) {
    // A merchant the alias map does not cover is a clarification, not a
    // guess: echo it and hand back the real tag vocabulary so the caller
    // can ask its user which class the spend belongs to.
    if (input.merchant !== undefined) {
      const { results: tagRows } = await db
        .prepare("SELECT id FROM tags ORDER BY id")
        .all<{ id: string }>();
      const unmapped: UnmappedMerchant = {
        ...fail(
          "unmapped_merchant",
          `merchant ${JSON.stringify(input.merchant)} does not resolve to a spend tag — classify the spend with tag_ids or an alias`,
          seed,
        ),
        merchant: input.merchant,
        valid_tag_ids: tagRows.map((row) => row.id),
      };
      return unmapped;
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
    .prepare(`SELECT id FROM tags WHERE ${inJsonList("id")}`)
    .bind(JSON.stringify(tagList))
    .all<{ id: string }>();
  const knownTags = new Set(knownTagRows.map((row) => row.id));
  const unknownTagIds = tagList.filter((id) => !knownTags.has(id)).sort();
  return { tagList, cardScope, unknownTagIds };
}

async function loadScoreRates(
  db: D1Database,
  tagList: string[],
  cardScope: Set<string>,
  asOf: string,
  limit: number,
) {
  const where: string[] = [
    `EXISTS (SELECT 1 FROM rate_tags rt WHERE rt.rate_id = r.id ` +
      `AND ${inJsonList("rt.tag_id")})`,
    windowContains("r.effective"),
  ];
  const params: unknown[] = [JSON.stringify(tagList), asOf, asOf];
  if (cardScope.size > 0) {
    where.push(inJsonList("r.card_id"));
    params.push(JSON.stringify([...cardScope]));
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
    .bind(...params, limit)
    .all<RateRow & { card_name: string; issuer: string }>();
  return { totalRow, results };
}

async function loadScoreTerms(db: D1Database, rateIds: string[]) {
  const termIdsByRate = await groupRefsByOwner(db, "rate_terms", "rate_id", "term_id", rateIds);
  const allTermIds = [...new Set([...termIdsByRate.values()].flat())];
  const termsById = new Map<string, TermRow>();
  if (allTermIds.length) {
    const { results: termRows } = await db
      .prepare(`SELECT * FROM terms WHERE ${inJsonList("id")}`)
      .bind(JSON.stringify(allTermIds))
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
  return { termIdsByRate, termsById, merchantsByTerm };
}

type ConditionStatus =
  | "passed"
  | "applied"
  | "failed"
  | "unchecked"
  | "caller_settled"
  | "outside_window";

interface TermEval {
  unknown: string[];
  failed: string[];
  conditions: {
    term_id: string;
    kind: string;
    key: string;
    status: ConditionStatus;
  }[];
  calculated: Dec | null;
}

interface ScoreCtx {
  asOf: string;
  amountHkdDec: Dec;
  txnClasses: ReadonlySet<SettlementClass>;
  assumptions: Assumptions;
  fxRate: number | null;
  merchant: string | undefined;
  checked: ReadonlySet<string>;
  settleIfAsserted: (key: string) => boolean;
  termIdsByRate: Map<string, string[]>;
  termsById: Map<string, TermRow>;
  merchantsByTerm: Map<string, string[]>;
}

function pushCondition(
  ev: TermEval,
  term: TermRow,
  key: string,
  status: ConditionStatus,
): void {
  ev.conditions.push({ term_id: term.id, kind: term.kind, key, status });
}

function inWindow(
  row: { effective_from: string | null; effective_to: string | null },
  asOf: string,
): boolean {
  return (
    (!row.effective_from || row.effective_from <= asOf) &&
    (!row.effective_to || row.effective_to >= asOf)
  );
}

function evalCapTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  if (ctx.settleIfAsserted(`cap:${term.id}`)) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  if (term.cap_hkd === null || !Number.isFinite(term.cap_hkd)) {
    ev.unknown.push(`cap:${term.id}`);
    return pushCondition(ev, term, key, "unchecked");
  }
  if (ctx.assumptions.month_to_date_rebate_hkd === undefined) {
    ev.unknown.push(`cap_remaining:${term.id}`);
    return pushCondition(ev, term, key, "unchecked");
  }
  if (ev.calculated === null) {
    return pushCondition(ev, term, key, "passed");
  }
  const remainingDec = Dec.max(
    Dec.of(term.cap_hkd).sub(ctx.assumptions.month_to_date_rebate_hkd),
    Dec.of(0),
  );
  ev.calculated = Dec.min(ev.calculated, remainingDec);
  pushCondition(ev, term, key, "applied");
}

function evalExclusionTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  const settled =
    ctx.settleIfAsserted(`exclusion:${term.id}`) ||
    (term.exclusion_key !== null && ctx.settleIfAsserted(term.exclusion_key));
  if (settled) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  if (term.exclusion_key) ev.unknown.push(term.exclusion_key);
  pushCondition(ev, term, key, "unchecked");
}

function voidRebateIfGateUnmet(unmet: boolean, term: TermRow, key: string, ev: TermEval): void {
  if (unmet) {
    ev.failed.push(`min_spend_unmet:${term.id}`);
    ev.calculated = null;
    return pushCondition(ev, term, key, "failed");
  }
  pushCondition(ev, term, key, "passed");
}

function evalMinSpendTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  if (ctx.settleIfAsserted(`min_spend:${term.id}`)) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  if (term.threshold_hkd === null || !Number.isFinite(term.threshold_hkd)) {
    ev.unknown.push(key);
    return pushCondition(ev, term, key, "unchecked");
  }
  if (term.period === "per_transaction") {
    return voidRebateIfGateUnmet(ctx.amountHkdDec.cmp(term.threshold_hkd) < 0, term, key, ev);
  }
  const mtdSpend = ctx.assumptions.month_to_date_spend_hkd;
  if (mtdSpend === undefined) {
    ev.unknown.push(key);
    return pushCondition(ev, term, key, "unchecked");
  }
  voidRebateIfGateUnmet(ctx.amountHkdDec.add(mtdSpend).cmp(term.threshold_hkd) < 0, term, key, ev);
}

// merchant_list is a named whitelist. A fuzzy match can prove membership
// but never non-membership: a hit clears the term, a miss keeps it
// unknown, and the payload echoes merchant_checked.
function evalMerchantListTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  if (ctx.settleIfAsserted(`merchant_list:${term.id}`)) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  const merchant = ctx.merchant;
  if (merchant === undefined) {
    ev.unknown.push(key);
    return pushCondition(ev, term, key, "unchecked");
  }
  const members = ctx.merchantsByTerm.get(term.id) ?? [];
  if (!members.some((member) => aliasHits(merchant, member))) {
    ev.unknown.push(key);
    return pushCondition(ev, term, key, "unchecked");
  }
  pushCondition(ev, term, key, "passed");
}

function evalFxFeeTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  const scope = term.ccy_scope ?? "non_hkd";
  if (!ctx.txnClasses.has(scope)) {
    ctx.settleIfAsserted(`fx_fee:${term.id}`);
    return pushCondition(ev, term, key, "passed");
  }
  if (ctx.settleIfAsserted(`fx_fee:${term.id}`)) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  ev.unknown.push(`fx_fee:${term.id}`);
  pushCondition(ev, term, key, "unchecked");
}

function evalSettlementTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  if (ctx.settleIfAsserted(`settlement:${term.id}`)) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  const scope = term.ccy_scope ?? "non_hkd";
  if (!ctx.txnClasses.has(scope)) {
    ev.failed.push(`settlement_unmet:${term.id}`);
    ev.calculated = null;
    return pushCondition(ev, term, key, "failed");
  }
  if (ctx.txnClasses.size === 1) {
    return pushCondition(ev, term, key, "passed");
  }
  ev.unknown.push(`settlement:${term.id}`);
  pushCondition(ev, term, key, "unchecked");
}

function evalSettleableTerm(term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx): void {
  if (ctx.settleIfAsserted(`${term.kind}:${term.id}`)) {
    return pushCondition(ev, term, key, "caller_settled");
  }
  ev.unknown.push(`${term.kind}:${term.id}`);
  pushCondition(ev, term, key, "unchecked");
}

type TermEvaluator = (term: TermRow, key: string, ev: TermEval, ctx: ScoreCtx) => void;

const TERM_EVALUATORS: Partial<Record<TermKind, TermEvaluator>> = {
  cap: evalCapTerm,
  exclusion: evalExclusionTerm,
  min_spend: evalMinSpendTerm,
  merchant_list: evalMerchantListTerm,
  fx_fee: evalFxFeeTerm,
  settlement: evalSettlementTerm,
};

function evalTerm(term: TermRow, ev: TermEval, ctx: ScoreCtx): void {
  // key is the checked_exclusions token that settles the condition;
  // status mirrors the evaluation into the row's audit trail (ADR 0009).
  const key =
    term.kind === "exclusion" && term.exclusion_key
      ? term.exclusion_key
      : `${term.kind}:${term.id}`;
  if (!inWindow(term, ctx.asOf)) {
    ev.unknown.push(`term_outside_window:${term.id}`);
    return pushCondition(ev, term, key, "outside_window");
  }
  (TERM_EVALUATORS[term.kind] ?? evalSettleableTerm)(term, key, ev, ctx);
}

// Points-family units: spend-per-award units multiply the spend, HKD-per-
// point units first divide the spend into points. Same dispatch-table
// posture as TERM_EVALUATORS.
const POINTS_UNIT_FORMULAS: Record<
  string,
  (amount: Dec, value: number) => Dec
> = {
  points_per_hkd: (amount, value) => amount.mul(value),
  hkd_per_mile: (amount, value) => amount.div(value),
  hkd_per_point: (amount, value) => amount.div(value),
};

// rate-kind/unit dispatch.
function calcBaseRebate(
  rate: RateRow,
  amountHkdDec: Dec,
  hkdPerPoint: number | undefined,
): { calculated: Dec } | { unknown: string } {
  if (!Number.isFinite(rate.value)) return { unknown: "rate_value" };
  if (rate.kind === "rebate_percent") {
    return { calculated: amountHkdDec.mul(rate.value).div(100) };
  }
  if (hkdPerPoint === undefined) return { unknown: "points_value" };
  const formula = POINTS_UNIT_FORMULAS[rate.unit];
  if (formula === undefined) return { unknown: `points_unit:${rate.unit}` };
  return { calculated: formula(amountHkdDec, rate.value).mul(hkdPerPoint) };
}

function scoreRate(rate: RateRow & { card_name: string; issuer: string }, ctx: ScoreCtx) {
  const ev: TermEval = { unknown: [], failed: [], conditions: [], calculated: null };
  const base = calcBaseRebate(rate, ctx.amountHkdDec, ctx.assumptions.hkd_per_point);
  if ("unknown" in base) ev.unknown.push(base.unknown);
  else ev.calculated = base.calculated;

  for (const termId of ctx.termIdsByRate.get(rate.id) ?? []) {
    const term = ctx.termsById.get(termId);
    if (!term) continue;
    evalTerm(term, ev, ctx);
  }

  return candidateRow(rate, ev, ctx);
}

function candidateRow(
  rate: RateRow & { card_name: string; issuer: string },
  ev: TermEval,
  ctx: ScoreCtx,
) {
  const { calculated, unknown, failed, conditions } = ev;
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
      month_to_date_rebate_hkd: ctx.assumptions.month_to_date_rebate_hkd ?? null,
      month_to_date_spend_hkd: ctx.assumptions.month_to_date_spend_hkd ?? null,
      hkd_per_point: ctx.assumptions.hkd_per_point ?? null,
      hkd_per_foreign_unit: ctx.fxRate,
      checked_exclusions: [...ctx.checked],
    },
  };
}

interface ScoreTermsLoaded {
  termIdsByRate: Map<string, string[]>;
  termsById: Map<string, TermRow>;
  merchantsByTerm: Map<string, string[]>;
}

function buildScoreCtx(
  spend: ScoreSpend,
  input: ScoreRequest,
  loaded: ScoreTermsLoaded,
) {
  const checked = new Set(spend.assumptions.checked_exclusions ?? []);
  // ADR 0009: an asserted key is "consumed" when it settles a term on any
  // scored rate. Keys nobody consumed are flagged on the envelope — a typo
  // or stale id must surface, never settle silently.
  const consumed = new Set<string>();
  const ctx: ScoreCtx = {
    asOf: spend.asOf,
    amountHkdDec: spend.amountHkdDec,
    txnClasses: spend.txnClasses,
    assumptions: spend.assumptions,
    fxRate: spend.fxRate,
    merchant: input.merchant,
    checked,
    settleIfAsserted: (key) => {
      if (!checked.has(key)) return false;
      consumed.add(key);
      return true;
    },
    termIdsByRate: loaded.termIdsByRate,
    termsById: loaded.termsById,
    merchantsByTerm: loaded.merchantsByTerm,
  };
  return {
    ctx,
    unmatchedChecked: () =>
      [...checked].filter((k) => !consumed.has(k)).sort(),
  };
}

function scoreEnvelope(args: {
  seed: string | null;
  spend: ScoreSpend;
  scope: ScoreScope;
  input: ScoreRequest;
  page: LimitApplied;
  total: number;
  unmatchedChecked: string[];
  candidates: ReturnType<typeof scoreRate>[];
}) {
  const { seed, spend, scope, input, page, total, unmatchedChecked, candidates } =
    args;
  return {
    ok: true as const,
    provenance: provenanceFor(candidates),
    seed_as_of: seed,
    amount_hkd: spend.amountHkdDec.toNumber(),
    currency: spend.currency,
    fx_rate: spend.fxRate,
    tag_ids: scope.tagList,
    ...(scope.unknownTagIds.length > 0
      ? { unknown_tag_ids: scope.unknownTagIds }
      : {}),
    ...(unmatchedChecked.length > 0
      ? { unmatched_checked_exclusions: unmatchedChecked }
      : {}),
    as_of: spend.asOf,
    merchant_checked: input.merchant ?? null,
    merchant_outside_hk: input.merchant_outside_hk ?? null,
    ...page,
    total,
    candidates,
  };
}

// Scoring pipeline: validate spend, resolve scope, load terms, evaluate each rate.
export async function scoreCandidates(db: D1Database, input: ScoreRequest) {
  const seed = await seedDate(db);
  const page = applyLimit(input.limit, seed);
  if ("ok" in page) return page;

  const spend = resolveScoreSpend(input, seed);
  if ("ok" in spend) return spend;

  const scope = await resolveScoreScope(db, input, seed);
  if ("ok" in scope) return scope;

  const { totalRow, results } = await loadScoreRates(
    db,
    scope.tagList,
    scope.cardScope,
    spend.asOf,
    page.limit,
  );
  const loaded = await loadScoreTerms(db, results.map((row) => row.id));
  const { ctx, unmatchedChecked } = buildScoreCtx(spend, input, loaded);
  const candidates = results.map((rate) => scoreRate(rate, ctx));

  return scoreEnvelope({
    seed,
    spend,
    scope,
    input,
    page,
    total: totalRow?.n ?? 0,
    unmatchedChecked: unmatchedChecked(),
    candidates,
  });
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
