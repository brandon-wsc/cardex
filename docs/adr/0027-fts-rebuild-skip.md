# ADR 0027 — terms_fts rebuild skips unchanged inputs

- **Status:** Accepted — amends [0018](0018-search-terms-lexical-arm.md) §6. The "whole-table rebuild, not incremental projection" posture stands; this changes *when* the rewrite happens, not how.
- **Date:** 2026-11-29

## Context

0018 §6 syncs `terms_fts` by rewriting it after every `decideProposal` apply and inside every scheduled reconcile tick — unconditional, because a whole-table rewrite cannot drift the way a per-patch projection can. The posture is right; the cost model is not. The reconcile runs every 15 minutes and most ticks change nothing a doc depends on, yet each one pays `DELETE` + re-`INSERT` of the entire corpus — O(corpus) writes per cycle. At ~60 rows this is noise; at corpus scale it is D1 write-quota burn with zero benefit, and the apply path makes the approver wait on it.

0015's `reconcileSearchIndex` already demonstrates the pattern: a content hash decides whether work is needed (`embed_hash` on every vector doc). The same trick applies upstream of the rewrite.

## Decision

1. **A `derived_state(key, value)` table holds rebuild fingerprints.** Derived state, not a fact: outside `FACT_TABLES` (proposals cannot patch it), never exported into `seed/seed.sql`, cleared on seed reload via `RESET_TABLES` like `search_index_dirty` and `clause_family`. `meta` was rejected as the home: `meta` is an exported fact (`seed_as_of` rides in `seed.sql`), and an imported fingerprint could tell a fresh database its never-populated index is current.
2. **`rebuildTermsFts` fingerprints the generated docs.** The hash covers a doc-format version (`ftsdoc-v1`), each `term_id`, and its doc — a tokenizer or doc-shape change bumps the version and forces one rebuild, mirroring the reconcile's format-version posture.
3. **Skip requires hash match and row-count match.** The stored fingerprint is trusted only together with `COUNT(*)` on `terms_fts`; a truncated or count-drifted table cannot skip. The guarantee is scoped to gross drift — content-level tampering with derived tables is outside the threat model, the same trust already placed in `search_index_dirty` and `clause_family` (their only writer is this codebase, and the apply/cron batches are atomic). On rewrite the fingerprint lands in the same `db.batch` as the `DELETE`/`INSERT`s — atomic, so a fingerprint can never exist without the rows it describes.
4. **The rewrite itself is unchanged.** When inputs did change, the whole-table `DELETE` + re-`INSERT` of 0018 §6 runs as before — the gate decides whether it runs, not what it does.

## Consequences

- A zero-change reconcile tick or apply writes nothing to `terms_fts`. The gate still pays the doc-input reads, doc generation, and two bookkeeping reads — the corpus-wide *writes* drop to zero, which is the part that burns quota and makes the approver wait.
- A failed apply-time rebuild still self-heals on the next tick; the skip gate makes that sweep cheap rather than removing it.
- `rebuildTermsFts` returns `{ terms, skipped }`; the rebuild log line reports `(unchanged — skipped)`.
- `derived_state` is reusable: the same gate fits `rebuildClauseFamilies` when its clustering cost matters.
