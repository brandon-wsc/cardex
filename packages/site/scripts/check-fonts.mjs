import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FONT_CSS_RELATIVE_PATH, FONT_DIR_RELATIVE_PATH, FONT_MATRIX, MANIFEST_RELATIVE_PATH, glyphUniverse, siteRoot } from "./font-glyphs.mjs";

const manifestPath = join(siteRoot, MANIFEST_RELATIVE_PATH);

if (!existsSync(manifestPath)) {
  console.error(`font-glyphs.json missing — run \`pnpm --dir packages/site fonts:build\``);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (typeof manifest.glyphs !== "string" || !Array.isArray(manifest.fonts)) {
  console.error(`font-glyphs.json is malformed — regenerate with \`pnpm --dir packages/site fonts:build\``);
  process.exit(1);
}

const problems = [];

const have = new Set([...manifest.glyphs]);
const missing = glyphUniverse().filter((g) => !have.has(g));
if (missing.length > 0) {
  problems.push(`font subsets are missing ${missing.length} glyph(s) used in site sources: ${missing.join("")}`);
}

const matrixPairs = new Set(FONT_MATRIX.flatMap(({ family, weights }) => weights.map((w) => `${family}@${w}`)));
const manifestPairs = new Set(manifest.fonts.map((f) => `${f.family}@${f.weight}`));
for (const pair of new Set([...matrixPairs, ...manifestPairs])) {
  if (!matrixPairs.has(pair)) problems.push(`manifest has ${pair} but FONT_MATRIX does not — regeneration or hand-edit out of sync`);
  if (!manifestPairs.has(pair)) problems.push(`FONT_MATRIX has ${pair} but manifest does not — regeneration or hand-edit out of sync`);
}

for (const f of manifest.fonts) {
  if (!existsSync(join(siteRoot, FONT_DIR_RELATIVE_PATH, f.file))) problems.push(`missing font file: src/styles/fonts/${f.file}`);
}

const fontDir = join(siteRoot, FONT_DIR_RELATIVE_PATH);
if (existsSync(fontDir)) {
  const listed = new Set(manifest.fonts.map((f) => f.file));
  for (const orphan of readdirSync(fontDir).filter((f) => f.endsWith(".woff2") && !listed.has(f))) {
    problems.push(`orphan font file not in the manifest: src/styles/fonts/${orphan}`);
  }
}

const cssPath = join(siteRoot, FONT_CSS_RELATIVE_PATH);
if (!existsSync(cssPath)) {
  problems.push("missing src/styles/fonts.generated.css");
} else {
  const cssUrls = new Set([...readFileSync(cssPath, "utf8").matchAll(/url\("\.\/fonts\/([^"]+)"\)/g)].map((m) => m[1]));
  const manifestFiles = new Set(manifest.fonts.map((f) => f.file));
  for (const file of new Set([...cssUrls, ...manifestFiles])) {
    if (!cssUrls.has(file)) problems.push(`manifest lists ${file} but fonts.generated.css does not reference it`);
    if (!manifestFiles.has(file)) problems.push(`fonts.generated.css references ${file} but the manifest does not list it`);
  }
}

if (problems.length > 0) {
  for (const p of problems) console.error(p);
  console.error(`regenerate with \`pnpm --dir packages/site fonts:build\``);
  process.exit(1);
}
console.log(`font subsets cover ${have.size} glyphs across ${manifest.fonts.length} files`);
