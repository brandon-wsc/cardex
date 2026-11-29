# ADR 0019 — Clause-family grouping for search_terms results

- **Status:** Experimental — extends the still-experimental [0014](0014-semantic-term-search.md); promotes or retires with it. The §1 family definition (identical normalized text) is superseded by [0020](0020-search-terms-gated-clause-family.md) and its request-time computation posture by [0026](0026-materialized-clause-family.md); §2–§4 representative/sibling semantics stand.
- **Date:** 2026-11-22

## Context

The production corpus grew a cross-card clone pattern: thirteen `*_ccb_fee` terms instantiate the same cross-border-fee clause — one legal template per card. In the hybrid evaluation, a generic fee query's dense top-10 was entirely `ccb_fee` rows while the gold `term_citi_fx_fee` fell below top-10. Fusion helps recall but cannot fix crowding: ANN top-K is *K nearest documents*, and when one concept owns K near-identical documents, `limit = 5` effectively returns one concept.

The standard RAG answer is result diversification — collapsing a semantic cluster to a single slot. Cardex cannot literally collapse: every fact must stay reachable, and a caller asking "which cards charge a cross-border fee" *wants* the per-card enumeration. Deleting or hiding members would violate the facts-only boundary.

## Decision

1. **A clause family is the set of terms whose `text` normalizes identically.** Normalization removes case, the owning card's name, digits, and punctuation (non-letter characters become spaces). Card-name removal matches the card's *name tokens as a consecutive token sequence* — a raw substring match would eat unrelated words (`red` inside `credit`). A term whose text normalizes to nothing is its own family. This is derived metadata computed at request time — not a curated column, so no proposal-flow cost and no schema change. The signature is deliberately conservative: only template clones group; paraphrase-level wording variants stay separate, because a false merge hides facts while a false split only costs a slot.

2. **Grouping runs after fusion and D1 hydration.** Only revalidated, in-window survivors participate — the grouping layer inherits hydration's `as_of` window but not its `card_id` scope for siblings (§3).

3. **One representative per family; siblings stay reachable.** The fused-best member of each family is the representative and occupies one result slot. Each returned row — in both `detail` shapes — carries `sibling_term_ids`: every other *active* same-family term id in the corpus, sorted by id. The sibling list is corpus-wide on purpose: it is a completeness guarantee, not a retrieval echo, so `card_id` scope and retrieval misses do not hide members. `limit` counts representatives and `total` counts families.

4. **Nothing is removed.** A family of N contributes N−1 ids in `sibling_term_ids` plus the representative — one `get_term` per id reaches every fact. Enumeration callers get the full family in one call; concept callers get diversification.

## Consequences

- `search_terms` output shape gains `sibling_term_ids` on every row and candidate pointer; `total` semantics shift from surviving rows to families.
- The corpus-wide sibling lookup is one extra D1 read over the terms table per call — trivial at corpus size (~60 rows).
- Wording-variant clauses that mean the same thing (e.g. differently-phrased `ccb_fee` templates) do **not** group — the signature only catches identical templates. If paraphrase-level families prove necessary, the upgrade path is a curated `clause_family` column through the proposal flow (a fact-like attribution needing owner review), deliberately deferred.
- `similarity` semantics are unchanged: each returned row keeps its own dense score or `null`; sibling ids carry no score.
- Grouping runs on the retrieved pool, so it cannot recover a concept crowded out *before* `topK` — a family larger than the retrieval window still monopolizes it. The `limit × 4` over-fetch is the mitigation at current corpus size.
