# ADR 0020 — Gated similarity clustering for clause families

- **Status:** Accepted — promoted by [0032](0032-search-discovery-stable.md); extends [0014](0014-semantic-term-search.md); supersedes the family definition in [0019](0019-search-terms-clause-family.md) §1
- **Date:** 2026-11-23

## Context

ADR 0019 grouped only terms whose normalized clause text was identical — deliberately conservative because a false merge hides a distinct fact. The corpus left a known gap: `*_ccb_fee` paraphrase-level variants of the same cross-border-fee clause stayed separate. Before widening grouping, threshold clustering was evaluated on the same corpus (`scripts/out/grouping_eval.py`, `thr_jac` / `thr_cos` arms):

- **Token-set Jaccard alone has no margin.** Same-clause paraphrases score 0.42–0.62; the band just below is already occupied by different-fact pairs — min-spend clauses with different thresholds (`HK$3,000` vs `HK$6,000`) merge by 0.48.
- **Embedding cosine has no safe point at all.** Different-fact pairs outrank true paraphrases: `dbs_designated_cap ↔ dbs_other_cap` (HK$8,000 designated spend vs HK$20,000 other retail — different amounts and scopes) scores 0.918, above every cross-issuer `ccb_fee` paraphrase edge (~0.85–0.87). Single-linkage chaining is catastrophic below ~0.80: at 0.70 the corpus collapses to four families including a 55-member cross-kind blob.
- The blocker is structural: "same clause on another card" and "different clause in similar wording" occupy the same similarity band. No threshold separates them.

What unlocks it: every dangerous pair in the sweep disagrees on a **curated structured column** — `kind`, `cap_hkd`, `threshold_hkd`, `period`, `exclusion_key`, `ccy_scope` — or on the number tokens in its text. Similarity cannot tell clauses apart; the schema already does.

## Decision

1. **Similarity proposes; the schema disposes.** Two terms may share a family only when all of these hold:
   - they belong to **different cards**, enforced at the component level — no family may contain two rows of one card, so transitivity cannot smuggle a same-card pair in through a third card's bridge clause;
   - their signature token sets (the 0019 normalization: case, card name, digits, punctuation removed) have **Jaccard overlap ≥ 0.45**; and
   - they agree on **every fact-bearing column** — `kind`, `cap_hkd`, `threshold_hkd`, `quota_n`, `register_by`, `post_within_days`, `anchor`, `anchor_days`, `period`, `exclusion_key`, `ccy_scope` — and on the **set of number tokens in `text`** (so "1%" can never merge with "1.95%" or "2%").
   Exact template clones still merge — identical signatures score 1.0 — but only when the gate passes too, which closes a latent over-merge in the old definition where digit-stripping made "cap of HK$300" and "cap of HK$500" share a signature.
2. **Families are connected components** of the gated-similarity graph (union-find). Field agreement is an equivalence relation, so every member of a family provably shares the same structured facts; the threshold only controls how far the *wording* may drift inside that guarantee.
3. **Representative and sibling semantics are unchanged** ([0019](0019-search-terms-clause-family.md) §2–§4): the fused-best member represents the family, `sibling_term_ids` lists corpus-wide active members, and `limit` / `total` count families.

Corpus calibration (63 terms, `grouping-eval-result.json`): at 0.45 the merges are the three same-issuer template groups plus a nine-term cross-issuer `ccb_fee` paraphrase family and two same-issuer register/settlement pairs — all field-consistent. The four `ccb_fee` wordings left out (aeon, boc, dbs, mox) are precisely the ones carrying extra fact nuances — refund inclusion, a UnionPay split rate, a different processing trigger. With the gate, the threshold is a recall knob, not a safety mechanism: lowering it cannot merge across a structured-fact boundary.

## Consequences

- "Family" loosens from *identical clause text* to *same clause concept with identical structured facts*. `sibling_term_ids` now asserts: same kind, same amounts, same period, same scope, same numbers — wording may differ. A text-level nuance with no structured column (e.g. SCB's "not applicable to Smart Credit Card" network restriction) can still ride inside a family — siblings are pointers a caller must dereference with `get_term`, never claims of interchangeable coverage.
- The corpus-wide sibling lookup now runs an O(n²) pairwise comparison per call — trivial at ~60 rows; revisit if the terms table grows by an order of magnitude.
- The eval gains a `thr_gated` arm mirroring shipped semantics; `grouping-eval-result.json` records the sweep evidence behind 0.45.
