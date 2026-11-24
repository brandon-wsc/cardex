# ADR 0023 — Query-side expansion for search_terms

- **Status:** Experimental — extends the still-experimental [0014](0014-semantic-term-search.md)
- **Date:** 2026-11-25

## Context

ADR 0021's residual was pool coverage: golds outside the fused pool cannot be rescued by any reordering stage. Its two examples — `term_dbs_register` and `term_hsbc_em_merchant_list` — share one failure mode: **the corpus is English and callers ask in Cantonese**. The lexical arm cannot token-match across the language boundary, so unless a doc-side alias happens to cover the vocabulary, hybrid and dense-only are indistinguishable on exactly the queries that matter most.

An offline spike (`scripts/out/expand_eval.py`, results in `expand-eval-result.json`) mirrored the shipped fused+grouped pipeline and added a query-side expansion stage — curated surfaces contained in the query append English retrieval tokens. Measured on the refreshed 63-term corpus:

- recall@5 0.749 → 0.885, hit@5 0.905 → **1.000**, enum coverage 0.437 → 0.746
- `negative_false_hits` flat at 5 across every arm — expansion is pure gain
- lexical-only expansion already reaches 0.861; dense-side gloss adds one more rescue and is free inside the same `embed` call
- A scoped-retrieval variant (pushing `card_id` into each arm) measured **zero** additional lift — dropped from scope.

Sources measured: existing curated aliases resolved to English (card alias → card name, tag-path alias → tag id + label) plus a hand-curated gloss map standing in for the proposed table. The residual after expansion is enum-shape, not language: four `merchant_list` terms never merge into one clause family (different `GATE_FIELDS`/number tokens per card), so "which cards" coverage needs fan-out, not more recall. A model-translation fallback layer (m2m100) was designed and set aside — the spike gives no evidence it is needed.

## Decision

1. **`search_terms` expands the query before retrieval.** Surfaces (≥2 chars) found as substrings of the normalized query contribute space-joined lowercase English tokens, deduplicated and appended: `search_glosses` rows (`{surface, gloss}`), `alias_cards` surfaces → the card's `name`, `alias_tags` surfaces → the tag's `id` + `label`. The same expanded text feeds the dense embed, the FTS `MATCH`, and the reranker's query argument.
2. **Expansion is retrieval input only.** It cannot widen or narrow the surviving set beyond what D1 revalidation already permits — hydration, `min_similarity`, grouping, and `similarity` semantics are unchanged, and expansion internals are never echoed.
3. **`search_glosses` is curated data.** It rides the propose→approve→apply loop like `aliases` (added to the `FACT_TABLES` whitelist); it is never served as a fact. Gloss values should carry morphological variants (`register registration`) because the FTS index stores exact tokens with no stemming.
4. **A failed or missing lookup degrades to the raw query, logged.** Same optional-augmentation posture as the lexical arm (0018 §5) and the rerank arm (0021 §4) — a degraded answer is a valid pre-0023 answer.
5. **Cost is one extra D1 batch (three small reads) per `search_terms` call** — no additional `AI.run`, no index change, no re-embed. The `embed` call's input text grows by a handful of tokens.

## Consequences

- `migrations/0009_search_glosses.sql` creates the table — an owner-gated schema change (CODEOWNERS); `export-seed.sh` dumps it with the other curated tables.
- The PRD's `search_terms` row gains the expansion clause and the §6 table gains the degrade row.
- Gloss rows are seeded empty in prod; coverage grows through proposals — including vocabulary harvested from logged misses.
- Remaining residuals are unchanged in kind: enum coverage where sibling terms do not share a family, abstention (still no calibrated cutoff), and pool depth.
- If curated coverage proves too slow, the documented next step is a model-translation fallback behind the same degrade posture — measured against this spike's numbers first, not assumed.
