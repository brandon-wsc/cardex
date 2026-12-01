---
name: verify-index-sync
description: Model-checks the search-index reconcile in packages/mcp-worker/src/term-index-sync.ts — that an apply batch's dirty mark survives until a reconcile classifies it, and that a quiescent index matches D1. Use when editing reconcileSearchIndex, the search_index_dirty drain, or the apply-time dirty mark in maintain.ts.
---

# Index sync — a mark is classified, or it is still queued

`reconcileSearchIndex` in `packages/mcp-worker/src/term-index-sync.ts` reads `search_index_dirty`, deletes the vectors of docs the snapshot saw gone from D1, sweeps every live doc by `embed_hash`, then drains the rows it snapshotted. The sweep is the floor for a live doc. Deletion has none. Vectorize exposes no `listVectors`, so a deleted doc's vector is removed only because a mark named it, and the table's `PRIMARY KEY (doc_kind, doc_id)` means a re-mark overwrites that row rather than sitting beside it. The drain keeps the replacement only because it matches the snapshotted `queued_at`.

The check reads the source for facts — the dirty `SELECT`, the drain `WHERE` and which row its `.bind` passes, the `INSERT OR REPLACE` inside the apply batch, that `decideProposal` commits facts and marks in one `db.batch`, the `crypto.randomUUID()` stamp, which tables `CARD_DOC_MARKS` and `termIdsForPatch` mark docs for, and the primary key — then runs a TLA+ model of the reconcile through `tla-checker` (a WASM model checker; `pnpm install` is the whole toolchain, no Java). Which spec it runs depends on the drain. An exact-tuple `WHERE` runs `IndexSync.tla`, which must pass. A `WHERE` on `doc_id` with no `queued_at` runs `IndexSyncDrainById.tla`, which must produce exactly the findings that shape predicts.

## Run

From the repo root:

```bash
node .agents/skills/verify-index-sync/check.mjs   # or: pnpm verify:index-sync
```

Exit 0 means the drain matches the snapshotted triple and the model proves all three properties. Exit 1 prints the violating trace in the code's words — one per predicted finding under the regressed drain, the checker's single trace under the exact-tuple drain. Exit 2 means a source fact could not be read, the code has a shape no spec models, or the model no longer produces the findings the code predicts. Re-read `reconcileSearchIndex` and `dirtyMarkStatements` before moving the sync commit.

## How to read a failure

- `remark-wiped`: the drain deleted a row whose `queued_at` it never read. A re-mark that replaced the snapshotted row during the run is gone, and no run classified it.
- `orphan-vector`: a deleted doc's vector that no later reconcile can reap. The mark that named it was deleted along with an older one, and the binding cannot list index ids. The latch fires on the wipe itself, so the shortest printed trace can end converged — the variant that leaves a live vector behind exists one landing deeper, which is why `MaxGen` is 3.

A finding name outside these two cannot appear — the check only reports invariants it maps. A violation the code shape does not predict is exit 2, not a finding.

`Converged` has no finding name. It must hold under the exact-tuple drain, and a failure there is exit 1: the code reads as the safe shape and the model disagrees. Under the by-id drain it fails too — on the `remark-wiped` trace, and on any trace that ends quiescent with the index out of step with D1. That failure is a quiescent read of the lost mark, not a third harm and not spec drift. Do not read it as the model conflating the two floors.

A missing expected finding means this skill no longer matches the function. Re-read `reconcileSearchIndex` before moving the sync commit.

## Coverage

Checked against commit `1173d02d8a3d9d97999109b26993692d1014802b`. The skill first landed in the child of `76b7f07b139ce05270a7c1aeae1daa93aadfb1a5`.

Covers `reconcileSearchIndex` from the dirty read to the drain, plus the apply batch that lands the mark. The dirty `SELECT` and the live-doc reads are two actions, so a batch landing between them is modeled — the run carries `snap` older than `snapLive`. One doc, two appliers, one reconcile at a time, three generations, one row per `(doc_kind, doc_id)`. `remark-wiped` shows at generation 2; `orphan-vector` needs the third — a live re-mark wiped after a later delete. A trace that needs a fourth landing is outside the bound.

A fact write that never touches `dirtyMarkStatements` — an owner console edit, a future code path — is modeled as `AdHocWrite` plus the `floorDebt` ghost: the sweep must heal it before the state counts as quiescent. A mark-less delete is not modeled, and that is honest: nothing can name the vector of a doc the index cannot list, so no floor exists to demonstrate. A mark-less *update* to a live doc is not modeled either: `live` is a set, not a versioned map, so an edit that keeps the doc live stores nothing the sweep could be asked to heal. Whether the real sweep catches it turns on `embed_hash`, which this model does not carry.

`WHERE doc_id = ?` and `WHERE doc_kind = ? AND doc_id = ?` are different text, and the check logs which it found. Both run `IndexSyncDrainById.tla`. Lumping them is valid only because `Kinds` is a singleton. A future spec with two kinds would have to split them, since a by-id drain can delete the other kind's row and a by-kind drain cannot.

