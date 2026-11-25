-- Curated query-expansion vocabulary (ADR 0023): a surface form contained
-- in a caller's query contributes English retrieval tokens to both arms.
-- Curated like aliases — never served as a fact.
CREATE TABLE search_glosses (
  surface TEXT PRIMARY KEY,
  gloss TEXT NOT NULL
);
