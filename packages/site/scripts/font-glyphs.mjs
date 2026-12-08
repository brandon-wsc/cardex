import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

export const siteRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const siteSrc = join(siteRoot, "src");
const guidesDir = join(siteRoot, "..", "..", "skills", "tapclause", "references");
const seedFile = join(siteRoot, "..", "..", "seed", "seed.sql");

export const MANIFEST_RELATIVE_PATH = join("src", "data", "font-glyphs.json");
export const FONT_CSS_RELATIVE_PATH = join("src", "styles", "fonts.generated.css");
export const FONT_DIR_RELATIVE_PATH = join("src", "styles", "fonts");

const SCAN_EXTENSIONS = new Set([".ts", ".tsx", ".astro", ".css", ".json", ".md"]);

export const FONT_MATRIX = [
  { family: "IBM Plex Sans", weights: [400, 600] },
  { family: "IBM Plex Mono", weights: [400, 500, 600] },
  { family: "Newsreader", weights: [400, 600] },
  { family: "Noto Sans HK", weights: [400, 600] },
  { family: "Noto Serif HK", weights: [600] },
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (SCAN_EXTENSIONS.has(extname(path)) && path !== join(siteRoot, MANIFEST_RELATIVE_PATH)) yield path;
  }
}

export function glyphUniverse() {
  const glyphs = new Set();
  for (let code = 0x20; code <= 0x7e; code++) glyphs.add(String.fromCodePoint(code));
  for (const dir of [siteSrc, guidesDir]) {
    for (const path of walk(dir)) {
      for (const ch of readFileSync(path, "utf8")) {
        if (ch.codePointAt(0) > 0x7f) glyphs.add(ch);
      }
    }
  }
  for (const ch of readFileSync(seedFile, "utf8")) {
    if (ch.codePointAt(0) > 0x7f) glyphs.add(ch);
  }
  return [...glyphs].sort();
}
