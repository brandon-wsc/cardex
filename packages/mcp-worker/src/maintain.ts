// Maintenance surface (ADR 0002). FACT_TABLES is the capability boundary:
// only these tables and columns can ever be written through a proposal, and
// every write happens inside one D1 batch at apply time. Proposals carry
// structured patches — never raw SQL.

import { isHttpUrl } from "./query.js";
import { rebuildClauseFamilies } from "./clause-family.js";
import { rebuildTermsFts } from "./term-fts.js";
import { embedHash as sha256Hex } from "./term-index-sync.js";
import { businessDateFromInstant, isBusinessDate } from "./time.js";

export type Scalar = string | number | null;

export interface Patch {
  op: "insert" | "update" | "delete";
  table: string;
  id: string;
  key?: Record<string, Scalar>;
  set?: Record<string, Scalar>;
}

interface TableSpec {
  pk: string[];
  required: string[];
  columns: string[];
}

const ENUM_CHECK =
  /CHECK\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s+IN\s*\(([^)]*)\)\s*\)/gi;

function enumChecksFor(sql: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const match of sql.matchAll(ENUM_CHECK)) {
    const column = match[1];
    const values = [...match[2].matchAll(/'([^']*)'/g)].map((m) => m[1]);
    if (column && values.length > 0 && !found.has(column)) {
      found.set(column, values);
    }
  }
  return found;
}

// The capability boundary is the table list — which tables a proposal may
// touch. Column sets are read live from PRAGMA so a new column on a facts
// table is patchable with zero code change.
const FACT_TABLES = new Set([
  "cards",
  "card_fees",
  "tags",
  "rates",
  "rate_tags",
  "terms",
  "rate_terms",
  "term_merchants",
  "aliases",
  "alias_tags",
  "alias_cards",
  "search_glosses",
]);

interface PragmaRow {
  name: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

async function specForTable(
  db: D1Database,
  table: string,
): Promise<TableSpec | null> {
  if (!FACT_TABLES.has(table)) return null;
  const { results } = await db
    .prepare(`PRAGMA table_info(${table})`)
    .all<PragmaRow>();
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
}

const patchStr = (v: Scalar | undefined): string | null =>
  typeof v === "string" ? v : null;

async function cardIdFromOwnedRow(
  db: D1Database,
  patch: Patch,
): Promise<string[]> {
  const fromSet = patchStr(patch.set?.card_id);
  if (fromSet) return [fromSet];
  const row = await db
    .prepare(`SELECT card_id FROM ${patch.table} WHERE id = ?`)
    .bind(patch.id)
    .first<{ card_id: string }>();
  return row ? [row.card_id] : [];
}

async function cardIdFromRateTag(
  db: D1Database,
  patch: Patch,
): Promise<string[]> {
  const rateId = patchStr(patch.key?.rate_id) ?? patchStr(patch.set?.rate_id);
  if (!rateId) return [];
  const row = await db
    .prepare("SELECT card_id FROM rates WHERE id = ?")
    .bind(rateId)
    .first<{ card_id: string }>();
  return row ? [row.card_id] : [];
}

function cardIdFromAliasCard(_db: D1Database, patch: Patch): Promise<string[]> {
  const cardId = patchStr(patch.key?.card_id) ?? patchStr(patch.set?.card_id);
  return Promise.resolve(cardId ? [cardId] : []);
}

// A tag's label is embedded in every card doc carrying a rate on it.
async function cardIdsOnTag(
  db: D1Database,
  patch: Patch,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      "SELECT DISTINCT r.card_id FROM rates r " +
        "JOIN rate_tags rt ON rt.rate_id = r.id WHERE rt.tag_id = ?",
    )
    .bind(patch.id)
    .all<{ card_id: string }>();
  return results.map((r) => r.card_id);
}

// ADR 0024: which cards does a patch's doc text touch? The card summary
// doc embeds the card row itself, its fee and waiver, its rate values on
// tag labels, and its alias_cards surfaces — so a patch on any of those
// tables marks the owning card(s). Lookups run while the patch batch is
// still unapplied, so deletes see their rows before they vanish.
const CARD_DOC_MARKS: Record<
  string,
  (db: D1Database, patch: Patch) => Promise<string[]>
> = {
  cards: (_db, patch) => Promise.resolve([patch.id]),
  card_fees: cardIdFromOwnedRow,
  rates: cardIdFromOwnedRow,
  rate_tags: cardIdFromRateTag,
  alias_cards: cardIdFromAliasCard,
  tags: cardIdsOnTag,
};

// A terms patch marks its own term doc; a cards patch can rename the
// card_name every one of its terms embeds, so it marks them all.
async function termIdsForPatch(
  db: D1Database,
  patch: Patch,
): Promise<string[]> {
  if (patch.table === "terms") return [patch.id];
  if (patch.table !== "cards") return [];
  const { results } = await db
    .prepare("SELECT id FROM terms WHERE card_id = ?")
    .bind(patch.id)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

// ADR 0015 + 0024: one patch can dirty both doc kinds — its own term(s)
// and whatever card docs embed the changed row.
async function markDirtyDocs(
  db: D1Database,
  patch: Patch,
  termIds: Set<string>,
  cardIds: Set<string>,
): Promise<void> {
  for (const termId of await termIdsForPatch(db, patch)) {
    termIds.add(termId);
  }
  for (const cardId of (await CARD_DOC_MARKS[patch.table]?.(db, patch)) ??
    []) {
    cardIds.add(cardId);
  }
}

// queued_at carries `iso#uuid`: two approvals of the same doc can share a
// millisecond timestamp, and the reconcile drains marks by exact value —
// a unique token keeps an in-flight re-mark safe.
function dirtyMarkStatements(
  db: D1Database,
  termIds: Set<string>,
  cardIds: Set<string>,
  now: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (const [kind, ids] of [
    ["term", termIds],
    ["card", cardIds],
  ] as const) {
    for (const docId of ids) {
      statements.push(
        db
          .prepare(
            "INSERT OR REPLACE INTO search_index_dirty (doc_kind, doc_id, queued_at) " +
              "VALUES (?, ?, ?)",
          )
          .bind(kind, docId, `${now}#${crypto.randomUUID()}`),
      );
    }
  }
  return statements;
}

type Failure = { ok: false; error: string; detail?: string };

const fail = (error: string, detail?: string): Failure => ({
  ok: false,
  error,
  detail,
});

function isScalar(v: unknown): v is Scalar {
  return v === null || typeof v === "string" || typeof v === "number";
}

function isScalarMap(v: unknown): v is Record<string, Scalar> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.values(v).every(isScalar)
  );
}

