# ADR 0021 — Cross-encoder rerank arm for search_terms

- **Status:** Experimental — extends the still-experimental [0014](0014-semantic-term-search.md); supersedes the "reranking does not help" context finding in [0018](0018-search-terms-lexical-arm.md)
- **Date:** 2026-11-23

## Context

ADR 0018 recorded that reranking does not help — and on the corpus it measured, it did not: the pre-refresh 46-term corpus left the dense arm near ceiling (recall@5 0.939), so a second-stage ranker had nothing misplaced to fix, and `bge-reranker-base` actively misranked (0.879). The refreshed 63-term corpus changed the failure mode underneath that finding: thirteen `*_ccb_fee` clones of one cross-border-fee clause plus five `*_settlement` definitions now crowd the fused top-K, pushing gold terms to ranks 6–32 *inside the pool*. The dominant residual is no longer sibling-clause granularity the ranker cannot see — it is clone-cluster crowding the bi-encoder cannot separate ("foreign-currency fee" vs "HKD-outside-HK fee" score 0.657–0.674 as a single cluster), which is precisely what a cross-encoder reading query × document jointly can reorder.

A rerun spike on the shipped pipeline (`scripts/out/rerank_fused_eval.py`, results in `rerank-fused-st-result.json` / `rerank-fused-wai-result.json`) reranked the **fused, eligibility-filtered** top-32 pool, then applied 0020 gated grouping:

- Local `bge-reranker-v2-m3`: recall@5 0.753 → 0.839, hit@5 0.905 → 0.952, rescuing `unscoped-fx-fee`.
- Workers AI `@cf/baai/bge-reranker-base` — the only reranker with an in-Worker ship path: raw rows 0.793, but after grouping recall@5 **0.833**, hit@5 **0.952**, reachable **0.872**, enum coverage 0.437 → **0.563** (settlement +4 members, min-spend +3, ccb-fee +2/−1, register −3).

Boundaries the spike also confirmed, unchanged from 0018:

- **Pool ceiling is a hard bound.** Golds outside the fused pool (`term_dbs_register`, `term_hsbc_em_merchant_list`) cannot be rescued — that gap is pool depth / lexical coverage, not ranking.
- **Abstention is still unsolved.** Reranker scores do not separate no-answer cases (score margin −0.09 base, −0.32 v2-m3); no calibrated cutoff exists, matching 0014 §9.

## Decision

1. **`search_terms` reranks hydrated survivors before clause-family grouping.** The reranker is `@cf/baai/bge-reranker-base` on the same Workers AI binding that already embeds the query; each call scores the query against at most topK `"{card_name} {kind} {text}"` documents — the identical projection the dense index embeds, so no zh gloss or alias enters this doc either (0018 §3 stands). Reranking runs on D1-revalidated rows — after `card_id` scope and the `as_of` window — so it only ever reorders facts that already survived validation.
2. **Reorder only, never membership and never a fact.** The reranker cannot widen or narrow the surviving set; `similarity` stays the dense cosine score and reranker scores are not exposed — rank signals are not facts, confidence, or applicability (0018 §4 posture).
3. **Family semantics are unchanged (0020 §3) except representative choice.** "Fused-best member" becomes "the member earliest in the reranked order"; `sibling_term_ids`, `limit`, and `total` behave exactly as before.
4. **A failed, timed-out, or missing rerank arm degrades to fused order, logged.** Same optional-augmentation posture as the lexical arm (0018 §5): a degraded result is still a valid pre-0021 result, never a swapped contract — unlike the dense arm, which is the 0014 contract and fails closed.
5. **`rerank` is an optional member of `TermSearchDeps`.** `termSearchDeps` wires it from `env.AI`; tests inject fakes, and a deps object without it answers the fused order — which keeps every pre-0021 test fixture honest by construction.
6. **Cost is one extra `AI.run` per `search_terms` call** on an already-used binding — a bounded addition, not a new dependency.

## Consequences

- The PRD's "fused rank order" wording for `search_terms` becomes "reranked order"; the new §6 row pins the degrade path.
- One extra network round trip inside the request path adds latency to an already metered tool; if it proves hot, a cache keyed on `(query, pool ids)` is the documented next step, not score fusion.
- `bge-reranker-v2-m3` measured slightly better on raw rows but has no Workers AI build — adopting it would mean an external dependency and is explicitly out of scope.
- The no-answer/abstention gap and the outside-pool recall gap remain the known residuals; neither is made worse or better by this change (neghits unchanged at 5 in the spike).
