# ADR 0018 — Hybrid lexical arm for search_terms (FTS5 + rank fusion)

- **Status:** Experimental — extends the still-experimental [0014](0014-semantic-term-search.md); promotes or retires with it. §6's unconditional rebuild cadence is amended by [0027](0027-fts-rebuild-skip.md) (skip when inputs are unchanged); this record cites the pre-rename `reconcileTermIndex`/`term_index_dirty` names
- **Date:** 2026-11-22

## Context

`search_terms` shipped as a pure dense arm: query embedding → Vectorize ANN → D1 hydration. Two offline spikes since then mapped the residual gap:

- **Reranking does not help.** Reranking prod candidate pools with `bge-reranker-base` moved recall@5 *down* (0.939 → 0.879); the multilingual `bge-reranker-v2-m3` left it flat (0.939 → 0.939). The corpus is small and the dense arm is already near ceiling, so a second-stage ranker has almost nothing to fix; the sibling-clause confusions it did make (near-identical `min_spend`/`cap` texts differing in one number) are a doc-granularity problem, not a ranker problem.
- **A complementary arm does help — modestly.** A hybrid spike (`scripts/out/hybrid_eval.py`, `hybrid-eval-result.json`) fused the dense ranking with a real BM25 ranking by reciprocal rank fusion: main-set recall@5 0.938 → 0.969, hit@5 → 1.0, rescuing one gold both arms had missed. When the lexical document additionally carried **curated aliases** — card aliases plus tag-path aliases via `rate_terms → rate_tags → alias_tags` — BM25's Cantonese recall on the stress set rose 0.462 → 0.538. The dense arm was completely insensitive to the same doc change: aliases only pay the lexical arm.

The defensible mechanism is therefore a second *retrieval* arm, not a second *ranking* stage. The lexical arm's job is exact-token evidence the embedding dilutes: digit runs (`HK$8,000` vs `HK$20,000`), merchant and brand names, and the curated Cantonese/English alias vocabulary (`食飯`, `網購`, `超市`, `茶餐廳`).

## Decision

1. **`search_terms` fuses two candidate arms by reciprocal rank fusion (k = 60).** Arm one is the existing dense Vectorize path, unchanged. Arm two is a lexical FTS5 search over a D1-derived index. Each arm contributes its top-K ids where K = `min(max(limit × 4, 32), 100)` — the existing dense-arm headroom rule, extended to the lexical arm — and the fused order is truncated to K before hydration (the union of two arms can exceed D1's 100-parameter bind limit). Fused order is hydrated with the same `card_id` scope and `as_of` window as before — D1 revalidation still only shrinks the result set.

2. **The FTS index lives in D1 as a derived structure.** `terms_fts` is an FTS5 virtual table (`unicode61` tokenizer) holding `term_id` plus a tokenized `doc`. The indexed doc is `"{card_name} {kind} {text} {card_aliases} {tag-path_aliases}"` — the same facts rows, enriched with **already-curated** alias rows only. Tokenization happens application-side — English words, digit runs, and CJK **bigrams** — because FTS5's `trigram` tokenizer silently drops two-character CJK tokens (`網購`, `食飯`, `超市`: exactly the vocabulary this arm exists to catch) and `unicode61` cannot segment CJK text. The stored doc is the space-joined token string; queries are tokenized identically and OR'd into a `MATCH` expression ranked by `bm25()`.

3. **Aliases ride only the FTS document.** ADR 0014 §2 stands untouched: no zh gloss enters the *embedded* document. The vector doc and its `embed_hash` are byte-identical — no re-embed, no index churn, no change to the 0015 sync invariants. The two arms may index different doc projections because each is a derived pointer structure, never a facts surface.

4. **`similarity` stays a dense-only signal.** Lexical-only hits carry `similarity: null` (the field was already nullable). `min_similarity` still gates on that score, so a caller-set floor drops lexical-only ids before hydration — callers who set it are opting into vector-score filtering.

5. **A failed or empty lexical arm degrades to dense-only, logged.** Unlike the dense arm — which *is* the 0014 contract and fails closed — the lexical arm is augmentation: a degraded result is still a valid pre-0018 result, never a swapped contract. A missing or unpopulated `terms_fts` (fresh migrate before any apply/reconcile) degrades the same way.

6. **Sync is whole-table rebuild, not incremental projection.** `terms_fts` is rewritten from the facts tables after every successful `decideProposal` apply (best-effort; failure is logged and left for the sweep) and inside the scheduled `reconcileTermIndex` run. A full rebuild is trivial at corpus size (~60 rows) and cannot drift the way a per-patch projection can. Facts only ever change through the apply path, so coverage is complete; stale FTS degrades to weaker candidates, never wrong facts — the same posture as ADR 0014 §4.

## Consequences

- `migrations/0008_terms_fts.sql` creates the virtual table — an owner-gated schema change (CODEOWNERS).
- The PRD's "vector rank order" wording for `search_terms` becomes "fused rank order"; `similarity: null` on lexical-only hits is documented contract.
- **Abstention is still unsolved.** Hybrid adds recall evidence, not a cutoff: no-answer queries still return candidates, and no defensible threshold exists yet (0014 §9).
- The FTS table is fully rebuildable from facts and is excluded from `export-seed.sh`'s facts dump — it is ops state, like `term_index_dirty`.
