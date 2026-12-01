# ADR 0024 — Semantic card discovery over card summary docs

- **Status:** Accepted — promoted by [0032](0032-search-discovery-stable.md); extends [0014](0014-semantic-term-search.md); §7 cites the pre-rename `term_index_dirty` — the generalized table shipped as `search_index_dirty` (migration 0010)
- **Date:** 2026-11-25
- **Amends:** [0014](0014-semantic-term-search.md) decision 1 — "Terms are the only semantically searchable record" — narrowly, for Card discovery only. Cards remain structured/direct-id for their fact reads; this adds a discovery path, not a second facts surface.

## Context

Card discovery today is alias-gated: `resolve_alias` matches curated surfaces, `lookup_rates` needs a `tag_id`/`issuer`/`card_ids` hook, and `score_candidates` is a scoring tool, not a finder. There is no `list_cards`. A caller whose query carries no curated anchor — "嗰張紅色嘅滙豐卡", "出糧", "唱K", "交稅" — has no path to a card id. Worse, curated coverage is unverifiable: aliases are maintained against imagined phrasings, and ADR 0016's privacy gate means production never tells us which surfaces callers actually use.

An eval spike (`scripts/card_search_eval.py`, 26 hand-labelled cases — 20 unanchored positives + 6 negatives, results in `scripts/out/card-search-eval-translate.json`) measured retrieval over per-card summary docs on the pinned prod corpus:

- lexical over card docs (the curated-vocabulary proxy): recall@5 **0.283**, Cantonese **0.125** — the alias gap is real, not a test artifact
- dense bge-m3 over the same docs: recall@5 **0.835**, Cantonese **0.815**, hit@5 0.9 — cross-lingual embedding covers the gap with zero curated vocabulary
- **query translation is net negative**: appending a local-model English rendering dropped recall to 0.753 (yue 0.713); the verbose translation dilutes the query centroid. Set aside; the literature warning that online translation cannot be quality-checked is confirmed on our own corpus.
- **term-rollup is a different signal, not a voting arm**: top-10 term hits grouped by `card_id` scored 0.52 alone and *hurt* under naive RRF fusion (0.82 < 0.835), but it is what surfaces cards for condition-level queries (octopus, e-wallet, insurance) whose vocabulary lives in term text, not card docs.

Residual risks are the same family as `search_terms`: all dense arms return candidates for 6/6 no-answer cases — discovery is honest only if empty means "nothing survived revalidation", never "no such card exists". Dense misses concentrate where gold vocabulary sits in term text (card-octopus, card-ewallet) — a doc-granularity gap, not an arm problem; rate docs are a later step if eval demands.

## Decision

1. **`search_cards(query, as_of?, issuer?, tag_id?, limit?, detail?, min_similarity?)` is a new public read tool** on `/mcp` and `/maintainer`, parallel to `search_terms` — same parameter family, learned once. It discovers cards by free-text query; every hit is a pointer plus evidence — never a ranking of "best" cards and never an answer. Retrieval is a **single dense arm**: the spike measured no fusion lift for a lexical card-doc arm (0.835 vs 0.835) and card docs already carry alias surfaces, so a lexical arm is deferred alongside rate docs pending eval demand.

2. **Chunk = one card summary doc per card.** The embedded text is derived from structured fields — `"{name} {issuer} {network} credit card; {fee and waiver phrase}; {value}% {unit} on {tag labels}; also known as {alias surfaces}"` — English-canonical per [0003](0003-facts-language.md), with `alias_cards` surfaces included because they are existing curated facts (the same enrichment [0018](0018-search-terms-lexical-arm.md) applies to lexical docs). No invented zh gloss text enters docs — the measured cross-lingual recall makes it unnecessary.

