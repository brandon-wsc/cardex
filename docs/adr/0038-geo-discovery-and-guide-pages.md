# 0038 — GEO discovery surface, static HTML guide pages, and MCP initialize instructions

- **Date:** 2026-12-06

## Context

Cardex already ships static Astro pages (`/` and `/en`), `/llms.txt`, `/skill.md`, `/robots.txt`, `/sitemap.xml`, JSON-LD, and raw domain guides at `/guides/<slug>.md` ([ADR 0004](./0004-public-site.md), [ADR 0037](./0037-domain-guides-sot.md)). A GEO review surfaced four discovery gaps:

1. **Guides are invisible to web-backed AI search.** `skills/tapclause/references/*.md` hold Cardex's deepest citable Hong Kong credit-card mechanics, but ADR 0037 deferred HTML pages: raw `/guides/<slug>.md` files are unlinked from `/` and `/en`, absent from `sitemap.xml`, and served without `charset=utf-8` in `_headers`.
2. **Thin entity and tool footprint on crawlable surfaces.** `/llms.txt` omits the MCP tool inventory and factual coverage summary (issuers and spend tags in the seed snapshot), has no `/llms-full.txt` one-shot bundle, and lacks Traditional Chinese retrieval terms. JSON-LD places `codeRepository` on `SoftwareApplication` alone and omits `SoftwareSourceCode`, `WebSite`, `WebAPI`, `offers`, `softwareVersion`, and `sameAs`.
3. **No static MCP discovery descriptor.** `/.well-known/mcp/server-card.json` returns 404, so auto-discovering MCP clients and directories cannot inspect the endpoint without probing `/mcp`.
4. **MCP-only clients lack handshake guidance.** `McpServer` initializes with `version: "0.0.1"` and no `instructions`, so callers that connect directly to `/mcp` without reading `SKILL.md` miss key operating rules until they inspect individual tool descriptions.

## Decision

1. **Static HTML guide pages from the same single source of truth.** `packages/site` renders `/guides` (index) and `/guides/<slug>` (article) at build time directly from `skills/tapclause/references/*.md`, keeping `/guides/<slug>.md` as the raw Markdown alternate (`<link rel="alternate" type="text/markdown">`). Guide body prose stays English with bilingual Hong Kong terminology ([ADR 0003](./0003-facts-language.md), [ADR 0037](./0037-domain-guides-sot.md)). Guide pages emit `CollectionPage` / `TechArticle` + `BreadcrumbList` JSON-LD and are included in `sitemap.xml` with `<lastmod>` derived from `last_reviewed_at`.
2. **Expanded machine-readable discovery endpoints, generated at build:**
   - `/llms.txt` adds a `## Tools` table parsed from `skills/tapclause/SKILL.md`, a factual `## Coverage` summary (issuers and spend tags) parsed from `seed/seed.sql` labeled with `seed_as_of` (facts only — never rankings), bilingual Hong Kong discovery terms, and links to both HTML and Markdown guide URLs.
   - `/llms-full.txt` bundles `/llms.txt`, `skills/tapclause/SKILL.md`, and all `skills/tapclause/references/*.md` guides into one plain-text document for single-fetch LLM ingestors.
   - `/.well-known/mcp/server-card.json` publishes the public MCP endpoint metadata (streamable HTTP, stateless, no auth, tool catalog, documentation links) with CORS enabled.
3. **Connected JSON-LD entity graph and HTTP headers.** Home pages emit a linked graph (`WebSite`, `["SoftwareApplication", "SoftwareSourceCode"]`, `WebAPI`, `FAQPage`) with `@id` references, `offers` (free), `softwareVersion`, and `sameAs`. `public/_headers` sets `Content-Type` + caching on the markdown and plain-text surfaces, `Link` alternate headers on every content route (`/`, `/en`, `/cards*`, `/faq`, `/guides*`), and `Access-Control-Allow-Origin: *` on every machine-readable discovery surface (`/llms.txt`, `/llms-full.txt`, `/skill.md`, `/guides/*.md`, `/cards/*.md`, `/robots.txt`, `/sitemap.xml`, `/.well-known/mcp/server-card.json`) so browser-side agents can fetch them. `robots.txt` disallows `/maintainer` alongside `/admin`.
4. **MCP handshake metadata.** `buildServer` in `packages/mcp-worker/src/server.ts` passes the release version and concise `instructions` to `McpServer` covering the core contract (facts only, confirm wallet holdings, pass `currency` + `merchant_outside_hk`, surface `unknown_exclusions` / `failed_terms`, use `get_guide` for domain mechanics).
5. **Font subsetting covers guide pages.** `packages/site/scripts/font-glyphs.mjs` scans `skills/tapclause/references/*.md` alongside `packages/site/src/` so self-hosted subsets ([ADR 0031](./0031-font-subsetting.md)) render every bilingual term on `/guides/*` without missing glyphs.

## Consequences

- Adding or editing a guide in `skills/tapclause/references/` automatically updates `/guides`, `/guides/<slug>`, `/guides/<slug>.md`, `/llms.txt`, `/llms-full.txt`, and `sitemap.xml` on the next site build (regenerate font subsets if new CJK glyphs are introduced).
- Tool lists in `/llms.txt` and `/.well-known/mcp/server-card.json` are derived from `skills/tapclause/SKILL.md`, which `skills-docs.test.ts` already drift-tests against the Worker.
- The `initialize` handshake version is release posture too: a release bump moves `SERVER_VERSION` with the public site `VERSION`, and `server.test.ts` pins the advertised value.
- Hard Boundary 1 (facts only, no ranking) and Hard Boundary 3 (no personal data, no site tracking) remain unchanged.
