#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../docs/adr", import.meta.url));

const METADATA = /^(?:- )?\*\*(Status|Supersedes|Amends|Promotes|Updated):\*\*/;
const SUPERSESSION = /\b(superseded|supersedes|superseding|amended by|replaced by|obsoleted)\b/i;

function scanLine(f, i, line) {
  if (METADATA.test(line)) {
    return `${f}:${i + 1} metadata line — no Status/Supersedes/Amends/Promotes fields: ${line.trim()}`;
  }
  if (SUPERSESSION.test(line)) {
    return `${f}:${i + 1} supersession wording — fold the dropped approach into the replacing ADR: ${line.trim().slice(0, 80)}`;
  }
  return null;
}

const PLANTED = [
  "- **Status:** Accepted — promoted by [0032](0032-search-discovery-stable.md)",
  "**Status:** Accepted",
  "- **Supersedes:** [0002](0002-maintenance-surface.md)",
  "- **Amends:** [ADR 0011](0011-decimal-scoring.md) §5",
  "- **Updated:** 2026-11-21",
  "Decision 7 is superseded by 0015.",
  "§3 amended by 0039.",
  "The old arm was replaced by the fused order.",
  "The PIN mechanism was obsoleted in 0039.",
  "Adding any of these needs a superseding ADR.",
];
const CLEAN = [
  "## Decision",
  "- **Date:** 2026-11-01",
  "ADR 0002 owns the write path.",
  "The family definition is a gated similarity cluster.",
  "Exact-glyph subsets replace `@fontsource`.",
];

function selftest() {
  const misses = [];
  for (const line of PLANTED)
    if (!scanLine("planted.md", 1, line)) misses.push(`did not catch: ${line}`);
  for (const line of CLEAN)
    if (scanLine("planted.md", 1, line)) misses.push(`false positive on: ${line}`);
  return misses;
}

const misses = selftest();
if (misses.length) {
  console.error(`adr-scan selftest FAILED — ${misses.length} rule(s) drifted:`);
  for (const m of misses) console.error(`  ${m}`);
  process.exit(1);
}

const problems = [];
for (const f of readdirSync(DIR).filter((x) => x.endsWith(".md")).sort()) {
  readFileSync(join(DIR, f), "utf8").split("\n").forEach((line, i) => {
    const p = scanLine(f, i + 1, line);
    if (p) problems.push(p);
  });
}

if (problems.length) {
  console.error(`adr-scan: docs/adr/ must hold active decisions only — format rules in docs/adr/README.md — ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("adr-scan: docs/adr is active-only — no status fields, no supersession language");
