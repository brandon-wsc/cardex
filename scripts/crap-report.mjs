#!/usr/bin/env node
// CRAP (Change Risk Anti-Patterns) per function:
//   crap = comp^2 * (1 - cov)^3 + comp
// comp = cyclomatic complexity measured by ESLint's `complexity` rule with
// max:0 so every function reports; cov = statement coverage inside the
// function body from vitest's istanbul coverage-final.json.
//
// This is NOT a repo-wide coverage gate — TESTING.md rejects that. It is a
// ranked list of where complex code is under-tested; --max sets the
// per-function fail threshold (30 is the customary CRAP line).
//
// usage: node scripts/crap-report.mjs [--max 30] [--top 15]
// needs: packages/mcp-worker/coverage/coverage-final.json
//        (run `pnpm --dir packages/mcp-worker coverage` first — `pnpm crap` does both)

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

const SRC = "packages/mcp-worker/src";
const COV_PATH = "packages/mcp-worker/coverage/coverage-final.json";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? dflt : Number(process.argv[i + 1]);
};
const MAX = arg("--max", 30);
const TOP = arg("--top", 15);

if (!existsSync(COV_PATH)) {
  console.error(`missing ${COV_PATH} — run \`pnpm --dir packages/mcp-worker coverage\` first`);
  process.exit(2);
}
const cov = JSON.parse(readFileSync(COV_PATH, "utf8"));

// coverage lookups keyed by absolute file path
const inside = (pos, range) =>
  (pos.line > range.start.line ||
    (pos.line === range.start.line && pos.col >= range.start.col)) &&
  (pos.line < range.end.line || (pos.line === range.end.line && pos.col <= (range.end.col ?? Infinity)));

const fileCov = new Map();
for (const [path, data] of Object.entries(cov)) {
  const fns = Object.entries(data.fnMap).map(([id, fn]) => ({
    name: fn.name ?? "(anonymous)",
    decl: fn.decl,
    loc: fn.loc,
    hits: data.f[id] ?? 0,
  }));
  const stmts = Object.entries(data.statementMap).map(([id, loc]) => ({
    loc,
    hits: data.s[id] ?? 0,
  }));
  fileCov.set(resolve(path), { fns, stmts });
}

// per-function statement coverage: fraction of statements inside the
// function body with hits > 0; empty bodies count as covered.
const funcCoverage = ({ fns, stmts }, line, col) => {
  // eslint reports the `function`/`async` keyword, istanbul decl reports
  // the name — same line, so take the nearest declaration column.
  let best = null;
  for (const fn of fns) {
    if (fn.decl.start.line !== line) continue;
    if (!best || Math.abs(fn.decl.start.col - col) < Math.abs(best.decl.start.col - col)) best = fn;
  }
  if (!best) best = fns.find((fn) => inside({ line, col }, fn.loc)) ?? null;
  if (!best) return null;
  const body = stmts.filter((s) => inside(s.loc.start, best.loc));
  const covered = body.filter((s) => s.hits > 0).length;
  return { name: best.name, cov: body.length ? covered / body.length : 1 };
};

const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [
    { ignores: ["**/*.test.ts", "**/dist/**"] },
    {
      files: ["**/*.ts"],
      languageOptions: { parser: tseslint.parser },
      rules: { complexity: ["warn", { max: 0, variant: "modified" }] },
    },
  ],
});

const rows = [];
let unmatched = 0;
for (const result of await eslint.lintFiles([`${SRC}/**/*.ts`])) {
  const fc = fileCov.get(resolve(result.filePath));
  for (const m of result.messages) {
    const comp = Number(m.message.match(/has a complexity of (\d+)/)?.[1]);
    if (!Number.isFinite(comp)) continue;
    const hit = fc ? funcCoverage(fc, m.line, m.column - 1) : null;
    if (!hit) { unmatched++; continue; }
    const crap = comp * comp * (1 - hit.cov) ** 3 + comp;
    rows.push({ file: result.filePath, line: m.line, name: hit.name, comp, cov: hit.cov, crap });
  }
}

rows.sort((a, b) => b.crap - a.crap);
const rel = (p) => p.replace(`${process.cwd()}/`, "");
console.log(`\nCRAP report — ${rows.length} functions, threshold ${MAX} (istanbul cov inside fn body)\n`);
for (const r of rows.slice(0, TOP)) {
  const mark = r.crap > MAX ? "!" : " ";
  console.log(
    `${mark} ${r.crap.toFixed(1).padStart(7)}  comp ${String(r.comp).padStart(2)}  cov ${(r.cov * 100).toFixed(0).padStart(3)}%  ${rel(r.file)}:${r.line}  ${r.name}`,
  );
}
if (unmatched) console.log(`\n(${unmatched} eslint functions had no coverage entry — excluded)`);

const over = rows.filter((r) => r.crap > MAX);
if (over.length) {
  console.log(`\n${over.length} function(s) over CRAP ${MAX}`);
  process.exit(1);
}
console.log("\nall functions under threshold");
