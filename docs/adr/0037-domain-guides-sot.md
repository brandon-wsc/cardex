# 0037 — Domain guides single source of truth across Skill, HTTP, and MCP

- **Status:** Accepted — extends [0001](./0001-product-shape.md), [0003](./0003-facts-language.md), [0004](./0004-public-site.md)
- **Date:** 2026-12-05

## Context

Cardex serves structured per-card facts from D1 (`lookup_rates`, `get_card`, `get_term`, `score_candidates`, `search_terms`, `search_cards`) and ships a compact tool playbook in `skills/tapclause/SKILL.md`. Two gaps emerge in practice:

1. **Cross-card domain mechanics have nowhere to live.** Callers often miss Hong Kong payment-rail and ecosystem mechanics — such as overseas-HKD cross-border fees (CBF), dynamic currency conversion (DCC), reward currency conversions, local e-wallet MCC behavior, and statement-cycle vs posting-date traps — because those rules span issuers rather than belonging to a single D1 card row, and bloating `SKILL.md` would tax every caller's context window.
2. **Three caller topologies need the same static knowledge without drift.** Harness agents install `skills/tapclause/` locally; web/HTTP agents read `/llms.txt` and `/skill.md`; MCP-only web chatbots connect only to `/mcp` and neither install local skills nor freely fetch arbitrary URLs. Maintaining separate copies for each surface would guarantee drift.

## Decision

1. **Single source of truth in `skills/tapclause/references/<slug>.md`.** Every curated **Guide** lives as a Markdown file with YAML frontmatter (`title`, `summary`, `keywords`, `related_term_kinds`, `last_reviewed_at`). The filename stem is the canonical `slug` — never duplicated inside frontmatter.
2. **Bilingual terminology over English prose.** Following [ADR 0003](./0003-facts-language.md), Guide prose stays English while `keywords` and section headings pair official English T&C terms with Hong Kong Chinese / marketing surfaces (e.g. `Cross-Border Fee (CBF)` / `跨境港幣交易費`).
3. **Strict boundary with D1 facts.** Guides explain structural mechanics, terminology, and which Cardex tools or term kinds to check. They never hardcode volatile card-specific rates, caps, or promo windows — those remain exclusively in D1 under the proposal loop ([ADR 0002](./0002-maintenance-surface.md)). Guides are curated in git via pull requests and carry their own `last_reviewed_at` Hong Kong business date ([ADR 0033](./0033-business-dates.md)).
4. **Three delivery surfaces generated from the same files:**
   - **Skill surface:** Harness agents read `skills/tapclause/references/<slug>.md` directly via progressive disclosure; `skills/tapclause/SKILL.md` keeps a concise `## Guides` index table guarded by automated drift tests.
   - **HTTP surface:** `packages/site` emits each Guide byte-for-byte (preserving frontmatter) at `/guides/<slug>.md` and auto-generates a `## Guides` section in `/llms.txt`. Human-facing HTML pages are deferred out of this decision.
   - **MCP surface:** `packages/mcp-worker` exposes a single `get_guide(slug?)` tool (no MCP `resources` duplication) bundled at build time from `skills/tapclause/references/*.md`. Omitting `slug` returns the catalog; passing `slug` returns metadata plus the Markdown `body` (frontmatter stripped); an unknown `slug` returns `{ ok: false, error: "not_found", valid_slugs }` with `isError: true`. Because Guides are a small bounded set of market-wide mechanics pages rather than a growing D1 catalog, `get_guide()` returns the full compact metadata list without `limit` (a bounded exception to Hard Boundary 4).
5. **No D1 query and no `illustrative` envelope on `get_guide`.** Because `get_guide` reads static git-reviewed Guides rather than D1 fact rows, it performs zero D1 queries and omits the D1 `provenance`/`seed_as_of` envelope (which would otherwise mislabel Guides as `synthetic-seed` / `illustrative: true`). Each response carries `last_reviewed_at` and a `note` reminding callers to verify card-specific figures via D1 tools.

## Consequences

- Adding a Guide creates one file in `skills/tapclause/references/`, adds its row to `SKILL.md`'s `## Guides` table, and registers its static `.md` import in `packages/mcp-worker/src/guides.ts` (both enforced by vitest drift tests against the directory on disk); Astro auto-discovers it for `/guides/<slug>.md` and `/llms.txt`. Editing an existing Guide touches only that one `.md` file and updates all three surfaces automatically.
- MCP-only callers gain on-demand access to Hong Kong credit-card mechanics at the cost of one lightweight tool in `tools/list`, with zero D1 read load.
- `related_term_kinds` in frontmatter is validated against the canonical term kinds in tests so Guides cannot silently reference obsolete kinds.