const BUSINESS_DATE_COLUMNS = new Set([
  "effective_from",
  "effective_to",
  "last_verified_at",
  "register_by",
]);

function businessDateErrors(patch: Patch): string[] {
  return Object.entries(patch.set ?? {}).flatMap(([column, value]) => {
    if (!BUSINESS_DATE_COLUMNS.has(column) || value === null) return [];
    return typeof value === "string" && isBusinessDate(value)
      ? []
      : [`${column} must be a YYYY-MM-DD Hong Kong business date`];
  });
}

const PATCH_OPS = new Set(["insert", "update", "delete"]);

const patchShapeOk = (p: Record<string, unknown>): boolean =>
  typeof p.op === "string" &&
  PATCH_OPS.has(p.op) &&
  typeof p.table === "string" &&
  typeof p.id === "string";

const scalarMapOrUndef = (
  v: unknown,
): v is Record<string, Scalar> | undefined =>
  v === undefined || isScalarMap(v);

export function parsePatch(raw: unknown): Patch | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as Record<string, unknown>;
  if (!patchShapeOk(p)) return null;
  if (!scalarMapOrUndef(p.key) || !scalarMapOrUndef(p.set)) return null;
  return p as unknown as Patch;
}

function singlePkKey(
  patch: Patch,
  col: string,
): Record<string, Scalar> | null {
  const key = patch.key ?? { [col]: patch.id };
  return key[col] === patch.id ? key : null;
}

function patchKey(patch: Patch, spec: TableSpec): Record<string, Scalar> | null {
  if (spec.pk.length === 1) return singlePkKey(patch, spec.pk[0]);
  if (!patch.key) return null;
  for (const col of spec.pk) {
    if (!(col in patch.key) || patch.key[col] === null) return null;
  }
  return patch.key;
}

const insertPkValue = (
  patch: Patch,
  spec: TableSpec,
  col: string,
): Scalar | undefined =>
  patch.set?.[col] ?? (spec.pk.length === 1 ? patch.id : undefined);

function insertTargetKey(
  patch: Patch,
  spec: TableSpec,
): Record<string, Scalar> | null {
  const key: Record<string, Scalar> = {};
  for (const col of spec.pk) {
    const v = insertPkValue(patch, spec, col);
    if (v === undefined || v === null) return null;
    key[col] = v;
  }
  return key;
}

function rowKey(patch: Patch, spec: TableSpec): Record<string, Scalar> | null {
  return patch.op === "insert"
    ? insertTargetKey(patch, spec)
    : patchKey(patch, spec);
}

async function insertConflictError(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  key: Record<string, Scalar>,
  token: string,
  inserted: Set<string>,
  deleted: Set<string>,
): Promise<string | null> {
  if (inserted.has(token)) {
    return `${patch.table} '${patch.id}' is inserted twice in this proposal`;
  }
  if (
    !deleted.has(token) &&
    (await fetchRowByKey(db, patch.table, spec, key))
  ) {
    return `insert into ${patch.table} '${patch.id}' conflicts with an existing row`;
  }
  return null;
}

async function lifecycleError(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  inserted: Set<string>,
  deleted: Set<string>,
): Promise<string | null> {
  const key = rowKey(patch, spec);
  if (!key) return null;
  const token = `${patch.table}|${pkTokenFor(spec, key)}`;
  if (patch.op === "delete") {
    deleted.add(token);
    inserted.delete(token);
    return null;
  }
  if (patch.op !== "insert") return null;
  const error = await insertConflictError(
    db,
    patch,
    spec,
    key,
    token,
    inserted,
    deleted,
  );
  inserted.add(token);
  deleted.delete(token);
  return error;
}

function insertPkDisagreesWithId(
  patch: Patch,
  spec: TableSpec,
): string | null {
  if (spec.pk.length !== 1 || !patch.set) return null;
  const pk = spec.pk[0];
  if (!(pk in patch.set) || patch.set[pk] === patch.id) return null;
  return `set.${pk} does not match id`;
}

function insertMergedSet(
  patch: Patch,
  spec: TableSpec,
): Record<string, Scalar> {
  const merged = { ...(patch.set ?? {}) };
  if (spec.pk.length === 1 && !(spec.pk[0] in merged)) {
    merged[spec.pk[0]] = patch.id;
  }
  return merged;
}

function nullRequiredErrors(
  set: Record<string, Scalar>,
  spec: TableSpec,
): string[] {
  return spec.required
    .filter((col) => col in set && set[col] === null)
    .map((col) => `'${col}' must not be null`);
}

function insertSetErrors(patch: Patch, spec: TableSpec): string[] {
  const merged = insertMergedSet(patch, spec);
  const pkMismatch = insertPkDisagreesWithId(patch, spec);
  const missing = spec.required
    .filter((col) => !(col in merged))
    .map((col) => `insert missing required '${col}'`);
  const unknown = Object.keys(patch.set ?? {})
    .filter((col) => !spec.columns.includes(col))
    .map((col) => `'${col}' is not a column of ${patch.table}`);
  return [
    ...(pkMismatch ? [pkMismatch] : []),
    ...missing,
    ...nullRequiredErrors(merged, spec),
    ...unknown,
  ];
}

function validateInsert(
  patch: Patch,
  spec: TableSpec,
  errors: string[],
): void {
  if (!patch.set || Object.keys(patch.set).length === 0) {
    errors.push("insert requires a non-empty set");
  } else {
    errors.push(...insertSetErrors(patch, spec));
  }
  if (patch.key && patchKey(patch, spec) === null) {
    errors.push("key does not match id");
  }
}

function updateSetErrors(patch: Patch, spec: TableSpec): string[] {
  const set = patch.set ?? {};
  const columnErrors = Object.keys(set).flatMap((col) => {
    if (spec.pk.includes(col)) return [`cannot update primary key '${col}'`];
    return spec.columns.includes(col)
      ? []
      : [`'${col}' is not a column of ${patch.table}`];
  });
  return [...columnErrors, ...nullRequiredErrors(set, spec)];
}

function validateUpdate(
  patch: Patch,
  spec: TableSpec,
  errors: string[],
): void {
  if (!patch.set || Object.keys(patch.set).length === 0) {
    errors.push("update requires a non-empty set");
  } else {
    errors.push(...updateSetErrors(patch, spec));
  }
  if (patchKey(patch, spec) === null) {
    errors.push(
      spec.pk.length > 1
        ? `update on ${patch.table} must name {${spec.pk.join(", ")}} to find the row`
        : "key does not match id",
    );
  }
}

