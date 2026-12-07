# 0042 — Bilingual guide pages (zh-HK / en) and agent-to-MCP upgrade discovery

- **Status:** Accepted — extends [0037](./0037-domain-guides-sot.md), [0038](./0038-geo-discovery-and-guide-pages.md)
- **Date:** 2026-12-07

## Context

[ADR 0038](./0038-geo-discovery-and-guide-pages.md) shipped static HTML guide pages at `/guides` and `/guides/<slug>`, `/llms.txt`, `/llms-full.txt`, and `/.well-known/mcp/server-card.json`. Two GEO and agent-adoption gaps remained:

1. **Guides lacked Traditional Chinese (Hong Kong) retrieval framing.** Every guide page rendered with `lang="en"`, English `<title>`/`<meta description>`, and no `hreflang` pair. Most Hong Kong users ask personal AI assistants credit-card questions in Traditional Chinese or mixed Cantonese/English (e.g. 海外港幣手續費 CBF, Apple Pay 拍卡, 交稅, 八達通自動增值, 年費豁免), where search retrieval strongly favours localized headings, descriptions, and Q&As.
2. **Citation-to-MCP conversion was implicit.** Web-backed AI assistants landing on a guide page or raw `/guides/<slug>.md` saw mechanics prose but no standardized discovery pointers (`Link` `rel="service-desc"` / `rel="service"`, JSON-LD `WebAPI` with `potentialAction`, or a structured MCP footer on `.md` alternates) directing them from static mechanics to live per-card queries at `POST https://tapclause.com/mcp`.

## Decision

1. **Bilingual guide routes matching the site locale convention.**
   - `/guides` and `/guides/<slug>` serve `zh-HK` (default locale, matching `/`), while `/en/guides` and `/en/guides/<slug>` serve `en` (matching `/en`), paired with `hreflang="zh-HK"`, `hreflang="en"`, and `hreflang="x-default"` in both HTML `<head>` and `/sitemap.xml`.
   - `skills/tapclause/references/*.md` remains the single source of truth for the full mechanics reference ([ADR 0037](./0037-domain-guides-sot.md)) — never duplicated in `packages/site`. Localized titles, summaries, and Hong Kong shopping FAQs live in `packages/site/src/i18n/zh-HK.ts` and `en.ts` so `zh-HK` and `en` stay structurally aligned.
   - Guide detail pages emit `FAQPage` JSON-LD alongside `TechArticle`, `BreadcrumbList`, and `WebAPI` whenever the guide has localized FAQs in the active locale (all six current guides do, in both locales).
2. **Standardized agent-to-MCP discovery across HTML, Markdown, and HTTP headers.**
   - Every public HTML page — everything rendered through `Base.astro`; the noindex `/admin` portal is excepted — includes `<link rel="service-desc" type="application/json" href="/.well-known/mcp/server-card.json" />`.
   - `packages/site/public/_headers` sends RFC 8288 `Link` headers pointing to `/.well-known/mcp/server-card.json` (`rel="service-desc"`) and `/mcp` (`rel="service"`) alongside `/llms.txt` and `/skill.md` across `/`, `/en`, `/cards`, `/en/cards`, `/faq`, `/en/faq`, `/guides`, `/en/guides`, `/guides/*`, and `/en/guides/*`.
   - Content pages render a structured MCP callout — one shared `McpCallout.astro` component — noting the `seed_as_of` snapshot date, `https://tapclause.com/mcp`, live tools (`score_candidates`, `lookup_rates`, `get_card`, `get_term`, `get_guide`), and links to `/skill.md`, `/.well-known/mcp/server-card.json`, and `/llms.txt`. It appears on every guide detail page (there with the parameterized `get_guide("<slug>")` form), the guides index, `/cards`, and `/faq`.
   - `/guides/<slug>.md` preserves the upstream frontmatter and body from `skills/tapclause/references/<slug>.md` and appends a concise `## Live Card Facts (TapClause MCP)` discovery footer for direct Markdown fetchers. (`get_guide` in `packages/mcp-worker` continues serving the raw body directly from `skills/tapclause/references/*.md`.)
   - JSON-LD `WebAPI` (`#mcp`) adds a `SearchAction` `potentialAction` targeting `POST https://tapclause.com/mcp`, and is embedded on guide pages so crawlers reading a guide in isolation can resolve the MCP endpoint.
3. **Standalone `/cards` and `/faq` pages and hash-free header navigation.**
   - Full issuer/card coverage moves from the landing page to dedicated bilingual `/cards` (`zh-HK`) and `/en/cards` (`en`) pages (preparing the `/cards` root for future per-card fact pages), leaving a compact summary and link on `/` and `/en` without the snapshot disclaimer line.
   - Product FAQ moves to dedicated bilingual `/faq` (`zh-HK`) and `/en/faq` (`en`) pages with `FAQPage` JSON-LD.
   - Primary header navigation links to standalone pages (`/cards`, `/guides`, `/faq`) with `aria-current="page"` rather than mixing `#hash` anchors and routes; the pre-existing external GitHub link is the single exception.
4. **Brand consistency.** Public discovery surfaces use **TapClause** exclusively.

## Consequences

- Cantonese and English shopping queries can land on localized `/guides/*` and `/en/guides/*` pages with `FAQPage` rich metadata while keeping one curated mechanics body in `skills/tapclause/references/*.md`.
- Font subsets (`packages/site/src/styles/fonts/` + `font-glyphs.json`) are rebuilt via `pnpm --dir packages/site fonts:build` whenever localized guide copy introduces new CJK glyphs.
- Hard Boundary 1 (facts only, no ranking) and Hard Boundary 3 (no personal data, no site tracking) remain unchanged.
