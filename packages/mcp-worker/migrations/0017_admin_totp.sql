-- Single-row TOTP replay and brute-force state for /admin/api/unlock (ADR 0036).
CREATE TABLE IF NOT EXISTS admin_totp_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_step INTEGER NOT NULL DEFAULT -1,
  fail_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO admin_totp_state (id) VALUES (1);
