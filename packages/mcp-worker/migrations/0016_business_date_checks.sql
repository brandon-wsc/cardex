-- Rebuilds rates, terms, card_fees, and meta so date-only fact values
-- are calendar dates (ADR 0033, ADR 0034). SQLite cannot ALTER a CHECK.
-- The predicate matches scripts/data-check.mjs: date(column) = column,
-- which rejects both impossible dates and timestamps. Those rules are
-- ddlEnforced there.
--
-- Child rows are offloaded first, same as 0015, because D1 runs with
-- foreign_keys ON and DROP TABLE would otherwise fail.
--
-- The copy into the new tables runs the CHECKs against existing rows.
-- A violating prod row fails the migration. Run pnpm export-seed and
-- pnpm data:check before deploying.

CREATE TABLE _rebuild_rate_tags AS SELECT rate_id, tag_id FROM rate_tags;
CREATE TABLE _rebuild_rate_terms AS SELECT rate_id, term_id FROM rate_terms;
CREATE TABLE _rebuild_term_merchants AS SELECT term_id, merchant FROM term_merchants;
DELETE FROM rate_tags;
DELETE FROM rate_terms;
DELETE FROM term_merchants;

CREATE TABLE rates_new (
  id               TEXT PRIMARY KEY,
  card_id          TEXT NOT NULL REFERENCES cards (id),
  kind             TEXT NOT NULL CHECK (kind IN ('rebate_percent', 'points')),
  value            REAL NOT NULL CHECK (value > 0
                    AND typeof(value) IN ('integer', 'real')),
  unit             TEXT NOT NULL,
  source_url       TEXT,
  last_verified_at TEXT,
  effective_from   TEXT,
  effective_to     TEXT,
  exclusive_group  TEXT,
  priority         INTEGER,
  CHECK (
    (kind = 'rebate_percent' AND unit = 'percent') OR
    (kind = 'points' AND unit IN ('points_per_hkd', 'hkd_per_mile',
                                  'hkd_per_point'))
  ),
  CHECK (effective_from IS NULL OR effective_to IS NULL
         OR effective_from <= effective_to),
  CHECK ((priority IS NULL) = (exclusive_group IS NULL
         OR exclusive_group = '')),
  CHECK (priority IS NULL OR typeof(priority) = 'integer'),
  CHECK (effective_from IS NULL OR (date(effective_from) IS NOT NULL
         AND date(effective_from) = effective_from)),
  CHECK (effective_to IS NULL OR (date(effective_to) IS NOT NULL
         AND date(effective_to) = effective_to)),
  CHECK (last_verified_at IS NULL OR (date(last_verified_at) IS NOT NULL
         AND date(last_verified_at) = last_verified_at))
);

INSERT INTO rates_new (id, card_id, kind, value, unit, source_url,
                       last_verified_at, effective_from, effective_to,
                       exclusive_group, priority)
  SELECT id, card_id, kind, value, unit, source_url, last_verified_at,
         effective_from, effective_to, exclusive_group, priority
  FROM rates;

DROP TABLE rates;
ALTER TABLE rates_new RENAME TO rates;
CREATE INDEX idx_rates_card ON rates (card_id);

CREATE TABLE terms_new (
  id               TEXT PRIMARY KEY,
  card_id          TEXT NOT NULL REFERENCES cards (id),
  kind             TEXT NOT NULL CHECK (kind IN ('cap', 'exclusion', 'fx_fee',
                    'min_spend', 'registration_required', 'channel', 'mcc',
                    'quota', 'merchant_list', 'geo', 'targeted', 'eligibility',
                    'settlement')),
  text             TEXT NOT NULL,
  source_url       TEXT,
  last_verified_at TEXT,
  effective_from   TEXT,
  effective_to     TEXT,
  cap_hkd          REAL,
  threshold_hkd    REAL,
  quota_n          INTEGER,
  register_by      TEXT,
  post_within_days INTEGER,
  anchor           TEXT,
  anchor_days      INTEGER,
  period           TEXT,
  exclusion_key    TEXT,
  ccy_scope        TEXT CHECK (ccy_scope IN ('non_hkd', 'hkd_outside_hk',
                    'local_hkd')),
  CHECK (effective_from IS NULL OR effective_to IS NULL
         OR effective_from <= effective_to),
  CHECK (effective_from IS NULL OR (date(effective_from) IS NOT NULL
         AND date(effective_from) = effective_from)),
  CHECK (effective_to IS NULL OR (date(effective_to) IS NOT NULL
         AND date(effective_to) = effective_to)),
  CHECK (last_verified_at IS NULL OR (date(last_verified_at) IS NOT NULL
         AND date(last_verified_at) = last_verified_at)),
  CHECK (register_by IS NULL OR (date(register_by) IS NOT NULL
         AND date(register_by) = register_by))
);

