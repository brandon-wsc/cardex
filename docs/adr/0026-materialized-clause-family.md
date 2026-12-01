# ADR 0026 — Materialized clause-family mapping

- **Status:** Accepted — promoted by [0032](0032-search-discovery-stable.md); extends [0014](0014-semantic-term-search.md); supersedes the "computed at request time" posture in [0019](0019-search-terms-clause-family.md) §1. The family definition (0019 §1 as gated by [0020](0020-search-terms-gated-clause-family.md) §1–§2) and representative semantics (0019 §2–§4) stand.
- **Date:** 2026-11-29

## Context

`search_terms` grouped surviving hits at request time by clustering the **entire active terms corpus** — every call read all in-window `terms` joined to `cards`, then ran the gated union-find. The corpus-wide read was deliberate: `sibling_term_ids` is a completeness guarantee, and single-linkage bridging means the partition itself depends on terms the retrieval arms never nominated (0019 §3).

At ~60 rows that scan is trivial, but it is derived state recomputed identically on every request. Facts change only through the propose→approve→apply loop — a single choke point — and the deployment already accepts scheduled freshness for derived state (`terms_fts`, the `cardex-terms` Vectorize index, [0015](0015-term-index-sync.md)). Materializing the partition moves the same computation to write/reconcile time and makes the read path two indexed lookups.

The blocker for any fixed partition is `as_of`: the clustering corpus is "terms active at the request's `as_of`", so a term can only bridge two others into one family while it is itself in-window — the partition is a function of the date. Enumerating every epoch between effective-window boundaries would reproduce request-time semantics exactly, but callers exercise `as_of` for window checks (is this offer active), which the read-time filter already answers exactly — no UAT journey asks for historical family reconstruction. The deferred middle ground: materialize the *current* partition only.

## Decision

1. **A `clause_family(term_id, family_id)` table holds the current partition.** It is derived state, not a fact: outside `FACT_TABLES` (proposals cannot patch it), cleared on seed reload like `search_index_dirty`, and never exported into `seed/seed.sql`. `family_id` is the family root — the lowest member id, matching `clauseFamilies`' union-find survivor rule.
2. **The partition is computed over terms active at rebuild time** — the same corpus the runtime version clustered for a default `as_of` (today) request. A term that was inactive at the last rebuild has no row; a hit on such a term is its own family (singleton fallback).
3. **Rebuilds ride the existing derived-state machinery.** `decideProposal` runs `rebuildClauseFamilies` after the apply batch, alongside `rebuildTermsFts` — unconditional, since a `cards` rename or a fact-column edit can rewire families as surely as a `terms` patch. The scheduled reconcile rebuilds on every tick, which is what catches *passive* expiry: a date rolling past `effective_to` produces no write event, so no apply ever fires.
4. **Read path is two indexed lookups.** Surviving hits resolve `family_id` from the table; one representative per family, earliest in the fused order, as before. `sibling_term_ids` is every *other active* member of those families — the table is joined back to `terms` and filtered by the request's `as_of` window, so listed members stay exact under any `as_of` even though the partition is the current one. `limit`/`total` still count families.

## Consequences

- `search_terms` no longer scans the terms corpus or runs clustering per request; grouping is a join on `clause_family`.
- **The sibling-completeness guarantee is scoped to the current partition.** For a non-default `as_of`, membership reflects the grouping as most recently rebuilt, not the grouping that date's corpus implied — under-reporting (a past-active term with no row) and over-merging (a family formed after that date) are both possible, while the window filter on listed ids remains exact. This is written into the PRD §5/§6 rows. If a historical-as_of journey ever materializes, the upgrade path is epoch-keyed rows (`epoch_start`, `epoch_end` on each assignment — finitely many partitions, one per interval between boundary dates), a pure internal change with no read-contract delta.
- A just-expired term can keep bridging until the next reconcile tick — at most one cron interval of over-merge, self-healing.
- `clauseFamilies` keeps its unit specs unchanged; the same function now runs inside `rebuildClauseFamilies` at write/reconcile time instead of inside `searchTerms` at request time.
