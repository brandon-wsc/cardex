# Architecture Decision Records

Product and architecture decisions. STATUS may point here; **ADRs are the record**.

`docs/adr/` holds **active decisions only**: every file states what is true now, never what used to be true. Git history holds every deleted record — archaeology lives there, not in the tree.

| ID | Title |
|----|-------|
| [0001](./0001-product-shape.md) | Product shape: playbook over a public, human-maintained facts backend |
| [0002](./0002-maintenance-surface.md) | Maintenance surface: D1 as truth, proposals + portal, agent at capability distance |
| [0003](./0003-facts-language.md) | Facts are English-canonical; other languages live in the lookup layer |
| [0004](./0004-public-site.md) | Public site on the same Worker: Astro static assets, Preact admin island |
| [0005](./0005-record-provenance.md) | Per-record provenance, computed envelope |
| [0006](./0006-score-currency.md) | Currency-aware scoring input |
| [0007](./0007-owner-only-report-triage.md) | Owner-only report triage |
| [0008](./0008-admin-identity-fail-closed.md) | Admin identity fails closed |
| [0009](./0009-candidate-conditions.md) | Per-condition status on score rows |
| [0010](./0010-advisory-audit-gate.md) | Advisory LLM audit gate on pull requests |
| [0011](./0011-decimal-scoring.md) | Exact decimal scoring |
| [0012](./0012-card-fees.md) | Card fees: annual fee + waiver policy |
| [0013](./0013-advisory-money-scan.md) | Advisory money-math scan |
| [0014](./0014-semantic-term-search.md) | Semantic term search over a derived Vectorize index |
| [0015](./0015-term-index-sync.md) | Search-index sync via apply-time dirty marks + scheduled reconcile |
| [0016](./0016-usage-counters.md) | Server-side usage counters via Workers Analytics Engine |
| [0017](./0017-settlement-scope.md) | Settlement scope: billing-currency gates and the cross-border HKD fee |
| [0018](./0018-search-terms-lexical-arm.md) | Hybrid lexical arm for search_terms (D1 FTS5 + rank fusion) |
| [0019](./0019-search-terms-clause-family.md) | Clause-family grouping for search_terms results |
| [0020](./0020-search-terms-gated-clause-family.md) | Gated similarity clustering for clause families |
| [0022](./0022-crap-gate.md) | Per-function CRAP risk gates merges |
| [0023](./0023-search-terms-query-expansion.md) | Query-side expansion for search_terms |
| [0024](./0024-card-discovery.md) | Semantic card discovery over card summary docs |
| [0025](./0025-search-terms-drop-rerank.md) | Drop the search_terms rerank arm |
| [0026](./0026-materialized-clause-family.md) | Materialized clause-family partition |
| [0027](./0027-fts-rebuild-skip.md) | terms_fts rebuild skips unchanged inputs |
| [0028](./0028-proposal-intake-dedup.md) | Proposal intake dedup by content fingerprint |
| [0029](./0029-facts-check-constraints.md) | Facts-integrity rules enforced as D1 CHECK constraints |
| [0030](./0030-d1-read-sessions.md) | Public reads run on a D1 session; replication held off |
| [0031](./0031-font-subsetting.md) | Build-time font subsetting for the public site |
| [0032](./0032-search-discovery-stable.md) | Semantic discovery is stable |
| [0033](./0033-business-dates.md) | Business dates are Hong Kong dates; event timestamps stay UTC |
| [0034](./0034-business-date-checks.md) | Business-date shape is a schema CHECK |
| [0035](./0035-maintainer-service-token.md) | Maintainer endpoint gated by Cloudflare Access Service Token |
| [0036](./0036-admin-totp-session.md) | Admin TOTP second factor and HMAC session cookie |
| [0037](./0037-domain-guides-sot.md) | Domain guides single source of truth across Skill, HTTP, and MCP |
| [0038](./0038-geo-discovery-and-guide-pages.md) | GEO discovery surface, static HTML guide pages, and MCP initialize instructions |
| [0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md) | Maintainer fails closed on missing Access config; drop ADMIN_PIN |
| [0040](./0040-maintainer-oauth-pkce.md) | Maintainer MCP OAuth 2.1 Authorization Code + PKCE alongside Access Service Auth |
| [0041](./0041-oauth-consent-origin-gate.md) | OAuth consent POST gates on Origin, not exact same-origin fetch metadata |
| [0042](./0042-bilingual-guides-and-mcp-discovery.md) | Bilingual guide pages (zh-HK / en) and agent-to-MCP upgrade discovery |
| [0043](./0043-card-fact-sheets.md) | Per-card fact sheets generated from the seed snapshot |
| [0044](./0044-mcp-registry-manifest.md) | MCP registry manifest at the repo root |

Gaps in numbering are retired IDs, not missing files.

## Format

Each ADR: Context → Decision → Consequences, with a `- **Date:**` line and, where a real alternative was weighed and dropped, a `## Considered Options` section recording the rejected approach and the reason.

To change a record, pick by kind:

- **Refinement** — the mechanism or wording shifts without a new decision: rewrite the affected section in place, in the same PR as the code it describes.
- **Replaced decision** — write a new `docs/adr/NNNN-<slug>.md` (next sequential number), record the dropped approach and reason (Context narrative or a `## Considered Options` section), delete the old ADR, and update every link that referenced it.
- **Obsolete or below the bar** — prune the ADR and its index row.

Never carry a `Status` field, a supersession banner, or an appended amendment block — a reader who opens any file sees current truth. `pnpm adr:check` (CI's `conventions` job runs the same script) fails the build on supersession language in `docs/adr/`.
