# ADR 0034 — Business-date shape is a schema CHECK

- **Status:** Accepted
- **Date:** 2026-12-02
- **Supersedes:** the malformed-date residual in [0029](0029-facts-check-constraints.md)

## Context

ADR 0029 mirrors every data-check rule that SQLite can express as a CHECK. Its ordering checks compare text, so a value such as `2027-13-40` can still pass. That residual was accepted only until a later decision added the date-shape rule to the published set.

ADR 0033 added that rule. `scripts/data-check.mjs` now rejects a date-only fact value unless `date(column)` returns the same text. Decision 1 of ADR 0029 then requires a DDL twin. Orphan foreign keys and alias joins stay advisory because a CHECK cannot express them. A calendar-date predicate can.

## Decision

1. **Date-only fact columns and `meta.seed_as_of` are CHECK constraints.** `0016_business_date_checks.sql` rebuilds `rates`, `terms`, `card_fees`, and `meta`. Each date column allows NULL or a text value for which `date(column) = column`. `meta.seed_as_of` uses the same predicate. The data-check rules are `ddlEnforced`.
2. **This closes only the date residual.** ADR 0029's mirror rule, its other checks, and its apply-time posture for those older rules stay as written.
3. **Intake rejection stays.** `propose_change` and `amend_proposal` still reject a bad business date as `invalid_patch` before apply ([ADR 0033](0033-business-dates.md)). The CHECK covers seed loads, the migration copy, and any write that skips intake.

## Consequences

- A malformed date can no longer land through `pnpm seed`, the migration copy, or a direct D1 write. The same predicate is the audit query and the schema guard.
- A violating prod row fails the deploy. The precondition is unchanged: `pnpm export-seed`, then `pnpm data:check`, and fix violations through the proposal loop before merging.
- Proposal intake remains stricter than the CHECK for the caller, because it uses the Worker date parser. A value that passes intake still passes the CHECK.
