-- Apply-time marks for the search-index reconcile, generalized for ADR
-- 0024: doc_kind distinguishes term docs from card summary docs so both
-- ride the same dirty-mark + embed_hash sweep. Existing term marks carry
-- over verbatim as doc_kind 'term'. Ops state, not facts: proposals cannot
-- patch it (not in FACT_TABLES) and it is never exported into seed/seed.sql.
-- queued_at holds `iso#uuid`: the reconcile drains by exact value, so every
-- mark needs a unique token — same-millisecond re-marks must stay distinct.
CREATE TABLE search_index_dirty (
  doc_kind  TEXT NOT NULL,
  doc_id    TEXT NOT NULL,
  queued_at TEXT NOT NULL,
  PRIMARY KEY (doc_kind, doc_id)
);
INSERT INTO search_index_dirty (doc_kind, doc_id, queued_at)
  SELECT 'term', term_id, queued_at FROM term_index_dirty;
DROP TABLE term_index_dirty;