function validateDelete(
  patch: Patch,
  spec: TableSpec,
  errors: string[],
): void {
  if (patch.set && Object.keys(patch.set).length > 0) {
    errors.push("delete must not carry set");
  }
  if (patchKey(patch, spec) === null) {
    errors.push(
      spec.pk.length > 1
        ? `delete on ${patch.table} must name {${spec.pk.join(", ")}} to find the row`
        : "key does not match id",
    );
  }
}

// ADR 0012's coverage invariant: NULL means unresearched, 0 is verified
// no-fee and must pair with not_applicable; a nonzero fee cannot claim the
// fee-is-0 policy. Keep it on the patch boundary too — apply-time DDL alone
// would let a pending proposal carry a row the owner can approve but D1
// cannot write.
const FEE_PAIRING_ERROR = "card_fees row violates fee_hkd/waiver_policy pairing";

type StagedCardFees = Map<string, Record<string, Scalar> | null>;

type StagedRows = Map<string, Map<string, Record<string, Scalar> | null>>;

function feePairingViolated(
  fee: Scalar | undefined,
  policy: Scalar | undefined,
): boolean {
  if (fee === null || fee === undefined) {
    return policy === "not_applicable";
  }
  if (typeof fee !== "number") return false;
  if (fee < 0) return true;
  return (fee === 0) !== (policy === "not_applicable");
}

function cardFeePairingError(row: Record<string, Scalar>): string | null {
  return feePairingViolated(row.fee_hkd, row.waiver_policy)
    ? FEE_PAIRING_ERROR
    : null;
}

function cardFeeInsertErrors(
  patch: Patch,
  spec: TableSpec,
  staged?: StagedCardFees,
): string[] {
  if (!patch.set) return [];
  const merged = insertMergedSet(patch, spec);
  staged?.set(patch.id, merged);
  const error = cardFeePairingError(merged);
  return error ? [error] : [];
}

async function resolveCardFeeRow(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  key: Record<string, Scalar>,
  staged?: StagedCardFees,
): Promise<Record<string, Scalar> | null> {
  if (staged?.has(patch.id)) return staged.get(patch.id) ?? null;
  return (await fetchRowByKey(db, patch.table, spec, key)) as Record<
    string,
    Scalar
  > | null;
}

async function cardFeeUpdateErrors(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedCardFees,
): Promise<string[]> {
  const key = patchKey(patch, spec);
  if (!key || !patch.set) return [];
  const old = await resolveCardFeeRow(db, patch, spec, key, staged);
  if (!old) return [`card_fees row '${patch.id}' not found`];
  const merged = { ...old, ...patch.set };
  staged?.set(patch.id, merged);
  const error = cardFeePairingError(merged);
  return error ? [error] : [];
}

function enumColumnErrors(
  set: Record<string, Scalar>,
  allowed: Map<string, string[]>,
): string[] {
  return [...allowed].flatMap(([column, values]) => {
    if (!(column in set) || set[column] === null) return [];
    return values.includes(String(set[column]))
      ? []
      : [
          `'${column}' must be one of ${values.map((v) => `'${v}'`).join(", ")}`,
        ];
  });
}

interface ForeignKeyRef {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
}

function fkRowMatches(
  row: Record<string, Scalar>,
  refs: ForeignKeyRef[],
  set: Record<string, Scalar>,
): boolean {
  return refs.every((ref) => row[ref.to ?? "id"] === set[ref.from]);
}

function stagedParentState(
  staged: StagedRows | undefined,
  table: string,
  refs: ForeignKeyRef[],
  set: Record<string, Scalar>,
): "present" | "absent" | "unknown" {
  const rows = staged?.get(table);
  if (!rows) return "unknown";
  const token = JSON.stringify(refs.map((ref) => String(set[ref.from])));
  if (rows.has(token)) return rows.get(token) === null ? "absent" : "present";
  const hit = [...rows.values()].some(
    (row) => row !== null && fkRowMatches(row, refs, set),
  );
  return hit ? "present" : "unknown";
}

async function fkListFor(
  db: D1Database,
  table: string,
): Promise<ForeignKeyRef[]> {
  try {
    const { results } = await db
      .prepare(`PRAGMA foreign_key_list(${table})`)
      .all<ForeignKeyRef>();
    return results;
  } catch (e) {
    // FTS shadow tables trip workerd's authorizer; they carry no foreign
    // keys, so an unreadable table contributes nothing.
    if (e instanceof Error && e.message.includes("SQLITE_AUTH")) return [];
    throw e;
  }
}

async function fkGroupsFor(
  db: D1Database,
  table: string,
): Promise<ForeignKeyRef[][]> {
  const groups = new Map<number, ForeignKeyRef[]>();
  for (const ref of await fkListFor(db, table)) {
    const group = groups.get(ref.id) ?? [];
    group.push(ref);
    groups.set(ref.id, group);
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => a.seq - b.seq),
  );
}

async function foreignKeyErrors(
  db: D1Database,
  table: string,
  set: Record<string, Scalar>,
  staged?: StagedRows,
): Promise<string[]> {
  const errors: string[] = [];
  for (const ordered of await fkGroupsFor(db, table)) {
    const error = await foreignKeyGroupError(db, ordered, set, staged);
    if (error) errors.push(error);
  }
  return errors;
}

async function fkReferentExists(
  db: D1Database,
  ordered: ForeignKeyRef[],
  set: Record<string, Scalar>,
  staged?: StagedRows,
): Promise<boolean> {
  const stagedState = stagedParentState(
    staged,
    ordered[0].table,
    ordered,
    set,
  );
  if (stagedState === "present") return true;
  if (stagedState === "absent") return false;
  const where = ordered
    .map((ref) => `${quoteSqlIdent(ref.to ?? "id")} = ?`)
    .join(" AND ");
  const parent = await db
    .prepare(
      `SELECT 1 AS ok FROM ${quoteSqlIdent(ordered[0].table)} WHERE ${where}`,
    )
    .bind(...ordered.map((ref) => set[ref.from]))
    .first<{ ok: number }>();
  return parent !== null;
}

async function foreignKeyGroupError(
  db: D1Database,
  ordered: ForeignKeyRef[],
  set: Record<string, Scalar>,
  staged?: StagedRows,
): Promise<string | null> {
  if (!ordered.every((ref) => ref.from in set)) return null;
  if (ordered.some((ref) => set[ref.from] === null)) return null;
  if (await fkReferentExists(db, ordered, set, staged)) return null;
  const named = ordered
    .map((ref) => `'${ref.from}' = '${String(set[ref.from])}'`)
    .join(", ");
  return `${named} does not reference ${ordered[0].table}`;
}

