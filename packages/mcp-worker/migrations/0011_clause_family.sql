-- Materialized clause-family partition (ADR 0026). Derived state, not a
-- fact: proposals cannot patch it (not in FACT_TABLES), seed reload clears
-- it, and it is never exported into seed/seed.sql. Rows are written by
-- rebuildClauseFamilies — after every applied proposal and on every
-- scheduled reconcile tick — over the terms active at rebuild time.
-- family_id is the family root (the lowest member id, matching the
-- union-find survivor rule in clauseFamilies). A term with no row was
-- inactive at the last rebuild and groups as its own family.
CREATE TABLE clause_family (
  term_id   TEXT PRIMARY KEY REFERENCES terms(id),
  family_id TEXT NOT NULL
);
CREATE INDEX idx_clause_family_family ON clause_family (family_id);
