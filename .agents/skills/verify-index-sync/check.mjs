import { readFileSync } from "node:fs";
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

// A match counts only when no `//` precedes it on its line and it does not
// sit inside a /* */ span. `//` inside a string can sit inside a match, so
// this looks at the line prefix before the match, never at the match itself.
function codeMatches(source, regex) {
  const g = regex.global
    ? regex
    : new RegExp(regex.source, regex.flags + "g");
  const blockSpans = [...source.matchAll(/\/\*[\s\S]*?\*\//g)];
  return [...source.matchAll(g)].filter((m) => {
    const lineStart = source.lastIndexOf("\n", m.index) + 1;
    if (source.slice(lineStart, m.index).includes("//")) return false;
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
  const next = source.indexOf("\nexport ", start + 1);
  const nextFn = source.indexOf("\nfunction ", start + 1);
  const cuts = [next, nextFn].filter((n) => n !== -1);
  const end = cuts.length ? Math.min(...cuts) : source.length;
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
  /SELECT\s+([\s\S]*?)\s+FROM\s+search_index_dirty/g,
)[0];
if (
  !select ||
  !/\bdoc_kind\b/.test(select[1]) ||
  !/\bdoc_id\b/.test(select[1]) ||
  !/\bqueued_at\b/.test(select[1])
) {
  console.error(
    "the dirty SELECT does not read doc_kind, doc_id, and queued_at — " +
      "the spec's snap has nothing to copy. Re-read reconcileSearchIndex " +
      "before moving the sync commit.",
  );
  process.exit(2);
}

// The statement is split across concatenated string literals
// ("DELETE FROM ..." + "WHERE ..."), so match the SQL with the quotes
// and the + spliced out.
const sql = reconcile.replace(/"\s*\+\s*"/g, "");
const deleteMatches = codeMatches(
  sql,
  /DELETE\s+FROM\s+search_index_dirty\s+WHERE\s+([^"]+)/g,
);
if (deleteMatches.length === 0) {
  console.error(
    "no DELETE FROM search_index_dirty found in reconcileSearchIndex — " +
      "a shape no spec models",
  );
  process.exit(2);
}
function whereShape(where) {
  where = where.replace(/--[^\n]*/g, "");
  const kind = /\bdoc_kind\b/.test(where);
  const id = /\bdoc_id\b/.test(where);
  const queued = /\bqueued_at\b/.test(where);
  if (kind && id && queued) return "triple";
  if (id && !queued) return "by-id";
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

// The DELETE binds the snapshotted row's own fields — one identifier, also
// the map callback's parameter, so a row re-read inside the loop does not
// count. The .bind searched is the first after the DELETE, so the dirty
// SELECT's own .bind cannot steal the match.
const binds = codeMatches(sql, /\.bind\(([^)]*)\)/g).filter(
  (m) => m.index > deleteMatches[0].index + deleteMatches[0][0].length,
);
const bindArgs = binds.length ? binds[0][1] : "";
const bindFields = ["doc_kind", "doc_id", "queued_at"].filter((f) =>
  new RegExp(`\\b\\w+\\.${f}\\b`).test(bindArgs),
);
const rowRef = /(\w+)\.(?:doc_kind|doc_id|queued_at)\b/.exec(bindArgs)?.[1];
const bindsOneRow =
  rowRef !== undefined &&
  bindFields.every((f) =>
    new RegExp(`\\b${rowRef}\\.${f}\\b`).test(bindArgs),
  ) &&
  new RegExp(`\\(\\s*${rowRef}\\s*\\)\\s*=>|\\b${rowRef}\\s*=>`).test(sql);
if (drainShape === "triple" && !(bindFields.length === 3 && bindsOneRow)) {
  console.error(
    "the drain WHERE names the triple but .bind does not pass the " +
      "snapshotted row's doc_kind, doc_id, and queued_at — re-read " +
      "reconcileSearchIndex before moving the sync commit",
  );
  process.exit(2);
}
if (drainShape === "by-id" && !(bindFields.includes("doc_id") && bindsOneRow)) {
  console.error(
    "the drain WHERE names doc_id but .bind does not pass the snapshotted " +
      "row's doc_id — re-read reconcileSearchIndex before moving the sync commit",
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
if (
  !codeMatches(
    marker,
    /INSERT OR REPLACE INTO search_index_dirty\s*\(\s*doc_kind\s*,\s*doc_id\s*,\s*queued_at\s*\)/g,
  ).length
) {
  console.error(
    "dirtyMarkStatements does not INSERT OR REPLACE into " +
      "search_index_dirty (doc_kind, doc_id, queued_at) — the spec models " +
      "one row per doc, and a different insert is a different table",
  );
  process.exit(2);
}
// Two marks landing in the same millisecond must still compare unequal,
// or even the exact-tuple drain deletes the replacement. The epoch
// abstraction stands on this.
if (!codeMatches(marker, /crypto\.randomUUID\(\)/g).length) {
  console.error(
    "dirtyMarkStatements stamps queued_at without crypto.randomUUID() — " +
      "the epoch assumption became false",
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
  /prepared\.push\([\s\S]*?dirtyMarkStatements\([\s\S]*?\)[\s\S]*?\)/g,
)[0];
const batch = codeMatches(decide, /await\s+db\.batch\(\s*prepared\s*\)/g)[0];
const batches = codeMatches(decide, /await\s+db\.batch\(/g);
if (!preparedPush || !batch || preparedPush.index > batch.index || batches.length !== 1) {
  console.error(
    "dirtyMarkStatements is not pushed into the single prepared array " +
      "that decideProposal's db.batch consumes — the spec models the mark " +
      "landing atomically with the facts",
  );
  process.exit(2);
}

// Which docs get marked: a fact table dropped from CARD_DOC_MARKS leaves
// no mark for the reconcile to classify, and termIdsForPatch is what marks
// term docs. Neither spec models a patch that marks nothing.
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
  !markedTables.every((t) => new RegExp(`\\b${t}\\s*:`).test(cardDocMarks[1]))
) {
  console.error(
    "CARD_DOC_MARKS no longer covers every fact table — an apply on the " +
      "missing table writes facts with no mark for the reconcile",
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
  !codeMatches(termIdsBody, /patch\.table === "terms"/g).length ||
  !codeMatches(termIdsBody, /patch\.table !== "cards"/g).length
) {
  console.error(
    "termIdsForPatch no longer dispatches on both the terms and cards " +
      "tables — a patch on one of them would mark no term doc",
  );
  process.exit(2);
}

// A mark that lands apart from the facts it describes is a writer no spec
// models. The table may be named only inside dirtyMarkStatements.
const outsideMarker =
  maintain.slice(0, markerRange.start) + maintain.slice(markerRange.end);
if (codeMatches(outsideMarker, /\bsearch_index_dirty\b/g).length > 0) {
  console.error(
    "search_index_dirty is named outside dirtyMarkStatements — a mark " +
      "landing separately from the facts it describes is a writer no spec " +
      "models. Re-read it before moving the sync commit.",
  );
  process.exit(2);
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

// The invariant a finding comes from names the harm in the code's terms.
// Converged has no finding: it holds in the proven spec and its failure
// there is drift, not a harm the regression is predicted to show.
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
      : "the drain's DELETE matches no row; the re-mark survives";
  if ((next.marks ?? {})[d] !== (prev.marks ?? {})[d]) {
    const present = (next.live ?? {})[d] === "TRUE" ? "leaves the doc in D1" : "deletes the doc from D1";
    return `apply batch commits: ${present} and INSERT OR REPLACE stamps a fresh mark`;
  }
  if ((next.live ?? {})[d] !== (prev.live ?? {})[d])
    return "an unmarked write changes the doc in D1; the sweep is its only floor";
  return "state changes";
}

const spelling =
  drainShape === "triple"
    ? "WHERE doc_kind = ? AND doc_id = ? AND queued_at = ?"
    : bindFields.includes("doc_kind")
      ? "WHERE doc_kind = ? AND doc_id = ?"
      : "WHERE doc_id = ?";

console.log(`source: ${syncPath}`);
console.log(`dirty SELECT reads doc_kind, doc_id, queued_at: true`);
console.log(`drain: ${spelling}`);
console.log(`drain binds the snapshotted row: ${bindFields.join(", ")}`);
console.log(
  "INSERT OR REPLACE in the apply batch; queued_at stamped with crypto.randomUUID()",
);
console.log("PRIMARY KEY (doc_kind, doc_id)");
console.log("search_index_dirty named only inside dirtyMarkStatements");

if (drainShape === "triple") {
  // The code reads as the proven shape. A violation means the spec has
  // drifted from the function, or the function has a harm the shape does
  // not express — either way the check cannot certify the sync commit.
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

// A drain that matches on doc_id and not queued_at deletes the row the
// snapshot did not read. The model must produce exactly the two findings
// that shape predicts. Converged fails too — wherever the quiescent index
// does not match D1 — and that failure is expected, not drift.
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
