-- Intake dedup for maintainer proposals (ADR 0028). dedup_key is a
-- sha-256 fingerprint of the canonical submitted content, written at
-- propose/amend time. The partial index scopes uniqueness to pending
-- rows, so a decision releases the fingerprint with no extra write.
ALTER TABLE proposals ADD COLUMN dedup_key TEXT;
CREATE UNIQUE INDEX idx_proposals_dedup_pending
  ON proposals (dedup_key) WHERE status = 'pending';