async function referencingFkGroups(
  db: D1Database,
  parentTable: string,
): Promise<Map<string, ForeignKeyRef[][]>> {
  const { results } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all<{ name: string }>();
  const out = new Map<string, ForeignKeyRef[][]>();
  for (const { name } of results) {
    const groups = (await fkGroupsFor(db, name)).filter(
      (group) => group[0].table === parentTable,
    );
    if (groups.length > 0) out.set(name, groups);
  }
  return out;
}

function childMatchesParent(
  row: Record<string, Scalar>,
  group: ForeignKeyRef[],
  parentRow: Record<string, Scalar>,
): boolean {
  return group.every(
    (ref) =>
      row[ref.from] !== null && row[ref.from] === parentRow[ref.to ?? "id"],
  );
}

// Staging tokens must be injective: a "|" join lets {a:"x", b:"y|z"} and
// {a:"x|y", b:"z"} collide, so one staged row could mask another. JSON
// encoding is self-delimiting; the String() coercion keeps the type
// normalization the old join relied on.
function pkTokenFor(spec: TableSpec, row: Record<string, Scalar>): string {
  return JSON.stringify(spec.pk.map((col) => String(row[col])));
}

function stagedChildReference(
  staged: StagedRows | undefined,
  childTable: string,
  group: ForeignKeyRef[],
  parentRow: Record<string, Scalar>,
): boolean {
  const rows = staged?.get(childTable);
  if (!rows) return false;
  return [...rows.values()].some(
    (row) => row !== null && childMatchesParent(row, group, parentRow),
  );
}

// A live child row is covered when an earlier patch deletes it, and is
// re-checked by its merged state when an earlier patch updates it — in both
// cases the staged scan owns the verdict, so only untouched rows count here.
async function liveChildReference(
  db: D1Database,
  childTable: string,
  group: ForeignKeyRef[],
  parentRow: Record<string, Scalar>,
  staged?: StagedRows,
): Promise<boolean> {
  const where = group
    .map((ref) => `${quoteSqlIdent(ref.from)} = ?`)
    .join(" AND ");
  const { results } = await db
    .prepare(`SELECT * FROM ${quoteSqlIdent(childTable)} WHERE ${where}`)
    .bind(...group.map((ref) => parentRow[ref.to ?? "id"]))
    .all<Record<string, Scalar>>();
  if (results.length === 0) return false;
  const childSpec = await specForTable(db, childTable);
  if (!childSpec) return true;
  const stagedRows = staged?.get(childTable);
  return results.some(
    (row) => stagedRows?.get(pkTokenFor(childSpec, row)) === undefined,
  );
}

async function childReferenceSurvives(
  db: D1Database,
  childTable: string,
  groups: ForeignKeyRef[][],
  parentRow: Record<string, Scalar>,
  staged?: StagedRows,
): Promise<boolean> {
  for (const group of groups) {
    if (stagedChildReference(staged, childTable, group, parentRow)) return true;
    if (await liveChildReference(db, childTable, group, parentRow, staged)) {
      return true;
    }
  }
  return false;
}

async function deleteTargetRow(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedRows,
): Promise<Record<string, Scalar> | null> {
  const key = patchKey(patch, spec);
  if (!key) return null;
  const stagedRow = stagedRowFor(staged, patch.table, spec, key);
  if (stagedRow === null) return null;
  return (
    stagedRow ??
    ((await fetchRowByKey(db, patch.table, spec, key)) as Record<
      string,
      Scalar
    > | null)
  );
}

async function deleteReferenceErrors(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedRows,
): Promise<string[]> {
  const row = await deleteTargetRow(db, patch, spec, staged);
  if (!row) return [];
  const errors: string[] = [];
  for (const [childTable, groups] of await referencingFkGroups(
    db,
    patch.table,
  )) {
    if (await childReferenceSurvives(db, childTable, groups, row, staged)) {
      errors.push(
        `'${childTable}' rows still reference ${patch.table} '${patch.id}'`,
      );
    }
  }
  return errors;
}

const POSITIVE_NUMBER_ERROR = (column: string) =>
  `'${column}' must be a number greater than 0`;
const FEE_HKD_ERROR =
  "'fee_hkd' must be null or a number greater than or equal to 0";
const WINDOW_ORDER_ERROR = "effective_from must be on or before effective_to";
const PRIORITY_INTEGER_ERROR = "'priority' must be an integer";
const PRIORITY_GROUP_ERROR =
  "priority and exclusive_group must both be set or both be empty";
const RATE_UNIT_ERROR =
  "'unit' must be 'percent' for a rebate, or a points unit for points";

function isStoredNumber(value: Scalar | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function positiveNumberError(
  column: string,
  value: Scalar | undefined,
): string | null {
  if (value === undefined) return null;
  return isStoredNumber(value) && value > 0 ? null : POSITIVE_NUMBER_ERROR(column);
}

const POINTS_UNITS = ["points_per_hkd", "hkd_per_mile", "hkd_per_point"];

function rateUnitError(row: Record<string, Scalar>): string | null {
  if (row.kind === "rebate_percent") {
    return row.unit === "percent" ? null : RATE_UNIT_ERROR;
  }
  if (row.kind === "points") {
    return POINTS_UNITS.includes(String(row.unit)) ? null : RATE_UNIT_ERROR;
  }
  return null;
}

function priorityIntegerError(row: Record<string, Scalar>): string | null {
  if (!("priority" in row) || row.priority === null) return null;
  return Number.isInteger(row.priority) ? null : PRIORITY_INTEGER_ERROR;
}

const nullish = (v: Scalar | undefined): v is null | undefined =>
  v === null || v === undefined;

function priorityPairingError(row: Record<string, Scalar>): string | null {
  if (!("priority" in row) && !("exclusive_group" in row)) return null;
  const group = row.exclusive_group;
  const priorityEmpty = nullish(row.priority);
  const groupEmpty = nullish(group) || group === "";
  return priorityEmpty === groupEmpty ? null : PRIORITY_GROUP_ERROR;
}

function rateValueErrors(row: Record<string, Scalar>): string[] {
  return [
    positiveNumberError("value", row.value),
    rateUnitError(row),
    priorityIntegerError(row),
    priorityPairingError(row),
  ].filter((e): e is string => e !== null);
}

function windowOrderError(row: Record<string, Scalar>): string | null {
  const from = row.effective_from;
  const to = row.effective_to;
  if (typeof from !== "string" || typeof to !== "string") return null;
  return from <= to ? null : WINDOW_ORDER_ERROR;
}

function feeHkdError(row: Record<string, Scalar>): string | null {
  if (!("fee_hkd" in row) || row.fee_hkd === null) return null;
  return isStoredNumber(row.fee_hkd) && row.fee_hkd >= 0 ? null : FEE_HKD_ERROR;
}

function cardFeeValueErrors(row: Record<string, Scalar>): string[] {
  const fee = feeHkdError(row);
  return fee ? [fee] : [];
}

const TABLE_VALUE_CHECKS: Record<
  string,
  (row: Record<string, Scalar>) => string[]
> = {
  rates: rateValueErrors,
  card_fees: cardFeeValueErrors,
};

const WINDOW_ORDERED_TABLES = new Set(["rates", "terms", "card_fees"]);

function valueCheckErrors(
  table: string,
  row: Record<string, Scalar>,
): string[] {
  const errors = TABLE_VALUE_CHECKS[table]?.(row) ?? [];
  if (!WINDOW_ORDERED_TABLES.has(table)) return errors;
  const order = windowOrderError(row);
  return order ? [...errors, order] : errors;
}

function stageRow(
  staged: StagedRows | undefined,
  patch: Patch,
  spec: TableSpec,
  row: Record<string, Scalar> | null,
): void {
  if (!staged) return;
  const key = rowKey(patch, spec);
  if (!key) return;
  const token = pkTokenFor(spec, key);
  const rows = staged.get(patch.table) ?? new Map();
  rows.set(token, row);
  staged.set(patch.table, rows);
}

async function constraintRow(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedRows,
): Promise<Record<string, Scalar> | null> {
  if (patch.op === "insert") return insertMergedSet(patch, spec);
  return mergedUpdateRow(db, patch, spec, staged);
}

async function tableEnumChecks(
  db: D1Database,
  table: string,
): Promise<Map<string, string[]>> {
  const ddl = await db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
    )
    .bind(table)
    .first<{ sql: string }>();
  return enumChecksFor(ddl?.sql ?? "");
}

