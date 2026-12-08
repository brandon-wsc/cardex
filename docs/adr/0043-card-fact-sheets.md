# 0043 — Per-card fact sheets generated from the seed snapshot

- **Status:** Accepted — extends [0004](./0004-public-site.md), [0042](./0042-bilingual-guides-and-mcp-discovery.md)
- **Date:** 2026-12-09

## Context

[ADR 0042](./0042-bilingual-guides-and-mcp-discovery.md) moved issuer and card coverage to bilingual `/cards` and `/en/cards` and reserved that root for per-card fact pages. The index still listed names only. People and web-backed agents had no static record of a card's fees, rates, and terms without calling MCP.

## Decision

1. **One sheet per seeded card, both locales.** `/cards/<slug>` is zh-HK and `/en/cards/<slug>` is en, with `hreflang` pairs. The slug is the card id without the `card_` prefix, hyphens for underscores. Copy lives in `cardDetail` in the i18n dictionaries. The page does not name a best card.
2. **The seed snapshot is the only source.** `packages/site/src/data/catalog.ts` parses `seed/seed.sql` at build time. There is no second facts store and no request-time scrape. `seed.sql` stays a generated prod dump.
3. **HTML plus a raw Markdown alternate.** `/cards/<slug>.md` is the English record (front matter, rates, fees, terms, MCP footer), linked with `rel="alternate" type="text/markdown"`. Sitemap `lastmod` uses the card's latest verified date. `_headers` serves `/cards/*.md` as `text/markdown; charset=utf-8`. `/llms.txt` lists each sheet.
4. **The summary is the snapshot's open rows.** Rates and the "before you tap" lines include a row when `effective_from` is not after `seed_as_of` and `effective_to` is not before it. A missing end or a missing snapshot date leaves the row visible. The full clause list and the Markdown alternate keep every recorded row and its window. A `threshold_hkd` is labeled as minimum spend only when `kind` is `min_spend`; other thresholds stay in the clause text.

## Consequences

- A new card appears on the site when the prod snapshot is exported into `seed/seed.sql` and the site is rebuilt. Font subsets must cover any new glyphs in the i18n copy.
- The sheets can lag MCP until the next export. They say so and point at `get_card`.
- Hard Boundary 1 (facts only, no ranking) and Hard Boundary 3 (no personal data) stay unchanged.
