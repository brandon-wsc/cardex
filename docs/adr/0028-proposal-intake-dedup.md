# ADR 0028 — Proposal intake dedup by content fingerprint

- **Status:** Accepted
- **Date:** 2026-11-30

## Context

The maintenance agent submits `propose_change` in legitimate bursts and retries an identical call on timeout. Intake inserted unconditionally, so every retry stacked another `pending` row for the owner to triage. Three constraints pinned the shape: the caller is an AI that may not mint a stable idempotency key across retries; workerd serves concurrent requests, so a check-then-insert pair races; and the PRD already says "a fix after rejection is a new proposal," which bounds how far dedup may reach.

## Decision

1. **`proposals.dedup_key` is a sha-256 hex fingerprint of the canonical submitted content** — `{proposed_by, summary, evidence_url, excerpt ?? null, patches}`, serialized with object keys sorted recursively and array order kept (patch order is semantic; key order is not). Strings are verbatim, so "identical" means exactly identical fields — never near-duplicate matching, which stays a review-side concern.
2. **Uniqueness is a partial index, `WHERE status = 'pending'`.** The status state machine scopes the dedup window: pending rows hold fingerprints and decided rows release them with zero writes. An identical resubmission after the owner decides is a new proposal — content may legitimately recur when a fact flips back.
3. **The index, not the read, is the correctness mechanism.** `proposeChange`'s gate order is static bounds → fingerprint fast-path → queue cap → patch validation → `INSERT OR IGNORE`. A concurrent twin that wins the index leaves our insert ignored, and a re-SELECT (`latestFingerprintHolder`, any status) answers with the winning row's id rather than sniffing an error string.
4. **The response carries `deduplicated` and `status`.** A dedup hit returns the existing `proposal_id` with `deduplicated: true`; `status` echoes the row's actual status so a hit on a row that raced to decided self-explains.
5. **`amendProposal` recomputes the fingerprint inside its conditional `UPDATE`**, so a pending row's `dedup_key` always hashes its current content. Amending a row into content identical to another pending proposal violates the index and fails `invalid_proposal` naming the twin.

## Consequences

- A timeout retry never pays patch validation or hits the queue cap — it gets the stored answer back.
- A retry that lands *after* a decision stacks a new pending row by design: the owner sees and rejects a visible duplicate rather than an identical re-proposal being silently swallowed.
- `getProposal` now exposes `dedup_key` via `SELECT *` — accepted as harmless audit transparency.
- Pre-migration rows carry `dedup_key = NULL` (no backfill — SQL cannot hash their content): a retry of a pre-migration proposal stacks once, then dedups thereafter.
- One extra indexed SELECT on every fresh submission is the cost of retries that never re-derive a verdict against today's schema.