async function constraintErrors(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedRows,
): Promise<string[]> {
  if (patch.op === "delete") {
    const referenceErrors = await deleteReferenceErrors(db, patch, spec, staged);
    stageRow(staged, patch, spec, null);
    return referenceErrors;
  }
  if (!patch.set) return [];
  const row = await constraintRow(db, patch, spec, staged);
  if (!row) return [];
  stageRow(staged, patch, spec, row);
  const enums = await tableEnumChecks(db, patch.table);
  return [
    ...enumColumnErrors(row, enums),
    ...valueCheckErrors(patch.table, row),
    ...(await foreignKeyErrors(db, patch.table, row, staged)),
  ];
}

function stagedRowFor(
  staged: StagedRows | undefined,
  table: string,
  spec: TableSpec,
  key: Record<string, Scalar>,
): Record<string, Scalar> | null | undefined {
  const token = pkTokenFor(spec, key);
  return staged?.get(table)?.get(token);
}

async function mergedUpdateRow(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedRows,
): Promise<Record<string, Scalar> | null> {
  const key = patchKey(patch, spec);
  if (!key) return null;
  const stagedRow = stagedRowFor(staged, patch.table, spec, key);
  if (stagedRow === null) return null;
  const old =
    stagedRow ??
    ((await fetchRowByKey(db, patch.table, spec, key)) as Record<
      string,
      Scalar
    > | null);
  if (!old) return null;
  return { ...old, ...patch.set };
}

async function cardFeePatchErrors(
  db: D1Database,
  patch: Patch,
  spec: TableSpec,
  staged?: StagedCardFees,
): Promise<string[]> {
  if (patch.table !== "card_fees") return [];
  if (patch.op === "delete") {
    staged?.set(patch.id, null);
    return [];
  }
  return patch.op === "insert"
    ? cardFeeInsertErrors(patch, spec, staged)
    : cardFeeUpdateErrors(db, patch, spec, staged);
}

const PATCH_SHAPE_VALIDATORS: Record<
  Patch["op"],
  (patch: Patch, spec: TableSpec, errors: string[]) => void
> = {
  insert: validateInsert,
  update: validateUpdate,
  delete: validateDelete,
};

export async function validatePatch(
  db: D1Database,
  raw: unknown,
  stagedCardFees?: StagedCardFees,
  stagedRows?: StagedRows,
): Promise<string[]> {
  const patch = parsePatch(raw);
  if (!patch) return ["malformed patch: need {op, table, id, key?, set?}"];

  const spec = await specForTable(db, patch.table);
  if (!spec) return [`'${patch.table}' is outside the patchable facts whitelist`];

  const errors: string[] = [];
  PATCH_SHAPE_VALIDATORS[patch.op](patch, spec, errors);
  errors.push(...businessDateErrors(patch));
  errors.push(...(await cardFeePatchErrors(db, patch, spec, stagedCardFees)));
  if (errors.length === 0) {
    errors.push(...(await constraintErrors(db, patch, spec, stagedRows)));
  }
  return errors;
}

interface ProposalInput {
  summary?: string;
  evidence_url?: string;
  excerpt?: string;
  patches?: unknown[];
}

const PROPOSAL_MAX = {
  url: 2048,
  summary: 500,
  excerpt: 4000,
  patches: 50,
  pending: 100,
};

function proposalSizeError(
  summary: string,
  evidenceUrl: string,
  excerpt: string | undefined,
): string | null {
  if (summary.length > PROPOSAL_MAX.summary) return "summary too long";
  if (excerpt !== undefined && excerpt.length > PROPOSAL_MAX.excerpt) {
    return "excerpt too long";
  }
  if (evidenceUrl.length > PROPOSAL_MAX.url || !isHttpUrl(evidenceUrl)) {
    return "evidence_url must be an http(s) URL of at most 2048 chars";
  }
  return null;
}

function proposalBoundsError(input: ProposalInput): string | null {
  if (!input.summary || !input.evidence_url)
    return "summary and evidence_url are required";
  return proposalSizeError(input.summary, input.evidence_url, input.excerpt);
}

async function pendingQueueFull(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'`)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= PROPOSAL_MAX.pending;
}

function proposalInputError(input: ProposalInput): Failure | null {
  const bounds = proposalBoundsError(input);
  if (bounds) return fail("invalid_proposal", bounds);
  if (!Array.isArray(input.patches) || input.patches.length === 0) {
    return fail("invalid_proposal", "patches must be a non-empty array");
  }
  if (input.patches.length > PROPOSAL_MAX.patches) {
    return fail(
      "invalid_proposal",
      `patches must be at most ${PROPOSAL_MAX.patches} ops`,
    );
  }
  return null;
}

