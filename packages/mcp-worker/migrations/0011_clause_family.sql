-- Materialized clause-family partition (ADR 0026). Derived state, not a
-- fact: not patchable (outside FACT_TABLES), cleared on seed reload, never
-- exported into seed/seed.sql. Written by rebuildClauseFamilies over the
-- terms active at rebuild time; family_id is the family root (lowest
-- member id). A term with no row groups as its own family.
CREATE TABLE clause_family (
  term_id   TEXT PRIMARY KEY REFERENCES terms(id),
  family_id TEXT NOT NULL
);
CREATE INDEX idx_clause_family_family ON clause_family (family_id);
