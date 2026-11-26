/**
 * Migration 003 — append-only history of visit corrections.
 *
 * before_json / after_json      operational snapshot (customer, services, staff, notes)
 * bill_before_json / _after_json financial snapshot (line prices, totals) — Super Admin only
 */
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"

const up = /* sql */ `
CREATE TABLE visit_corrections (
  id                INTEGER PRIMARY KEY,
  visit_id          INTEGER NOT NULL REFERENCES visits(id) ON DELETE RESTRICT,
  corrected_by      INTEGER NOT NULL REFERENCES users(id),
  corrected_at      TEXT NOT NULL DEFAULT ${NOW},
  reason            TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 300),
  before_json       TEXT NOT NULL CHECK (json_valid(before_json)),
  after_json        TEXT NOT NULL CHECK (json_valid(after_json)),
  bill_before_json  TEXT CHECK (bill_before_json IS NULL OR json_valid(bill_before_json)),
  bill_after_json   TEXT CHECK (bill_after_json IS NULL OR json_valid(bill_after_json))
);
CREATE INDEX idx_visit_corrections_visit ON visit_corrections(visit_id, corrected_at);

CREATE TRIGGER trg_visit_corrections_no_update BEFORE UPDATE ON visit_corrections
BEGIN SELECT RAISE(ABORT, 'visit_corrections is append-only'); END;
CREATE TRIGGER trg_visit_corrections_no_delete BEFORE DELETE ON visit_corrections
BEGIN SELECT RAISE(ABORT, 'visit_corrections is append-only'); END;
`

export default { id: 3, name: 'visit_corrections', up }