async function patchErrorsOne(
  db: D1Database,
  raw: unknown,
  i: number,
  stagedCardFees: StagedCardFees,
  inserted: Set<string>,
  deleted: Set<string>,
  stagedRows: StagedRows,
): Promise<string[]> {
  const errors = (
    await validatePatch(db, raw, stagedCardFees, stagedRows)
  ).map(
    (e) => `patch[${i}]: ${e}`,
  );
  const patch = parsePatch(raw);
  const spec = patch ? await specForTable(db, patch.table) : null;
  if (!patch || !spec) return errors;
  const lifecycle = await lifecycleError(db, patch, spec, inserted, deleted);
  if (lifecycle) errors.push(`patch[${i}]: ${lifecycle}`);
  return errors;
}

async function patchErrors(
  db: D1Database,
  patches: unknown[] | undefined,
): Promise<string[]> {
  const allErrors: string[] = [];
  const stagedCardFees: StagedCardFees = new Map();
  const stagedRows: StagedRows = new Map();
  const inserted = new Set<string>();
  const deleted = new Set<string>();
  for (const [i, raw] of (patches ?? []).entries()) {
    allErrors.push(
      ...(await patchErrorsOne(
        db,
        raw,
        i,
        stagedCardFees,
        inserted,
        deleted,
        stagedRows,
      )),
    );
  }
  return allErrors;
}

export const MAINTAINER_IDENTITY = "maintainer";

function proposeOk(proposal_id: string, deduplicated: boolean, status: string) {
  return { ok: true as const, proposal_id, deduplicated, status };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonicalJson(
            (value as Record<string, unknown>)[k],
          )}`,
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function proposalFingerprint(
  input: ProposalInput & { proposed_by: string },
): Promise<string> {
  const preimage = canonicalJson({
    proposed_by: input.proposed_by,
    summary: input.summary,
    evidence_url: input.evidence_url,
    excerpt: input.excerpt ?? null,
    patches: input.patches,
  });
  return sha256Hex(preimage);
}

async function inflightByFingerprint(
  db: D1Database,
  fp: string,
): Promise<{ id: string; status: string } | null> {
  return await db
    .prepare(
      `SELECT id, status FROM proposals WHERE dedup_key = ? ` +
        `AND status IN ('pending', 'approved')`,
    )
    .bind(fp)
    .first<{ id: string; status: string }>();
}

async function latestFingerprintHolder(
  db: D1Database,
  fp: string,
): Promise<{ id: string; status: string } | null> {
  return await db
    .prepare(
      `SELECT id, status FROM proposals WHERE dedup_key = ? ` +
        `ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1`,
    )
    .bind(fp)
    .first<{ id: string; status: string }>();
}

export async function proposeChange(db: D1Database, input: ProposalInput) {
  const badInput = proposalInputError(input);
  if (badInput) return badInput;

  const fp = await proposalFingerprint({
    ...input,
    proposed_by: MAINTAINER_IDENTITY,
  });
  const existing = await inflightByFingerprint(db, fp);
  if (existing) {
    return proposeOk(existing.id, true, existing.status);
  }

  if (await pendingQueueFull(db)) {
    return fail("invalid_proposal", "pending queue is full — wait for review");
  }
  const allErrors = await patchErrors(db, input.patches);
  if (allErrors.length > 0) {
    return fail("invalid_patch", allErrors.join("; "));
  }

  return insertProposal(db, input, fp);
}

async function insertProposal(
  db: D1Database,
  input: ProposalInput,
  fp: string,
) {
  const id = `prop_${crypto.randomUUID()}`;
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO proposals (id, proposed_by, summary, ` +
        `evidence_url, excerpt, patches, status, created_at, dedup_key) ` +
        `VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(
      id,
      MAINTAINER_IDENTITY,
      input.summary,
      input.evidence_url,
      input.excerpt ?? null,
      JSON.stringify(input.patches),
      new Date().toISOString(),
      fp,
    )
    .run();

  if (res.meta.changes === 0) {
    return adoptWinningTwin(db, fp);
  }
  return proposeOk(id, false, "pending");
}

async function adoptWinningTwin(db: D1Database, fp: string) {
  const winner = await latestFingerprintHolder(db, fp);
  if (!winner) {
    throw new Error("proposal insert ignored without a dedup match");
  }
  return proposeOk(winner.id, true, winner.status);
}

async function pendingStatusPrecheck(
  db: D1Database,
  id: string,
  owner?: string,
): Promise<Failure | null> {
  const row = await db
    .prepare(`SELECT status, proposed_by FROM proposals WHERE id = ?`)
    .bind(id)
    .first<{ status: string; proposed_by: string }>();
  if (!row || (owner !== undefined && row.proposed_by !== owner)) {
    return fail("not_found", `proposal:${id}`);
  }
  if (row.status !== "pending") {
    return fail("already_decided", `proposal:${id} is ${row.status}`);
  }
  return null;
}

async function proposalContentError(
  db: D1Database,
  input: ProposalInput,
): Promise<Failure | null> {
  const badInput = proposalInputError(input);
  if (badInput) return badInput;
  const allErrors = await patchErrors(db, input.patches);
  return allErrors.length > 0
    ? fail("invalid_patch", allErrors.join("; "))
    : null;
}

export async function amendProposal(
  db: D1Database,
  id: string,
  input: ProposalInput,
  owner?: string,
) {
  const gate = await pendingStatusPrecheck(db, id, owner);
  if (gate) return gate;
  const bad = await proposalContentError(db, input);
  if (bad) return bad;

  const fp = await proposalFingerprint({
    ...input,
    proposed_by: MAINTAINER_IDENTITY,
  });
  let res;
  try {
    res = await db
      .prepare(
        `UPDATE proposals SET summary = ?, evidence_url = ?, excerpt = ?, ` +
          `patches = ?, dedup_key = ? WHERE id = ? AND status = 'pending'`,
      )
      .bind(
        input.summary,
        input.evidence_url,
        input.excerpt ?? null,
        JSON.stringify(input.patches),
        fp,
        id,
      )
      .run();
  } catch (e) {
    return amendCollision(db, id, fp, e);
  }
  if (res.meta.changes === 0) {
    return fail("already_decided", `proposal:${id} is no longer pending`);
  }
  return { ok: true as const };
}

async function amendCollision(
  db: D1Database,
  id: string,
  fp: string,
  e: unknown,
): Promise<Failure> {
  const other = await latestFingerprintHolder(db, fp);
  const inFlight =
    other && (other.status === "pending" || other.status === "approved");
  if (inFlight && other.id !== id) {
    return fail(
      "invalid_proposal",
      `identical to in-flight proposal:${other.id}`,
    );
  }
  throw e;
}

async function rejectPendingProposal(
  db: D1Database,
  id: string,
  decidedBy: string,
  note: string,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE proposals SET status = 'rejected', decided_at = ?, ` +
        `decided_by = ?, decision_note = ? ` +
        `WHERE id = ? AND status = 'pending'`,
    )
    .bind(new Date().toISOString(), decidedBy, note, id)
    .run();
  return res.meta.changes > 0;
}

