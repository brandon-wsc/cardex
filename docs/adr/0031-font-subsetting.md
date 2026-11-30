# ADR 0031 — Build-time font subsetting for the public site

- **Status:** Accepted
- **Date:** 2026-12-01
- **Amends:** [0004](0004-public-site.md) decision 7 — the font mechanism only: fonts stay self-hosted, but exact-glyph subsets replace `@fontsource`. The rest of 0004 stands.

## Context

The public site self-hosts its fonts through fontsource. The fontsource packages ship each CJK family pre-cut into roughly 120 unicode-range subsets per weight, and a browser downloads every subset the page's glyphs touch. Measured on production with a real browser, a first visit to `/` transferred 2,032,235 bytes of which fonts were 1,925,636 bytes (94.8%) across 51 files, 45 of them CJK subsets. The zh-HK homepage uses only 312 unique CJK glyphs, so most of those bytes are glyphs the copy never renders. The shared stylesheet was 458 KB raw of which 96.6% was `@font-face` declarations, and `dist/` was 24 MB across 727 files because every fontsource subset ships in both woff and woff2 while modern browsers only ever fetch woff2.

The copy is static. Every glyph the site can render is known at build time, which makes exact-glyph subsetting possible: measure showed the same coverage at about 200 KB across 3 CJK files.

## Decision

1. **Fonts are subsetted to the used glyph universe at build-prep time, not fetched per-range at runtime.** `packages/site/scripts/build-fonts.mjs` computes the glyph universe — printable ASCII plus every non-ASCII character found in any `.ts/.tsx/.astro/.css/.json` file under `packages/site/src` — fetches exact-glyph woff2 subsets from the Google Fonts css2 API `text=` parameter, and writes them into `src/styles/fonts/` with a generated `src/styles/fonts.generated.css` and a `src/data/font-glyphs.json` manifest. All generated files are committed; `astro build` hashes and serves them like any other asset, so the runtime never depends on a third party.

2. **The family/weight matrix matches what browsers actually download today**, measured on production: IBM Plex Sans 400/600 (the imported 500 is never used — the single weight-500 rule in `global.css` sits in a mono context), IBM Plex Mono 400/500/600, Newsreader 400/600, Noto Sans HK 400/600, Noto Serif HK 600. Rendering is byte-identical to the fontsource state.

3. **Drift fails the build loudly instead of rendering wrong glyphs silently.** `scripts/check-fonts.mjs` recomputes the glyph universe and compares it against the committed manifest; it runs first in the site's `build` script, so a copy edit that adds a glyph fails locally and in CI with the regeneration command in the error. The check compares text, not font binaries — generation writes fonts and manifest in one run, so they cannot drift apart.

4. **The fontsource dependencies are removed.** Latin families ride the same pipeline instead of keeping a second mechanism for small fonts; one mechanism is smaller than two.

## Consequences

- First-visit font cost drops from ~1.9 MB across 45 CJK files to ~278 KB across 10 files total (measured on the generated output), and `dist/` drops from 24 MB to ~524 KB, which also cuts deploy upload time.
- Regenerating fonts requires network access to the Google Fonts css2 API. This is a generation-time-only dependency, run when copy changes; the API is undocumented but has been stable for years, and the committed subsets keep building even if it disappears — the cost would be finding a new generation path, not a broken site.
- Glyph scanning is deliberately over-inclusive (comments, dead copy, the en page in the zh universe and vice versa). The cost is a few KB of extra glyphs; the benefit is that missing a glyph is impossible by construction for anything the sources contain.
- The admin page is untouched: it never used the webfonts (system font stack), so nothing changes for it.
