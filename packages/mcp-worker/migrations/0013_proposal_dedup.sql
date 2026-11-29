-- Intake dedup for maintainer proposals (ADR 0028). dedup_key is the
-- sha-256 hex fingerprint of a proposal's canonical submitted content,
-- written at propose/amend time. The partial unique index scopes
-- uniqueness to pending rows, so a decision releases the fingerprint with
-- no extra write and an identical resubmission after the owner decides
-- lands as a new proposal. Pre-existing rows keep NULL — SQL cannot hash
-- their content, and no backfill is needed.
ALTER TABLE proposals ADD COLUMN dedup_key TEXT;
CREATE UNIQUE INDEX idx_proposals_dedup_pending
  ON proposals (dedup_key) WHERE status = 'pending';
