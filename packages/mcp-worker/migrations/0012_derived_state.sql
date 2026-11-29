-- Derived-state bookkeeping (ADR 0027): fingerprints that gate rebuilds of
-- derived structures — terms_fts today. Not a fact table: outside
-- FACT_TABLES, never exported into seed/seed.sql, and cleared on seed
-- reload via RESET_TABLES like clause_family and search_index_dirty.
CREATE TABLE derived_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
