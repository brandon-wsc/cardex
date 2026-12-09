# ADR 0032 — Semantic discovery is stable

- **Status:** Accepted — promotes [0014](0014-semantic-term-search.md), [0018](0018-search-terms-lexical-arm.md), [0019](0019-search-terms-clause-family.md), [0020](0020-search-terms-gated-clause-family.md), [0023](0023-search-terms-query-expansion.md), [0024](0024-card-discovery.md), and [0026](0026-materialized-clause-family.md)
- **Date:** 2026-12-01

## Context

`search_terms` shipped as an experimental semantic Term-discovery tool under ADR 0014, and `search_cards` extended the same derived index to Card discovery under ADR 0024. The follow-up ADRs added automatic index sync, a lexical arm, clause-family grouping and materialization, query expansion, and the rerank removal. The tools are now part of the v1.1.0 public surface, but the contract documents still carried the original experimental labels.

Stable here means API and contract stability. It does not mean the search result is complete, applicable, or a fact by itself.

## Decision

1. **`search_terms` and `search_cards` are Accepted public read tools** on `/mcp` and `/maintainer`.
2. **The semantic-discovery ADR family is promoted to Accepted.** ADRs 0014, 0018, 0019, 0020, 0023, 0024, and 0026 keep their existing decisions and supersession notes; this ADR changes their maturity status, not their recorded history.
3. **Discovery semantics do not change.** Hits are candidates or fact-shaped leads only. Every hit is revalidated against D1; an empty result means nothing survived revalidation, never that no matching card or term exists; `similarity` is a retrieval signal, not confidence; `matched_evidence` is a lead to read, not applicability proof.
4. **Caller and public docs drop the experimental label.** The `/mcp` and `/maintainer` tool descriptions, `skills/tapclause`, `skills/tapclause-maintainer`, `AGENTS.md`, `docs/PRD.md`, `docs/uat-cases.md`, README, STATUS, ROADMAP, and site copy describe the shipped tools without a provisional status. The release-status line may say v1.1.0; coverage and accuracy claims stay as they were.

## Consequences

- Future changes to either tool's contract still need the normal PRD-first path and an ADR when the decision is hard to reverse.
- Callers must still verify retrieved candidates against D1 fact payloads before answering; stable transport does not soften the discovery-not-applicability rule.
- Historical ADRs now show their promoted status in their status lines and the ADR index; their original experiment rationale remains in the record.
- The promotion bar in 0014 and 0024 — real-query evidence that recall holds, an honest no-answer posture, and for 0014 an index-sync cadence the owner accepts — is closed by this promotion. Those sentences stay in the earlier ADRs as the rationale, not as an open gate.
