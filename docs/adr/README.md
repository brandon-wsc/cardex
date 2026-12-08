# Architecture Decision Records

Product and architecture decisions. STATUS may point here; **ADRs are the record**.

| ID | Title | Status |
|----|-------|--------|
| [0001](./0001-product-shape.md) | Product shape: playbook over a public, human-maintained facts backend | Accepted — parts superseded by 0002 |
| [0002](./0002-maintenance-surface.md) | Maintenance surface: D1 as truth, proposals + portal, agent at capability distance | Accepted — report reads superseded by 0007 |
| [0003](./0003-facts-language.md) | Facts are English-canonical; other languages live in the lookup layer | Accepted |
| [0004](./0004-public-site.md) | Public site on the same Worker: Astro static assets, Preact admin island | Accepted — font mechanism amended by 0031 |
| [0005](./0005-record-provenance.md) | Per-record provenance, computed envelope | Accepted |
| [0006](./0006-score-currency.md) | Currency-aware scoring input | Accepted |
| [0007](./0007-owner-only-report-triage.md) | Owner-only report triage | Accepted — supersedes 0002 report reads |
| [0008](./0008-admin-identity-fail-closed.md) | Admin identity fails closed | Accepted |
| [0009](./0009-candidate-conditions.md) | Per-condition status on score rows | Accepted |
| [0010](./0010-advisory-audit-gate.md) | Advisory LLM audit gate on pull requests | Accepted |
| [0011](./0011-decimal-scoring.md) | Exact decimal scoring | Accepted |
| [0012](./0012-card-fees.md) | Card fees: annual fee + waiver policy | Accepted |
| [0013](./0013-advisory-money-scan.md) | Advisory money-math scan | Accepted |
| [0014](./0014-semantic-term-search.md) | Semantic term search over a derived Vectorize index | Accepted — promoted by 0032; decision 7 superseded by 0015; decision 1 amended by 0024 |
| [0015](./0015-term-index-sync.md) | Term-index sync via apply-time dirty marks + scheduled reconcile | Accepted — supersedes 0014 decision 7; extended to card docs by 0024 |
| [0016](./0016-usage-counters.md) | Server-side usage counters via Workers Analytics Engine | Accepted |
| [0017](./0017-settlement-scope.md) | Settlement scope: billing-currency gates and the cross-border HKD fee | Accepted |
| [0018](./0018-search-terms-lexical-arm.md) | Hybrid lexical arm for search_terms (D1 FTS5 + rank fusion) | Accepted — promoted by 0032; extends 0014; §6 cadence amended by 0027 |
| [0019](./0019-search-terms-clause-family.md) | Clause-family grouping for search_terms results | Accepted — promoted by 0032; extends 0014; family definition superseded by 0020, §1 request-time posture by 0026 |
| [0020](./0020-search-terms-gated-clause-family.md) | Gated similarity clustering for clause families | Accepted — promoted by 0032; supersedes 0019 §1 |
| [0021](./0021-search-terms-rerank.md) | Cross-encoder rerank for search_terms | Superseded by 0025 |
| [0022](./0022-crap-gate.md) | Per-function CRAP risk gates merges | Accepted |
| [0023](./0023-search-terms-query-expansion.md) | Query-side expansion for search_terms | Accepted — promoted by 0032; extends 0014 |
| [0024](./0024-card-discovery.md) | Semantic card discovery over card summary docs | Accepted — promoted by 0032; extends 0014 |
| [0025](./0025-search-terms-drop-rerank.md) | Drop the search_terms rerank arm | Accepted — supersedes 0021 |
| [0026](./0026-materialized-clause-family.md) | Materialized clause-family partition | Accepted — promoted by 0032; supersedes 0019 §1 request-time posture |
| [0027](./0027-fts-rebuild-skip.md) | terms_fts rebuild skips unchanged inputs | Accepted — amends 0018 §6 |
| [0028](./0028-proposal-intake-dedup.md) | Proposal intake dedup by content fingerprint | Accepted |
| [0029](./0029-facts-check-constraints.md) | Facts-integrity rules enforced as D1 CHECK constraints | Accepted — date residual superseded by 0034 |
| [0030](./0030-d1-read-sessions.md) | Public reads run on a D1 session; replication held off | Accepted — toggle held |
| [0031](./0031-font-subsetting.md) | Build-time font subsetting for the public site | Accepted — amends 0004 decision 7 |
| [0032](./0032-search-discovery-stable.md) | Semantic discovery is stable | Accepted — promotes the 0014/0024 search family |
| [0033](./0033-business-dates.md) | Business dates are Hong Kong dates; event timestamps stay UTC | Accepted |
| [0034](./0034-business-date-checks.md) | Business-date shape is a schema CHECK | Accepted — supersedes the 0029 date residual |
| [0035](./0035-maintainer-service-token.md) | Maintainer endpoint gated by Cloudflare Access Service Token | Accepted — extends 0002; §3 amended by 0039; extended by 0040 |
| [0036](./0036-admin-totp-session.md) | Admin TOTP second factor and HMAC session cookie | Accepted — extends 0002, 0008; `ADMIN_PIN` removed by 0039 |
| [0037](./0037-domain-guides-sot.md) | Domain guides single source of truth across Skill, HTTP, and MCP | Accepted — extends 0001, 0003, 0004; HTML guide pages added by 0038 |
| [0038](./0038-geo-discovery-and-guide-pages.md) | GEO discovery surface, static HTML guide pages, and MCP initialize instructions | Accepted — extends 0004, 0037 |
| [0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md) | Maintainer fails closed on missing Access config; drop ADMIN_PIN | Accepted — amends 0035 §3, 0036; extended by 0040 |
| [0040](./0040-maintainer-oauth-pkce.md) | Maintainer MCP OAuth 2.1 Authorization Code + PKCE alongside Access Service Auth | Accepted — extends 0035, 0039; consent CSRF rule amended by 0041 |
| [0041](./0041-oauth-consent-origin-gate.md) | OAuth consent POST gates on Origin, not exact same-origin fetch metadata | Accepted — amends 0040 |
| [0042](./0042-bilingual-guides-and-mcp-discovery.md) | Bilingual guide pages (zh-HK / en) and agent-to-MCP upgrade discovery | Accepted — extends 0037, 0038 |
| [0043](./0043-card-fact-sheets.md) | Per-card fact sheets generated from the seed snapshot | Accepted — extends 0004, 0042 |

## Format

Each ADR: Context → Decision → Consequences. To reverse a decision, add a new ADR that **supersedes** the old one. Do not rewrite history.
