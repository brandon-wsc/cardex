import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FONT_CSS_RELATIVE_PATH, FONT_DIR_RELATIVE_PATH, FONT_MATRIX, MANIFEST_RELATIVE_PATH, glyphUniverse, siteRoot } from "./font-glyphs.mjs";

const outDir = join(siteRoot, FONT_DIR_RELATIVE_PATH);
const cssPath = join(siteRoot, FONT_CSS_RELATIVE_PATH);
const manifestPath = join(siteRoot, MANIFEST_RELATIVE_PATH);

const UA = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120 Safari/537.36";

function slug(family) {
  return family.toLowerCase().replace(/ /g, "-");
}

async function fetchCss(family, weight, text) {
  const params = new URLSearchParams({
    family: `${family}:wght@${weight}`,
    text,
    display: "swap",
  });
  const res = await fetch(`https://fonts.googleapis.com/css2?${params}`, {
    headers: { "User-Agent": UA },
  });
  if (!res.ok) throw new Error(`css2 ${family} ${weight}: HTTP ${res.status}`);
  return res.text();
}

const glyphs = glyphUniverse();
const text = glyphs.join("");

mkdirSync(outDir, { recursive: true });

const cssBlocks = [];
const manifestFonts = [];
let totalBytes = 0;

for (const { family, weights } of FONT_MATRIX) {
  for (const weight of weights) {
    const css = await fetchCss(family, weight, text);
    const blocks = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
    if (blocks.length === 0) throw new Error(`css2 ${family} ${weight}: no @font-face in response`);
    if (blocks.length > 1) throw new Error(`css2 ${family} ${weight}: split into ${blocks.length} blocks — multi-block responses need unicode-range handling the generator does not have`);
    for (const block of blocks) {
      const url = block.match(/url\((https:[^)]+)\)/)?.[1];
      if (!url) throw new Error(`css2 ${family} ${weight}: no font url in block`);
      const name = `${slug(family)}-${weight}.woff2`;
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (!res.ok) throw new Error(`download ${name}: HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      writeFileSync(join(outDir, name), bytes);
      totalBytes += bytes.length;
      manifestFonts.push({ family, weight, file: name, bytes: bytes.length });
      cssBlocks.push(`@font-face {
  font-family: "${family}";
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url("./fonts/${name}") format("woff2");
}`);
    }
    console.log(`${family} ${weight}: ${blocks.length} block(s)`);
  }
}

const expected = new Set(manifestFonts.map((f) => f.file));
for (const stale of readdirSync(outDir).filter((f) => f.endsWith(".woff2") && !expected.has(f))) {
  unlinkSync(join(outDir, stale));
  console.log(`pruned stale font: ${stale}`);
}

writeFileSync(cssPath, `${cssBlocks.join("\n")}\n`);
writeFileSync(
  manifestPath,
  JSON.stringify(
    {
      glyphs: text,
      fonts: manifestFonts,
    },
    null,
    2,
  ) + "\n",
);
console.log(`total: ${totalBytes} bytes across ${manifestFonts.length} files (${(totalBytes / 1024).toFixed(0)} KB)`);
