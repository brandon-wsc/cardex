# ADR 0019 — Clause-family grouping for search_terms results

- **Date:** 2026-11-22

## Context

The production corpus grew a cross-card clone pattern: thirteen `*_ccb_fee` terms instantiate the same cross-border-fee clause — one legal template per card. In the hybrid evaluation, a generic fee query's dense top-10 was entirely `ccb_fee` rows while the gold `term_citi_fx_fee` fell below top-10. Fusion helps recall but cannot fix crowding: ANN top-K is *K nearest documents*, and when one concept owns K near-identical documents, `limit = 5` effectively returns one concept.

The standard RAG answer is result diversification — collapsing a semantic cluster to a single slot. Cardex cannot literally collapse: every fact must stay reachable, and a caller asking "which cards charge a cross-border fee" *wants* the per-card enumeration. Deleting or hiding members would violate the facts-only boundary.

## Decision

1. **A clause family is a gated similarity cluster, not raw text identity.** Two terms share a family only when they belong to different cards, their signature token sets (case, card name, digits, punctuation removed) overlap at Jaccard ≥ 0.45, and they agree on every fact-bearing column and number token ([0020](0020-search-terms-gated-clause-family.md)). The partition is materialized into the `clause_family` table at apply/reconcile time and read as two indexed lookups ([0026](0026-materialized-clause-family.md)) — derived state, not a curated column, so no proposal-flow cost. The signature is deliberately conservative: only template clones and field-identical paraphrases group; a false merge hides facts while a false split only costs a slot.

2. **Grouping runs after fusion and D1 hydration.** Only revalidated, in-window survivors participate — the grouping layer inherits hydration's `as_of` window but not its `card_id` scope for siblings (§3).

3. **One representative per family; siblings stay reachable.** The fused-best member of each family is the representative and occupies one result slot. Each returned row — in both `detail` shapes — carries `sibling_term_ids`: every other *active* same-family term id in the corpus, sorted by id. The sibling list is corpus-wide on purpose: it is a completeness guarantee, not a retrieval echo, so `card_id` scope and retrieval misses do not hide members. `limit` counts representatives and `total` counts families.

4. **Nothing is removed.** A family of N contributes N−1 ids in `sibling_term_ids` plus the representative — one `get_term` per id reaches every fact. Enumeration callers get the full family in one call; concept callers get diversification.

## Consequences

- `search_terms` output shape gains `sibling_term_ids` on every row and candidate pointer; `total` semantics shift from surviving rows to families.
- The sibling lookup is an indexed join on `clause_family` back to `terms`, filtered by the request's `as_of` window — bounded lookups, not a corpus scan ([0026](0026-materialized-clause-family.md)).
- Paraphrase-level families ship via gated similarity clustering ([0020](0020-search-terms-gated-clause-family.md)); a curated `clause_family` column through the proposal flow was considered and rejected — the shipped partition is derived state ([0026](0026-materialized-clause-family.md)), not an owner-approved fact.
- `similarity` semantics are unchanged: each returned row keeps its own dense score or `null`; sibling ids carry no score.
- Grouping runs on the retrieved pool, so it cannot recover a concept crowded out *before* `topK` — a family larger than the retrieval window still monopolizes it. The `limit × 4` over-fetch is the mitigation at current corpus size.
