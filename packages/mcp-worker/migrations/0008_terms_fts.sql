CREATE VIRTUAL TABLE terms_fts USING fts5 (
  term_id UNINDEXED,
  doc,
  tokenize = 'unicode61'
);
