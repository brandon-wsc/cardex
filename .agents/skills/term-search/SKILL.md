---
name: term-search
description: Cardex term-search machinery — eval and rebuild the BGE-M3 Vectorize index behind search_terms and search_cards. Use when working on search_terms, search_cards, scripts/term_search_*.py, scripts/card_search_eval.py, term-index-sync.ts, or the cardex-terms index.
---

# Term search — eval and index sync

`search_terms` (experimental, [ADR 0014](../../../docs/adr/0014-semantic-term-search.md)) discovers candidate Terms by first expanding the query with curated vocabulary — `search_glosses` surfaces plus card/tag aliases found in the query resolve to English tokens appended to the text both arms see ([ADR 0023](../../../docs/adr/0023-search-terms-query-expansion.md)) — then fusing two retrieval arms: a dense BGE-M3 `cardex-terms` Vectorize index over `"{card_name} {kind} {text}"` and a D1-local FTS5 lexical arm (`terms_fts`, enriched with card/tag-path aliases), joined by reciprocal rank fusion, then revalidating every hit against D1 at request time ([ADR 0018](../../../docs/adr/0018-search-terms-lexical-arm.md)). Both indexes store pointers only — vector id = doc id (term id or card id, per `doc_kind` metadata; `terms_fts.term_id` = term id) — and term text is never served from either.

Read ADR 0014 (contract) and [ADR 0015](../../../docs/adr/0015-term-index-sync.md) (sync design) before changing the tool, the index, or the document/hash format.

## Layout

| Piece | Where |
|-------|-------|
| Manual eval | `scripts/term_search_eval.py` (+ `term-search-eval-cases.json`, `term-search-eval-stress-cases.json`) |
| Grouped-pipeline eval | `scripts/term_search_grouping_eval.py` (+ `term-search-grouping-eval-cases.json` — `enum_ids` enumeration cases) — mirrors the shipped fused+grouped path (ADR 0020), reports enum coverage/slot metrics |
| Card-discovery eval | `scripts/card_search_eval.py` (+ `card-search-eval-cases.json`) — the ADR 0024 spike; offline recall over card summary docs |
| Shipped-path eval | `packages/mcp-worker/src/term-search-prod-eval.ts` — `pnpm eval:prod` hits a live `/mcp` (`MCP_URL` override; local dev needs `"remote": true` on `TERMS_INDEX`), reports rep vs sibling-reachable recall, per-language, enum coverage |
| Index builder | `scripts/term_search_index.py` |
| Offline tests | `python3 -m unittest discover -s scripts -p 'test_term_search*.py'` |
| Worker reconcile | `packages/mcp-worker/src/term-index-sync.ts` (+ `.test.ts`) — cron every 15 min |
| Lexical arm | `packages/mcp-worker/src/term-fts.ts` (+ `.test.ts`), `migrations/0008_terms_fts.sql` — FTS5 index rebuilt from D1 on apply + reconcile |
| Writeup | `docs/vectorize-rag-research.md`, `docs/term-search-design.md` |

## Eval

```bash
python3 scripts/term_search_eval.py                   # lexical baseline vs pinned local seed — fully offline
python3 scripts/term_search_eval.py --provider ollama # add dense recall (needs ollama serve + pulled bge-m3:567m-fp16)
python3 scripts/term_search_eval.py --help            # --remote, --card-id, --as-of, case-set options
python3 scripts/term_search_grouping_eval.py          # shipped pipeline mirror: RRF -> gated clause families -> enum coverage (ollama serve required)
```

## Manual index rebuild

```bash
pnpm migrate && pnpm seed                # local D1 must be loaded first
ollama serve &                           # plus `ollama pull bge-m3:567m-fp16` once
python3 scripts/term_search_index.py     # reads local D1, emits:
#   scripts/out/terms-vectors.ndjson  -> wrangler vectorize upsert cardex-terms --file ...
#   scripts/out/stale-vector-ids.txt  -> wrangler vectorize delete-vectors cardex-terms --ids ...
```

- `--remote` reads prod D1 instead of local; the seed export is the offline fallback.
- `--provider cloudflare` re-embeds with the Worker's own implementation — the deployed index was Ollama-built; serving implementations are not numerically identical, so re-embed once so index and query path match (ADR 0015).
- `--check-stale` diffs live index ids via `wrangler vectorize list-vectors` — the only orphan sweeper, since the binding exposes no `listVectors`. Liveness covers both doc kinds (terms ∪ cards) — card docs share the index (ADR 0024), so a healthy card vector is never a delete candidate. The list-vectors side is always the live (prod) index, so the delete list is only trustworthy when `--source` matches the D1 behind that index — a stale `--source seed` snapshot flags post-export docs as orphans.
- Uploading needs owner-authenticated wrangler; an agent can build the artifacts but the owner upserts.

## Invariants — changing either side breaks sync

- **Provisioning requirement:** `doc_kind` must exist as a metadata index on the index (`wrangler vectorize create-metadata-index cardex-terms --property-name doc_kind --type string`) — both arm filters key on it and Vectorize only filters on indexed properties. An unindexed `doc_kind` still answers `getByIds` — the reconcile reports `unchanged`, nothing errors — but `{doc_kind:"card"}` silently matches nothing (`search_cards` always empty) and `{doc_kind:{$ne:"card"}}` matches everything (card docs leak into the term arm and drop at hydration as `dropped_ids`). Prod hit exactly this in 2026-11.
- Document `"{card_name} {kind} {text}"` and its sha256-utf8 `embed_hash` are byte-identical between `term_search_eval.py`/`term_search_index.py` and `term-index-sync.ts`; `EMBED_BATCH = 16` on both sides. `doc_kind` in stored metadata must also match what the reconcile expects for that doc's kind — doc-text, hash, or doc-kind drift each make the 15-minute sweep re-embed the doc every run. The card document shape is shared with `scripts/card_search_eval.py`'s `card_doc` (see the `term-index-sync.ts` header).
- A `cards` rename re-embeds all of that card's terms (card_name is inside the document) — the approve hook marks them in `search_index_dirty`.
- Coverage is layered: inserts/content-drift reconcile by the cron hash sweep; deletes only by dirty marks; orphan index ids only by `--check-stale`.
- `search_terms` fails closed when the **dense** arm fails (`search_unavailable`); the **lexical** arm is fused augmentation, not fallback — its absence or failure degrades to dense-only with a logged error, and lexical-only hits return `similarity: null`. The **expansion** stage (`expandQueryOrOriginal`) is also optional augmentation — a failed `search_glosses`/alias lookup degrades to the raw query with a logged error, and expansion internals are never echoed. `similarity` is a raw retrieval signal — never a fact and never a relevance guarantee.
- After hydration, surviving terms group into **clause families** ([ADR 0020](../../../docs/adr/0020-search-terms-gated-clause-family.md), superseding ADR 0019's exact signatures): signature-token Jaccard ≥ 0.45 proposes a merge; the gate requires a different card (component-level, so transitivity can't smuggle a same-card pair) plus identical `GATE_FIELDS` values and identical text number tokens. The partition is **materialized** in `clause_family` — rebuilt by `rebuildDerivedState` post-apply and on each reconcile tick over terms active at rebuild time; a hit with no row is a singleton family ([ADR 0026](../../../docs/adr/0026-materialized-clause-family.md)). One representative per family is returned — the member earliest in the fused order; the rest list as `sibling_term_ids` — corpus-wide active members, so a `card_id` scope or retrieval miss does not hide them. `total` counts families, not rows.
