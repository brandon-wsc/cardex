-- Widen the intake-dedup window to in-flight rows (ADR 0028). The
-- 'approved' decide claim is reversible, not a decision: a retry inside
-- the claim->apply window must collapse onto the in-flight row, and a
-- failed apply's release back to pending must always re-enter the index.
DROP INDEX idx_proposals_dedup_pending;
CREATE UNIQUE INDEX idx_proposals_dedup_inflight
  ON proposals (dedup_key) WHERE status IN ('pending', 'approved');