INSERT INTO terms_new (id, card_id, kind, text, source_url, last_verified_at,
                       effective_from, effective_to, cap_hkd, threshold_hkd,
                       quota_n, register_by, post_within_days, anchor,
                       anchor_days, period, exclusion_key, ccy_scope)
  SELECT id, card_id, kind, text, source_url, last_verified_at,
         effective_from, effective_to, cap_hkd, threshold_hkd,
         quota_n, register_by, post_within_days, anchor,
         anchor_days, period, exclusion_key, ccy_scope
  FROM terms;

DROP TABLE terms;
ALTER TABLE terms_new RENAME TO terms;
CREATE INDEX idx_terms_card ON terms (card_id);

CREATE TABLE card_fees_new (
  id                TEXT PRIMARY KEY,
  card_id           TEXT NOT NULL REFERENCES cards (id),
  kind              TEXT NOT NULL CHECK (kind IN ('annual')),
  fee_hkd           REAL CHECK (fee_hkd IS NULL OR
                    (typeof(fee_hkd) IN ('integer', 'real')
                     AND fee_hkd >= 0)),
  waiver_policy     TEXT NOT NULL CHECK (waiver_policy IN
                    ('not_applicable', 'first_year', 'spend_threshold',
                     'conditional', 'on_request', 'none_known', 'unknown')),
  waiver_source_url TEXT,
  text              TEXT NOT NULL,
  source_url        TEXT,
  last_verified_at  TEXT,
  effective_from    TEXT,
  effective_to      TEXT,
  CHECK (NOT (waiver_policy = 'not_applicable' AND fee_hkd <> 0)),
  CHECK (NOT (waiver_policy = 'not_applicable' AND fee_hkd IS NULL)),
  CHECK (NOT (fee_hkd = 0 AND waiver_policy <> 'not_applicable')),
  CHECK (effective_from IS NULL OR effective_to IS NULL
         OR effective_from <= effective_to),
  CHECK (effective_from IS NULL OR (date(effective_from) IS NOT NULL
         AND date(effective_from) = effective_from)),
  CHECK (effective_to IS NULL OR (date(effective_to) IS NOT NULL
         AND date(effective_to) = effective_to)),
  CHECK (last_verified_at IS NULL OR (date(last_verified_at) IS NOT NULL
         AND date(last_verified_at) = last_verified_at))
);

INSERT INTO card_fees_new (id, card_id, kind, fee_hkd, waiver_policy,
                           waiver_source_url, text, source_url,
                           last_verified_at, effective_from, effective_to)
  SELECT id, card_id, kind, fee_hkd, waiver_policy, waiver_source_url,
         text, source_url, last_verified_at, effective_from, effective_to
  FROM card_fees;

DROP TABLE card_fees;
ALTER TABLE card_fees_new RENAME TO card_fees;
CREATE INDEX idx_card_fees_card ON card_fees (card_id);

INSERT INTO rate_tags SELECT * FROM _rebuild_rate_tags;
INSERT INTO rate_terms SELECT * FROM _rebuild_rate_terms;
INSERT INTO term_merchants SELECT * FROM _rebuild_term_merchants;
DROP TABLE _rebuild_rate_tags;
DROP TABLE _rebuild_rate_terms;
DROP TABLE _rebuild_term_merchants;

CREATE TABLE meta_new (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  CHECK (key <> 'seed_as_of' OR (date(value) IS NOT NULL
         AND date(value) = value))
);

INSERT INTO meta_new (key, value) SELECT key, value FROM meta;

DROP TABLE meta;
ALTER TABLE meta_new RENAME TO meta;
