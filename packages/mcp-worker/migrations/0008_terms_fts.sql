-- ADR 0018: derived FTS5 index over the term document plus curated
-- card/tag-path aliases. Contents are rebuilt from the facts tables by
-- rebuildTermsFts on every proposal apply and every scheduled reconcile —
-- never exported to the seed and never served as facts.
CREATE VIRTUAL TABLE terms_fts USING fts5 (
  term_id UNINDEXED,
  doc,
  tokenize = 'unicode61'
);
