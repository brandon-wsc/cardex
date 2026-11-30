import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { initSync, check_spec_with_cfg } from "tla-checker";

const require = createRequire(import.meta.url);
const wasmPath = fileURLToPath(
  new URL("./tla_checker_bg.wasm", pathToFileURL(require.resolve("tla-checker"))),
);
initSync({ module: readFileSync(wasmPath) });

const skillDir = fileURLToPath(new URL(".", import.meta.url));
const workerSrc = fileURLToPath(
  new URL("../../../packages/mcp-worker/src/", import.meta.url),
);
const syncPath = `${workerSrc}term-index-sync.ts`;
const maintainPath = `${workerSrc}maintain.ts`;
const migrationPath = fileURLToPath(
  new URL(
    "../../../packages/mcp-worker/migrations/0010_search_index_dirty.sql",
    import.meta.url,
  ),
);
const specPath = `${skillDir}IndexSync.tla`;
const drainByIdPath = `${skillDir}IndexSyncDrainById.tla`;

// Same-length copy with string/template literals blanked, so `//` or `/*`
// inside a literal can neither mask a real comment nor fake one.
function blankStrings(source) {
  return source.replace(
    /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g,
    (s) => s.replace(/[^\n]/g, " "),
  );
}

function codeMatches(source, regex) {
  const g = regex.global
    ? regex
    : new RegExp(regex.source, regex.flags + "g");
  const blanked = blankStrings(source);
  const blockSpans = [...blanked.matchAll(/\/\*[\s\S]*?\*\//g)];
  return [...source.matchAll(g)].filter((m) => {
    const lineStart = source.lastIndexOf("\n", m.index) + 1;
    if (blanked.slice(lineStart, m.index).includes("//")) return false;
    return !blockSpans.some(
      (s) => m.index >= s.index && m.index < s.index + s[0].length,
    );
  });
}

function sliceFunction(source, name) {
  const decl = codeMatches(
    source,
    new RegExp(
      `^\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`,
      "gm",
    ),
  )[0];
  if (!decl) return null;
  const start = decl.index;
  const nextDecl = codeMatches(
    source,
    /^(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type)\s/gm,
  ).filter((m) => m.index > start)[0];
  const end = nextDecl ? nextDecl.index : source.length;
  return { start, end };
}

const syncSource = readFileSync(syncPath, "utf8");
const reconcileRange = sliceFunction(syncSource, "reconcileSearchIndex");
if (!reconcileRange) {
  console.error(`reconcileSearchIndex not found in ${syncPath}`);
  process.exit(2);
}
const reconcile = syncSource.slice(reconcileRange.start, reconcileRange.end);

const select = codeMatches(
  reconcile,
  /SELECT\s+([\w\s,]+?)\s+FROM\s+search_index_dirty\s*["'`]/g,
)[0];
if (
  !select ||
  !/\bdoc_kind\b/.test(select[1]) ||
  !/\bdoc_id\b/.test(select[1]) ||
  !/\bqueued_at\b/.test(select[1])
) {
  console.error(
    "the dirty SELECT does not read doc_kind, doc_id, and queued_at from " +
      "the whole table — a WHERE or LIMIT tail leaves marks the spec's " +
      "snap never copies. Re-read reconcileSearchIndex before moving the " +
      "sync commit.",
  );
  process.exit(2);
}

// The DELETE spans concatenated string literals in the source — join them
// before matching.
const joined = reconcile.replace(/"\s*\+\s*"/g, "");
const deleteMatches = codeMatches(
  joined,
  /DELETE\s+FROM\s+search_index_dirty\s+WHERE\s+([^"]+)/g,
);
if (deleteMatches.length === 0) {
  console.error(
    "no DELETE FROM search_index_dirty found in reconcileSearchIndex — " +
      "a shape no spec models",
  );
  process.exit(2);
}
function whereNorm(where) {
  return where.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
}
function whereShape(where) {
  const norm = whereNorm(where);
  if (norm === "doc_kind = ? AND doc_id = ? AND queued_at = ?") return "triple";
  if (norm === "doc_id = ?" || norm === "doc_kind = ? AND doc_id = ?")
    return "by-id";
  return "unmodeled";
}
const shapes = deleteMatches.map((m) => whereShape(m[1]));
if (new Set(shapes).size !== 1 || shapes[0] === "unmodeled") {
  console.error(
    `the drain WHERE is a shape no spec models (${shapes.join(", ")}) — ` +
      "re-read reconcileSearchIndex before moving the sync commit",
  );
  process.exit(2);
}
const drainShape = shapes[0];

// Each DELETE's own .bind must pass the snapshotted row's fields in the
// WHERE's column order — a reordered or extra arg drains nothing, and a
// row re-SELECTed inside the loop is a different shape even when it
// spells the same fields.
const allBinds = codeMatches(joined, /\.bind\(([^)]*)\)/g);
const mapParam = codeMatches(joined, /\.map\(\s*\(\s*(\w+)\s*\)\s*=>/g)
  .filter((m) => m.index < deleteMatches[0].index)
  .at(-1)?.[1];
const bindsSnapshotRow = deleteMatches.every((dm) => {
  const bind = allBinds.find((m) => m.index > dm.index + dm[0].length);
  const args = bind?.[1].trim() ?? "";
  const rowRef = /^(\w+)\./.exec(args)?.[1];
  const cols = whereNorm(dm[1])
    .split(" AND ")
    .map((c) => /(\w+) = \?/.exec(c)?.[1]);
  return (
    rowRef === mapParam &&
    cols.every(Boolean) &&
    args === cols.map((c) => `${rowRef}.${c}`).join(", ")
  );
});
if (
  !bindsSnapshotRow ||
  !codeMatches(joined, /chunk\(dirtyRows,/g).length ||
  !codeMatches(syncSource, /D1_DELETE_BATCH\s*=\s*33\b/g).length
) {
  console.error(
    "a drain DELETE's .bind does not pass the snapshotted row's fields in " +
      "the WHERE's column order — re-read reconcileSearchIndex before " +
      "moving the sync commit",
  );
  process.exit(2);
}

// The model's DeleteGone and Sweep actions must describe real calls, and
// they must run before the drain — a drain-first order loses the mark the
// deletes would have needed.
const dirtyRowsBind = codeMatches(joined, /\{\s*results:\s*dirtyRows\s*\}/g)[0];
const deleteByIds = codeMatches(joined, /deleteByIds\(/g)[0];
const getByIds = codeMatches(joined, /getByIds\(/g)[0];
const upsert = codeMatches(joined, /upsert\(/g)[0];
if (
  !dirtyRowsBind ||
  !codeMatches(joined, /dirtyRows\.filter\([\s\S]{0,200}?live\[/g).length ||
  !codeMatches(joined, /chunk\(\s*gone\.map/g).length ||
  !codeMatches(joined, /deleteByIds\(\s*batch\s*\)/g).length ||
  !deleteByIds ||
  !getByIds ||
  !upsert ||
  !(
    deleteByIds.index < upsert.index &&
    upsert.index < deleteMatches[0].index &&
    getByIds.index < deleteMatches[0].index
  )
) {
  console.error(
    "the deleteByIds/getByIds/upsert calls the model's DeleteGone and " +
      "Sweep actions describe are missing, reordered past the drain, or " +
      "no longer fed by the mark-minus-live gone set — re-read " +
      "reconcileSearchIndex before moving the sync commit",
  );
  process.exit(2);
}

const maintain = readFileSync(maintainPath, "utf8");
const markerRange = sliceFunction(maintain, "dirtyMarkStatements");
if (!markerRange) {
  console.error(`dirtyMarkStatements not found in ${maintainPath}`);
  process.exit(2);
}
const marker = maintain.slice(markerRange.start, markerRange.end);
const markerJoined = marker.replace(/"\s*\+\s*"/g, "");
if (
  !codeMatches(
    markerJoined,
    /INSERT OR REPLACE INTO search_index_dirty\s*\(\s*doc_kind\s*,\s*doc_id\s*,\s*queued_at\s*\)\s*VALUES\s*\(\s*\?\s*,\s*\?\s*,\s*\?\s*\)/g,
  ).length
) {
  console.error(
    "dirtyMarkStatements does not INSERT OR REPLACE into " +
      "search_index_dirty (doc_kind, doc_id, queued_at) VALUES (?, ?, ?) " +
      "— the spec models one row per doc, and a different insert is a " +
      "different table",
  );
  process.exit(2);
}
if (
  !codeMatches(
    marker,
    /\.bind\(\s*\w+\s*,\s*\w+\s*,\s*`\$\{now\}#\$\{crypto\.randomUUID\(\)\}`\s*\)/g,
  ).length
) {
  console.error(
    "dirtyMarkStatements does not stamp the third bind (queued_at) with " +
      "`${now}#${crypto.randomUUID()}` — the epoch assumption became false",
  );
  process.exit(2);
}

const decideRange = sliceFunction(maintain, "decideProposal");
if (!decideRange) {
  console.error(`decideProposal not found in ${maintainPath}`);
  process.exit(2);
}
const decide = maintain.slice(decideRange.start, decideRange.end);
const preparedPush = codeMatches(
  decide,
  /prepared\.push\([^)]*dirtyMarkStatements\(db,\s*(\w+)\s*,\s*(\w+)\s*,\s*now\)(?!\.)/g,
)[0];
const markCall = codeMatches(
  decide,
  /await\s+markDirtyDocs\(db,\s*patch,\s*(\w+)\s*,\s*(\w+)\)/g,
)[0];
const batch = codeMatches(decide, /await\s+db\.batch\(\s*prepared\s*\)/g)[0];
const batches = codeMatches(decide, /db\.batch\(/g);
if (
  !markCall ||
  !preparedPush ||
  markCall.index > preparedPush.index ||
  !batch ||
  preparedPush.index > batch.index ||
  batches.length !== 1 ||
  markCall[1] !== preparedPush[1] ||
  markCall[2] !== preparedPush[2]
) {
  console.error(
    "dirtyMarkStatements is not pushed into the single prepared array " +
      "that decideProposal's db.batch consumes — the spec models the mark " +
      "landing atomically with the facts",
  );
  process.exit(2);
}

const cardDocMarks = codeMatches(
  maintain,
  /CARD_DOC_MARKS[\s\S]*?=\s*\{([\s\S]*?)\};/g,
)[0];
const markedTables = [
  "cards",
  "card_fees",
  "rates",
  "rate_tags",
  "alias_cards",
  "tags",
];
if (
  !cardDocMarks ||
  !codeMatches(
    cardDocMarks[1],
    /\bcards\s*:\s*\(_db,\s*patch\)\s*=>\s*Promise\.resolve\(\[patch\.id\]\)/g,
  ).length ||
  !markedTables
    .filter((t) => t !== "cards")
    .every((t) => new RegExp(`\\b${t}\\s*:\\s*\\w`).test(cardDocMarks[1]))
) {
  console.error(
    "CARD_DOC_MARKS no longer maps every fact table to a doc-marking " +
      "handler — an apply on the missing table writes facts with no mark",
  );
  process.exit(2);
}
const termIdsRange = sliceFunction(maintain, "termIdsForPatch");
if (!termIdsRange) {
  console.error(`termIdsForPatch not found in ${maintainPath}`);
  process.exit(2);
}
const termIdsBody = maintain.slice(termIdsRange.start, termIdsRange.end);
if (
  !codeMatches(termIdsBody, /patch\.table === "terms"\)\s*return \[patch\.id\]/g)
    .length ||
  !codeMatches(termIdsBody, /patch\.table !== "cards"/g).length
) {
  console.error(
    "termIdsForPatch no longer marks the patched term and every term of " +
      "a patched card — a patch on one of them would mark no term doc",
  );
  process.exit(2);
}
const markDocsRange = sliceFunction(maintain, "markDirtyDocs");
if (!markDocsRange) {
  console.error(`markDirtyDocs not found in ${maintainPath}`);
  process.exit(2);
}
const markDocsBody = maintain.slice(markDocsRange.start, markDocsRange.end);
if (
  !codeMatches(markDocsBody, /termIdsForPatch\(/g).length ||
  !codeMatches(markDocsBody, /CARD_DOC_MARKS\[/g).length ||
  !codeMatches(markDocsBody, /termIds\.add\(/g).length ||
  !codeMatches(markDocsBody, /cardIds\.add\(/g).length
) {
  console.error(
    "markDirtyDocs no longer feeds both termIdsForPatch and CARD_DOC_MARKS " +
      "into the term and card id sets — a patch can mark nothing",
  );
  process.exit(2);
}

// The table may be named only inside dirtyMarkStatements and
// reconcileSearchIndex — anywhere else in src/ is a writer or reader no
// spec models.
for (const file of readdirSync(workerSrc, { recursive: true })) {
  if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
  const src = readFileSync(`${workerSrc}${file}`, "utf8");
  const allowed =
    file === "maintain.ts"
      ? [markerRange]
      : file === "term-index-sync.ts"
        ? [reconcileRange]
        : [];
  const stray = codeMatches(src, /\bsearch_index_dirty\b/g).filter(
    (m) => !allowed.some((r) => m.index >= r.start && m.index < r.end),
  );
  if (stray.length > 0) {
    console.error(
      `${file} names search_index_dirty outside ${allowed.length ? "its known region" : "any known region"} — ` +
        "a mark landing separately from the facts it describes is a " +
        "writer no spec models. Re-read it before moving the sync commit.",
    );
    process.exit(2);
  }
}

const migration = readFileSync(migrationPath, "utf8")
  .replace(/--[^\n]*/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");
if (!/PRIMARY KEY\s*\(\s*doc_kind\s*,\s*doc_id\s*\)/.test(migration)) {
  console.error(
    "0010_search_index_dirty.sql no longer declares PRIMARY KEY " +
      "(doc_kind, doc_id) — the mark representation changed and the spec " +
      "has to be re-read before the sync commit moves",
  );
  process.exit(2);
}

const migrationsDir = migrationPath.slice(
  0,
  migrationPath.lastIndexOf("/") + 1,
);
for (const file of readdirSync(migrationsDir)) {
  const path = `${migrationsDir}${file}`;
  if (!file.endsWith(".sql") || path === migrationPath) continue;
  const sql = readFileSync(path, "utf8")
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  if (/\bsearch_index_dirty\b/.test(sql)) {
    console.error(
      `${file} names search_index_dirty — a migration after 0010 may ` +
        "alter the schema the spec models. Re-read it before moving the " +
        "sync commit.",
    );
    process.exit(2);
  }
}

// Converged is absent on purpose — its failure is drift, not a harm the
// regression predicts.
const FINDING_OF = {
  MarkNotLost: "remark-wiped",
  DeleteObserved: "orphan-vector",
};

const constants = JSON.stringify({
  Docs: ["d1"],
  Kinds: ["term"],
  Appliers: ["a1", "a2"],
  MaxRuns: 1,
  MaxGen: 3,
  MaxMarks: 1,
});
const MAX_STATES = 1_000_000;
const MAX_DEPTH = 200;
const docIds = JSON.parse(constants).Docs;

function check(specFile, invariants) {
  const spec = readFileSync(specFile, "utf8");
  const cfg = `INIT Init\nNEXT Next\nINVARIANTS ${invariants.join(" ")}`;
  const result = JSON.parse(
    check_spec_with_cfg(spec, cfg, constants, MAX_STATES, MAX_DEPTH, true, false),
  );
  if (result.error_type && result.error_type !== "InvariantViolation") {
    console.error(`checker error on ${specFile}: ${result.error_message}`);
    process.exit(2);
  }
  return result;
}

function parseState(text) {
  const vars = {};
  for (const m of text.matchAll(/(\w+)\s*=\s*\[([^\]]*)\]/g)) {
    const entries = {};
    for (const e of m[2].matchAll(/(\w+)\s*\|->\s*("[^"]*"|[-\w]+)/g))
      entries[e[1]] = e[2].replace(/"/g, "");
    vars[m[1]] = entries;
  }
  for (const m of text.matchAll(/^\s*(pc|nextGen)\s*=\s*("[^"]*"|\d+)/gm))
    vars[m[1]] = m[2].replace(/"/g, "");
  return vars;
}

// tla-checker returns the trace as one string per entry, with all states
// inside it — split on the "State N" markers to get one block per state.
function traceStates(trace) {
  const blocks = (trace ?? [])
    .flatMap((t) => t.split(/(?=^State \d+)/m))
    .filter((b) => b.trim() !== "");
  return blocks.map(parseState);
}

function describeStep(prev, next) {
  const d = docIds[0];
  if (prev.pc === "idle" && next.pc === "reading")
    return "reconcile SELECTs search_index_dirty";
  if (prev.pc === "reading" && next.pc === "snapshotted")
    return "reconcile reads the live docs from D1";
  if (prev.pc === "snapshotted" && next.pc === "deleted")
    return next.index[d] !== prev.index[d]
      ? "deleteByIds removes the vector of the doc the snapshot saw gone"
      : "deleteByIds finds nothing gone in the snapshot";
  if (prev.pc === "deleted" && next.pc === "swept")
    return next.index[d] !== prev.index[d]
      ? "the sweep upserts the doc the snapshot saw live"
      : "the sweep upserts nothing for this doc";
  if (prev.pc === "swept" && next.pc === "idle")
    return next.marks[d] !== prev.marks[d]
      ? "the drain deletes the dirty row"
      : prev.marks[d] === "none"
        ? "the drain runs its DELETE; no mark was there to keep"
        : "the drain's DELETE matches no row; the re-mark survives";
  if ((next.marks ?? {})[d] !== (prev.marks ?? {})[d]) {
    const present = (next.live ?? {})[d] === "TRUE" ? "leaves the doc in D1" : "deletes the doc from D1";
    return `apply batch commits: ${present} and INSERT OR REPLACE stamps a fresh mark`;
  }
  if ((next.live ?? {})[d] !== (prev.live ?? {})[d])
    return "an unmarked write changes the doc in D1; the sweep is its only floor";
  return "state changes";
}

const spelling = `WHERE ${whereNorm(deleteMatches[0][1])}`;

console.log(`source: ${syncPath}`);
console.log(`dirty SELECT reads doc_kind, doc_id, queued_at: true`);
console.log(`drain: ${spelling}`);
console.log(`drain binds the snapshotted row: ${whereNorm(deleteMatches[0][1]).split(" AND ").map((c) => /(\w+) = \?/.exec(c)?.[1]).join(", ")}`);
console.log(
  "INSERT OR REPLACE in the apply batch; queued_at stamped with crypto.randomUUID()",
);
console.log("PRIMARY KEY (doc_kind, doc_id)");
console.log(
  "search_index_dirty named only inside dirtyMarkStatements and reconcileSearchIndex",
);

if (drainShape === "triple") {
  const proven = check(specPath, [...Object.keys(FINDING_OF), "Converged"]);
  if (proven.success) {
    console.log("result: pass");
    process.exit(0);
  }
  console.log("the exact-tuple drain did not make the properties hold:");
  const states = traceStates(proven.trace);
  states
    .slice(1)
    .forEach((s, i) => console.log(`${i + 1}. ${describeStep(states[i], s)}`));
  console.log("result: fail");
  process.exit(1);
}

// The by-id drain must produce exactly the predicted findings; Converged
// must also fail, on a trace ending quiescent with the index off D1.
const findings = new Map();
for (const invariant of Object.keys(FINDING_OF)) {
  const r = check(drainByIdPath, [invariant]);
  if (r.success) continue;
  const states = traceStates(r.trace);
  findings.set(
    FINDING_OF[invariant],
    states.slice(1).map((s, i) => describeStep(states[i], s)),
  );
}
const converged = check(drainByIdPath, ["Converged"]);

const expected = new Set(Object.values(FINDING_OF));
const produced = new Set(findings.keys());
const missing = [...expected].filter((f) => !produced.has(f));
if (missing.length > 0 || converged.success) {
  console.error(
    missing.length > 0
      ? `expected finding(s) not produced by the model: ${missing.join(", ")}`
      : "Converged held under the by-id drain — the model no longer shows the orphan at quiescence",
  );
  console.error(
    "the spec may no longer describe reconcileSearchIndex — re-read it and re-sync",
  );
  process.exit(2);
}

for (const kind of produced) {
  console.log(`finding ${kind}`);
  findings.get(kind).forEach((s, i) => console.log(`${i + 1}. ${s}`));
}
console.log(
  "Converged also fails under the by-id drain — on the remark-wiped " +
    "trace and on any trace that ends quiescent with the index out of " +
    "step with D1. It is not a third finding and not spec drift.",
);
console.log("result: fail");
process.exit(1);