Two things an edit might look like and not be. A reorder that runs the sweep before `deleteByIds` does not fail `Converged` here. Both steps decide from the same snapshot, so which runs first changes no bit the model stores, and the checker confirmed it on the reordered spec: all three invariants held. The claim that a same-run delete leaves a live-at-snapshot doc's vector removed does not survive contact with the model. And a second concurrent reconcile is invisible to this check. Both specs assume one run at a time because `scheduled` fires one `waitUntil` per cron, and the check does not parse `index.ts` for a second call.

Not modeled, and named so a pass is not read as covering them:

- Vectorize failure modes. `deleteByIds` and `upsert` throwing, partial batch success, propagation delay. A throw skips the drain and the next tick redoes idempotent work. A run that stops mid-way leaves its marks, which the invariants already treat as not quiescent.
- Embedding failure. A short embed response or mixed dimensions throw before the drain, so the marks stay. Same end state as a binding being absent.
- The `embed_hash` sweep's own interleavings. `getByIds`, `embedBatched`, and `upsert` are three awaits in the code and one action here. A landing between them cannot be lost. The drain has not run, and the sweep already decided its upsert set from the snapshot. Hash mismatch, a missing `doc_kind` on a pre-0024 vector, cold start of card docs, and format drift between the worker and `scripts/term_search_index.py` are sweep-internal. They can cost an extra embed. They cannot orphan a vector.
- `doc_kind` collisions. Both kinds share vector ids and `deleteByIds` takes bare ids. A term id equal to a card id would let one doc's delete remove the other's vector. The id scheme makes that unreachable, and proving a string prefix is not a concurrency property. `Kinds` stays a singleton so the spec is not read as having checked it.
- Batch chunking. `D1_DELETE_BATCH` of 33 and `VECTORIZE_MUTATE_BATCH` of 1000. A mark cannot be lost between chunks under the exact-tuple drain, and under the by-id drain it is lost on the first chunk that contains the doc.
- Other writers of `search_index_dirty` — `amendProposal`, `withdrawProposal`, `rebuildDerivedState`, or a new function. The table may be named only inside `dirtyMarkStatements` and `reconcileSearchIndex`; a mention anywhere else in `src/` is exit 2, so a new write path cannot slip past as an unlisted name.
- `rebuildDerivedState`, `terms_fts`, `clause_family`, `derived_state`, and the ADR 0027 skip gate. Different derived state, different harm, and one the next rebuild heals. The scheduled handler runs the rebuild and the reconcile as two independent `waitUntil`s. They share nothing this model owns.
- The proposal lifecycle `verify-proposal-lifecycle` already checks. This spec starts where that one stops, at the committed batch. Two appliers here are two committed batches, not two contending deciders.
- Rate limits, the HTTP layer, `/admin` auth, and bindings being absent. They gate whether a run starts. They do not change what a run does to a mark.
- Mark volume past `MaxGen`. Real `queued_at` is unbounded. The model caps generations at 3 because the harm shows at 2.

When `term-index-sync.ts` or the apply mark in `maintain.ts` changes after that commit, run this command again. Move the sync commit only after the check still describes the function at the new commit.

## Current result

The drain matches the snapshotted triple, so the result is pass. `IndexSync.tla` proves `MarkNotLost`, `DeleteObserved`, and `Converged` over the exact-tuple shape.

The verified shape: the dirty `SELECT` reads `doc_kind`, `doc_id`, and `queued_at`. The drain is `DELETE FROM search_index_dirty WHERE doc_kind = ? AND doc_id = ? AND queued_at = ?`, bound to the snapshotted row. `decideProposal` pushes `dirtyMarkStatements` into the same `prepared` array the apply `db.batch` consumes, and that statement is `INSERT OR REPLACE` with `queued_at` stamped `iso#uuid` through `crypto.randomUUID()`. The primary key is `(doc_kind, doc_id)`, which is why the `queued_at` match is load-bearing. A timestamp-only stamp would let two marks compare equal, and then even the exact-tuple drain would delete the replacement.

`IndexSyncDrainById.tla` is the same model with the `WHERE` matching on `doc_id` and not on `queued_at`. It produces `remark-wiped` and `orphan-vector`, and `Converged` fails on the `remark-wiped` trace. A re-mark that leaves the doc live is deleted from the index by the stale snapshot and then wiped, so quiescence finds no vector and no mark to rebuild it. That is the same lost mark, not a separate bug.

If a check run reports `remark-wiped` or `orphan-vector` against the exact-tuple drain, either the drain regressed or this skill drifted. Re-read `reconcileSearchIndex`.

## Reading the model

The `.tla` specs and this check's expected findings are the model. Read the specs for the atomicity assumption, one action per await boundary, and the ghost variables (`landed`, `replaced`, `classified`, `orphaned`, `floorDebt`) that make the harm a state predicate. `replaced` is what keeps an `INSERT OR REPLACE` from reading as a lost mark. The overwritten generation was replaced by the schema, not deleted by the drain. For a chart of the state graph or a bug path in a reviewer's words, run the pstack `/statechart` skill on a spec — it needs Java and a `tla2tools.jar` (pin `v1.7.4`, sha256 `936a2620…50e88`; the runner parses that version's SANY output). Plain `java -jar tla2tools.jar -config IndexSync.cfg IndexSync.tla` works as a second opinion on the checker itself.