const noteError = (note?: string): Failure | null =>
  note !== undefined && note.length > PROPOSAL_MAX.summary
    ? fail("invalid_proposal", "note too long")
    : null;

export async function withdrawProposal(
  db: D1Database,
  id: string,
  input: { note?: string } = {},
  owner?: string,
) {
  const gate = await pendingStatusPrecheck(db, id, owner);
  if (gate) return gate;
  const bad = noteError(input.note);
  if (bad) return bad;
  const done = await rejectPendingProposal(
    db,
    id,
    MAINTAINER_IDENTITY,
    input.note ?? "withdrawn",
  );
  return done
    ? { ok: true as const, status: "rejected" }
    : fail("already_decided", `proposal:${id} is no longer pending`);
}

export async function listReports(
  db: D1Database,
  input: {
    limit?: number;
    offset?: number;
    cursor?: { before: string; beforeId: string };
  },
) {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);
  const count = await db
    .prepare(`SELECT COUNT(*) AS n FROM reports`)
    .first<{ n: number }>();
  const keyset = input.cursor
    ? {
        where: `WHERE reported_at < ? OR (reported_at = ? AND id < ?) `,
        binds: [
          input.cursor.before,
          input.cursor.before,
          input.cursor.beforeId,
        ],
      }
    : { where: ``, binds: [] as string[] };
  const { results } = await db
    .prepare(
      `SELECT id, target_kind, target_id, field, claimed_value, ` +
        `evidence_url, note, reported_at FROM reports ` +
        keyset.where +
        `ORDER BY reported_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .bind(...keyset.binds, limit, offset)
    .all();
  return { ok: true as const, total: count?.n ?? 0, reports: results };
}

export async function listProposals(
  db: D1Database,
  input: { status?: string; proposed_by?: string; limit?: number },
) {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const clauses: string[] = [];
  const binds: string[] = [];
  if (input.status) {
    clauses.push("status = ?");
    binds.push(input.status);
  }
  if (input.proposed_by) {
    clauses.push("proposed_by = ?");
    binds.push(input.proposed_by);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")} ` : "";
  const rows = await db
    .prepare(
      `SELECT id, proposed_by, summary, evidence_url, status, ` +
        `created_at, decided_at, decided_by, decision_note, ` +
        `json_array_length(patches) AS patch_count ` +
        `FROM proposals ${where}` +
        `ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .bind(...binds, limit)
    .all();
  return { ok: true as const, proposals: rows.results };
}

// validatePatch whitelists every identifier before apply, but quote anyway
// so a future call path that skips validation fails closed — a bogus `set`
// key becomes one inert quoted identifier instead of injectable SQL.
export function quoteSqlIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function pkWhere(spec: TableSpec): string {
  return spec.pk.map((col) => `${quoteSqlIdent(col)} = ?`).join(" AND ");
}

function pkParams(spec: TableSpec, key: Record<string, Scalar>): Scalar[] {
  return spec.pk.map((col) => key[col]);
}

function fetchRowByKey(
  db: D1Database,
  table: string,
  spec: TableSpec,
  key: Record<string, Scalar>,
) {
  return db
    .prepare(`SELECT * FROM ${table} WHERE ${pkWhere(spec)}`)
    .bind(...pkParams(spec, key))
    .first();
}

// For update/delete `old` is the row being changed; for insert it is the row
// the insert would collide with, so the portal diff shows the conflict.
async function oldRowFor(db: D1Database, patch: Patch) {
  const spec = await specForTable(db, patch.table);
  if (!spec) return null;
  const key = rowKey(patch, spec);
  if (!key) return null;
  return fetchRowByKey(db, patch.table, spec, key);
}

export async function getProposal(
  db: D1Database,
  id: string,
  owner?: string,
) {
  const row = await db
    .prepare(`SELECT * FROM proposals WHERE id = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row || (owner !== undefined && row.proposed_by !== owner)) {
    return fail("not_found", `proposal:${id}`);
  }

  type PatchView = (Patch | { op: string; table: string; id: string }) & {
    old: unknown;
    raw?: unknown;
  };
  const rawPatches = JSON.parse(String(row.patches)) as unknown[];
  const patches: PatchView[] = await Promise.all(
    rawPatches.map(async (raw) => {
      const patch = parsePatch(raw);
      if (!patch) {
        return { op: "malformed", table: "", id: "", raw, old: null };
      }
      return { ...patch, old: await oldRowFor(db, patch) };
    }),
  );

  return {
    ok: true as const,
    proposal: { ...row, patches },
  };
}

export function patchStatements(
  patch: Patch,
  spec: TableSpec,
): { sql: string; params: Scalar[] }[] {

  if (patch.op === "insert") {
    const set = insertMergedSet(patch, spec);
    const cols = Object.keys(set).sort();
    return [
      {
        sql:
          `INSERT INTO ${quoteSqlIdent(patch.table)} ` +
          `(${cols.map(quoteSqlIdent).join(", ")}) ` +
          `VALUES (${cols.map(() => "?").join(", ")})`,
        params: cols.map((c) => set[c]),
      },
    ];
  }

  const key = patchKey(patch, spec);
  if (!key) return [];
  const where = pkWhere(spec);
  const keyParams = pkParams(spec, key);

  if (patch.op === "update") {
    const set = patch.set ?? {};
    const cols = Object.keys(set).sort();
    return [
      {
        sql:
          `UPDATE ${quoteSqlIdent(patch.table)} SET ` +
          `${cols.map((c) => `${quoteSqlIdent(c)} = ?`).join(", ")} ` +
          `WHERE ${where}`,
        params: [...cols.map((c) => set[c]), ...keyParams],
      },
    ];
  }

  return [
    {
      sql: `DELETE FROM ${quoteSqlIdent(patch.table)} WHERE ${where}`,
      params: keyParams,
    },
  ];
}