3. **Docs live in the existing `cardex-terms` index with `doc_kind` metadata** (`"term"` / `"card"`). One binding, one query path. `doc_kind` is enforced twice: the ANN query filters on it so card docs never compete for `search_terms` top-k (nor term docs for `search_cards`), and hydration re-verifies it as a hard gate — index metadata is never trusted. The index still stores pointers, never facts — card doc text is derived, not stored or served.

4. **Every hit is revalidated against D1 at request time.** `issuer` (alias-resolved, same resolution path as `lookup_rates`) and `tag_id` scopes are enforced at hydration — a tag-scoped hit requires the card to actually carry a rate on that tag, index-side text is never trusted. `as_of` filters to cards carrying at least one in-window rate — same window logic as `lookup_rates`; a card whose rates are all out-of-window is not a discovery. Unknown scope values echo like `unknown_card_id`/`unknown_tag_id`.

5. **`detail` picks the payload. `"cards"` (default) returns the `get_card` shape plus `matched_evidence` and `fact_counts`; `"candidates"` returns `{card_id, similarity, matched_evidence}` pointers.** `matched_evidence` is the term-rollup signal reframed honestly: the same query's term hits that belong to this card are echoed as `matched_term_ids` so callers can see *why* a card surfaced — thin evidence is visible as thin, which is the sparse-card disclosure. It rides **both** detail values — a candidates-mode hit without evidence is a bare pointer — and is computed by a second ANN query over `doc_kind="term"` run in parallel with the card query, reusing the same query embedding (one embed, two ANN calls). It is never a voting arm in ranking. `similarity` rides every hit as a raw retrieval signal — not a fact, confidence measure, or applicability claim; no calibrated cutoff exists and `min_similarity` is a caller-side floor, same as `search_terms`.

6. **Failure posture mirrors the shipped arm classes.** Hard deps — `embed`, the index, D1 hydration — fail closed to `{ok: false, error: "search_unavailable"}`. Soft deps — query expansion (gloss/alias lookups; a future translation layer), the evidence term-query, and a rerank arm, if added — degrade to the prior stage with a logged error, and the payload echoes `degraded_arms` so callers can see which arms ran. A failed evidence query returns hits with empty `matched_term_ids`, never an error. A degraded path still runs D1 revalidation; degradation can only shrink candidates.

7. **Index sync reuses the dirty-mark machinery, including cold start.** `term_index_dirty` generalizes to a `doc_kind`-aware marker so card-doc rows rebuild on fee/rate/alias/card changes in the same 15-minute reconcile ([0015](0015-term-index-sync.md)). There is no separate backfill procedure: a reconcile that finds no `doc_kind="card"` rows builds all of them, and a newly added card walks the same path. Applying facts to D1 never depends on the index.

8. **No translation arm ships.** The spike measured it as net negative; this ADR records that evidence rather than a feature. A fused (not appended) multi-query variant may be re-evaluated later.

## Consequences

- The Worker gains no new bindings — same `AI` and `TERMS_INDEX`; `doc_kind` distinguishes payloads at hydration.
- `search_glosses` stays unseeded by deliberate choice, not deferral: dictionary expansion is neither free (hand-curated maintenance) nor complete (coverage is unverifiable — the same objection that motivates this tool). Card discovery ships expansion-independent — the eval's 0.815 unscoped-yue recall was measured with no gloss rows at all. If a real zh gap ever surfaces, the remedy under evaluation is a fused multi-query model arm, not a larger dictionary.
- Promotion to Accepted needed the same bar as 0014: real-query evidence that recall holds and an honest no-answer posture. [0032](0032-search-discovery-stable.md) promoted this status to Accepted and closed that bar; the rationale stays here. Retirement deletes the tool and the card-doc rows — D1 is untouched.
- This tool returns candidates with evidence — it never names a best card, and `score_candidates` still owns applicability under caller assumptions.
- Rate-level docs (embedding rate rows so "4% online"-memory queries and condition-vocabulary queries hit directly) are a documented upgrade path pending eval evidence; the spike's miss profile already shows where they would pay.
