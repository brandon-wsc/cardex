# ADR 0029 — Facts-integrity rules enforced as D1 CHECK constraints

- **Status:** Accepted — malformed-date residual superseded by [0034](0034-business-date-checks.md)
- **Date:** 2026-11-30

## Context

Issue #111: behavior tests can be green while bad facts still land through propose→approve→apply. `rates` carried only the `kind` enum CHECK and foreign keys — a non-positive `value`, a `unit` inconsistent with `kind`, or an inverted `effective_from`/`effective_to` window all inserted cleanly, and `terms`/`card_fees` had the same window hole. `scripts/data-check.mjs` already queries for exactly these violations, but it runs at load/check time — advisory, never a write boundary.

## Decision

1. **The schema mirrors the data-check rule set — no more, no less.** `0015_facts_checks.sql` rebuilds `rates`, `terms`, and `card_fees` (SQLite cannot ALTER a CHECK) and adds: `rates.value > 0`; the `unit`↔`kind` mapping (`rebate_percent` → `percent`; `points` → `points_per_hkd`/`hkd_per_mile`/`hkd_per_point`, the set `score_candidates`' `POINTS_UNIT_FORMULAS` interprets); an ordered-window CHECK on all three tables when both bounds are set; `exclusive_group`⇔`priority` pairing and integer `priority` on `rates`. Every rule that gains a DDL guard is flagged `ddlEnforced: true` in `data-check.mjs`, whose selftest then proves the guard by planting a violating write. Rules without a DDL twin (orphan references, alias→tag/card joins) stay advisory-only — FKs already cover the orphans at write time; the queries remain the cross-check.
   - **SQLite TEXT sorts above every number**, so `value = 'abc'` would pass `value > 0` — and proposal patches arrive as JSON, so a stringly-typed value could land silently. The positivity and `fee_hkd` CHECKs therefore also require `typeof(x) IN ('integer','real')`, and the data-check rules were tightened to match — the mirror stays in sync rather than the schema out-stricting the gate.
2. **The unit list is frozen into the schema on purpose.** A new points unit now costs a rebuild migration, not just a line in `POINTS_UNIT_FORMULAS` — accepted because unit changes are rare and every migration passes owner review anyway. The alternative (schema allows any unit, data-check stays advisory) leaves the hole the issue exists to close.
3. **No bound beyond the published rules.** `rebate_percent` gets no ≤100 cap and `value` gets no upper limit — the data-check rules do not claim one, and marketing reality ("200% welcome offer") makes a cap a domain judgment the schema should not pre-empt.
4. **Apply-time enforcement is the boundary; intake stays lint-free.** `propose_change`/`amend_proposal` still accept a patch that violates a CHECK — it fails at apply inside the one `db.batch`, the claim releases back to `pending`, and the owner sees `apply_failed` on a proposal that cannot land. A mirrored intake lint is deferred work, not part of this change.
5. **The migration copy is the prod gate.** `INSERT INTO rates_new SELECT … FROM rates` runs the new CHECKs against existing rows, so a violating prod row fails the deploy. Precondition: `pnpm export-seed` then `pnpm data:check` against the prod snapshot before merging; violations are fixed through the proposal loop first, never by relaxing the CHECK.

## Consequences

- A bad fact can no longer reach D1 through any path — proposal apply, migration copy, `pnpm seed`, or manual `wrangler d1 execute` all hit the same CHECKs.
- The worst case on a violating approved proposal is visible, not silent: batch rolls back atomically, claim releases, proposal sits `pending` with a failed apply for the owner to reject or amend.
- `score_candidates`' `points_unit:<unit>` unknown path is unreachable for D1-backed rates; it stays as drift insurance in case the CHECK list and `POINTS_UNIT_FORMULAS` ever diverge.
- Child-FK offload (rate_tags / rate_terms / term_merchants) follows the 0007 pattern — no statement ever runs with a pending FK violation.
- Same-class residual, accepted: window bounds are TEXT compares, so malformed dates (`2027-13-40`) can satisfy the ordering CHECK; `terms.cap_hkd`/`threshold_hkd` have no data-check rule at all and got no CHECK here. Closing either means adding *new* rules to the published set — a separate decision, not silent scope.