// eslint-disable-next-line complexity -- sequential patch-apply state machine: ordered insert/delete preflight, then one batch
export async function decideProposal(
  db: D1Database,
  id: string,
  input: { decision: "approve" | "reject"; decided_by: string; note?: string },
) {
  const row = await db
    .prepare(`SELECT status, patches FROM proposals WHERE id = ?`)
    .bind(id)
    .first<{ status: string; patches: string }>();
  if (!row) return fail("not_found", `proposal:${id}`);
  // model-checked: .agents/skills/verify-proposal-lifecycle (#130)
  if (row.status !== "pending") {
    return fail("already_decided", `proposal:${id} is ${row.status}`);
  }

  const nowInstant = new Date();
  const now = nowInstant.toISOString();
  const businessDate = businessDateFromInstant(nowInstant);

  if (input.decision === "reject") {
    if (!input.note) {
      return fail("note_required", "rejecting requires a decision note");
    }
    const res = await db
      .prepare(
        `UPDATE proposals SET status = 'rejected', decided_at = ?, ` +
          `decided_by = ?, decision_note = ? ` +
          `WHERE id = ? AND status = 'pending'`,
      )
      .bind(now, input.decided_by, input.note, id)
      .run();
    if (res.meta.changes === 0) {
      return fail("already_decided", `proposal:${id} is no longer pending`);
    }
    return { ok: true as const, status: "rejected" };
  }

  // approve — claim before applying: 'pending' -> 'approved' is one
  // conditional UPDATE, an atomic compare-and-set. A second approver or a
  // reject matches zero rows and exits already_decided instead of
  // re-applying patches or overwriting a decision already made.
  const rawPatches = JSON.parse(row.patches) as unknown[];
  const claim = await db
    .prepare(
      `UPDATE proposals SET status = 'approved', decided_at = ?, ` +
        `decided_by = ?, decision_note = ? ` +
        `WHERE id = ? AND status = 'pending'`,
    )
    .bind(now, input.decided_by, input.note ?? null, id)
    .run();
  if (claim.meta.changes === 0) {
    return fail("already_decided", `proposal:${id} is no longer pending`);
  }

  // Releasing a claim is best-effort: if the database cannot take the
  // write the row stays 'approved' — the decision stands, the batch did
  // not land, and the held claim is visible to the owner instead of a
  // facts/audit split.
  const releaseClaim = () =>
    db
      .prepare(
        `UPDATE proposals SET status = 'pending', decided_at = NULL, ` +
          `decided_by = NULL, decision_note = NULL ` +
          `WHERE id = ? AND status = 'approved'`,
      )
      .bind(id)
      .run()
      .then(() => undefined)
      // audit-allow(ERR-01): the caller reports the real failure —
      // invalid_patch, apply_failed, or a rethrow — release is cleanup,
      // not the operation being reported on.
      // audit-allow(ERR-03): best-effort cleanup; a failed release is the
      // wedged-claim case above, and the log line is the alert channel.
      .catch((e) => {
        console.error(`proposal ${id}: claim release failed`, e);
      });

  // Re-validate after the claim, against the newest facts: another
  // proposal may have applied while this one waited to be decided.
  // Then apply every patch in one batch so a failed statement rolls the
  // whole proposal back. Inserts are pre-flighted in
  // patch order so a collision names the row instead of surfacing a raw
  // SQLITE_CONSTRAINT dump; a delete earlier in the same proposal clears the
  // way (delete-then-insert stays legal). A throw that is neither an
  // invalid patch nor a failed batch still owes the queue its proposal
  // back — release and let it propagate.
  const statements: { sql: string; params: Scalar[] }[] = [];
  const inserted = new Set<string>();
  const deleted = new Set<string>();
  const stagedCardFees: StagedCardFees = new Map();
  const stagedRows: StagedRows = new Map();
  // ADR 0015 + 0024: patches that can change an embedded document queue
  // the affected doc ids — a terms patch marks its own term; a cards
  // patch can rename the card_name every one of its terms embeds, so it
  // marks them all; and anything entering the card summary doc (the card
  // itself, its fees, rates, rate-tag links, card aliases, or a tag's
  // label) marks the card doc. Marks land in the same batch, so they
  // exist iff the facts do.
  const dirtyTermIds = new Set<string>();
  const dirtyCardIds = new Set<string>();
  const prepared: D1PreparedStatement[] = [];
  try {
    for (const [i, raw] of rawPatches.entries()) {
      const errors = await validatePatch(db, raw, stagedCardFees, stagedRows);
      const patch = parsePatch(raw);
      const spec = patch ? await specForTable(db, patch.table) : null;
      if (errors.length > 0 || !patch || !spec) {
        await releaseClaim();
        return fail("invalid_patch", `patch[${i}]: ${errors.join("; ")}`);
      }
      const lifecycle = await lifecycleError(db, patch, spec, inserted, deleted);
      if (lifecycle) {
        await releaseClaim();
        return fail("invalid_patch", `patch[${i}]: ${lifecycle}`);
      }
      await markDirtyDocs(db, patch, dirtyTermIds, dirtyCardIds);
      statements.push(...patchStatements(patch, spec));
    }

    prepared.push(
      ...statements.map(({ sql, params }) => {
        const stmt = db.prepare(sql);
        return params.length ? stmt.bind(...params) : stmt;
      }),
    );
    prepared.push(
      ...dirtyMarkStatements(db, dirtyTermIds, dirtyCardIds, now),
    );
    prepared.push(
      db
        .prepare(`UPDATE proposals SET status = 'applied' WHERE id = ?`)
        .bind(id),
    );
  } catch (e) {
    await releaseClaim();
    throw e;
  }

  try {
    await db.batch(prepared);
  } catch (e) {
    await releaseClaim();
    return fail("apply_failed", e instanceof Error ? e.message : String(e));
  }
  await rebuildDerivedState(db, businessDate, `proposal ${id}`);
  return { ok: true as const, status: "applied" };
}

// ADR 0015 + 0026: every derived table refreshes here, unconditionally —
// a cards rename or a gate-column edit can rewire doc text and family
// membership as surely as a terms patch. Runs post-apply and on each
// reconcile tick (the tick is what catches passive expiry — a date
// rolling past effective_to writes nothing). Best-effort per table: a
// failed rebuild logs and leaves the stale rows for the next run.
export async function rebuildDerivedState(
  db: D1Database,
  asOf: string,
  tag: string,
): Promise<void> {
  await rebuildTermsFts(db).then(
    (r) =>
      console.log(
        `${tag}: terms_fts rebuild: ${r.rows} rows` +
          (r.skipped ? " (unchanged — skipped)" : ""),
      ),
    (e) => console.error(`${tag}: terms_fts rebuild failed`, e),
  );
  await rebuildClauseFamilies(db, asOf).then(
    (n) => console.log(`${tag}: clause_family rebuild: ${n} rows`),
    (e) => console.error(`${tag}: clause_family rebuild failed`, e),
  );
}
