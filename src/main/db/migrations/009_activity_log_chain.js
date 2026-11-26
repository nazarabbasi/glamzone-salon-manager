/**
 * Migration 009 — Activity Log: fingerprint chain (tamper evidence) and a filter index.
 *
 *  - audit_log gains prev_hash / row_hash. Existing records are NOT rewritten (the table stays
 *    append-only); instead one "chain started" record is appended whose details hold block
 *    digests of every earlier record, and whose prev_hash is derived from them.
 *  - audit_chain (a single row) remembers where the chain starts and its latest record, so
 *    removing the newest records is detected too.
 *  - From now on the database refuses any activity record that is not linked to the latest one.
 *  - audit_log stays append-only (the existing UPDATE/DELETE triggers are untouched).
 *
 * See src/main/db/auditChain.js for the fingerprint format.
 */
import { CHAIN_START_ACTION, CHAIN_VERSION, genesisHash, legacyBlocks, rowHash } from '../auditChain.js'

function up(db) {
  db.exec(/* sql */ `
    ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
    ALTER TABLE audit_log ADD COLUMN row_hash TEXT;
    CREATE INDEX idx_audit_action ON audit_log(action, created_at);

    CREATE TABLE audit_chain (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      start_id    INTEGER NOT NULL,          -- the "chain started" record
      head_id     INTEGER NOT NULL,          -- latest record
      head_hash   TEXT NOT NULL,             -- its fingerprint
      updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `)

  const legacy = db.prepare('SELECT id, user_id, username, action, entity_type, entity_id, details, created_at FROM audit_log ORDER BY id').all()
  const blocks = legacyBlocks(legacy)
  const start = {
    id: (legacy.at(-1)?.id ?? 0) + 1,
    user_id: null,
    username: null,
    action: CHAIN_START_ACTION,
    entity_type: null,
    entity_id: null,
    details: JSON.stringify({ chainVersion: CHAIN_VERSION, coveredCount: legacy.length, coveredThroughId: legacy.at(-1)?.id ?? 0, blocks }),
    created_at: new Date().toISOString()
  }
  const prev = genesisHash(blocks)
  const hash = rowHash(start, prev)
  db.prepare(
    `INSERT INTO audit_log (id, user_id, username, action, entity_type, entity_id, details, created_at, prev_hash, row_hash)
     VALUES (@id, @user_id, @username, @action, @entity_type, @entity_id, @details, @created_at, @prev, @hash)`
  ).run({ ...start, prev, hash })
  db.prepare('INSERT INTO audit_chain (id, start_id, head_id, head_hash) VALUES (1, ?, ?, ?)').run(start.id, start.id, hash)

  db.exec(/* sql */ `
    -- Every new record must carry fingerprints and link to the latest record.
    CREATE TRIGGER trg_audit_log_chained BEFORE INSERT ON audit_log
    WHEN NEW.row_hash IS NULL
      OR NEW.prev_hash IS NOT (SELECT head_hash FROM audit_chain WHERE id = 1)
      OR NEW.id <= (SELECT head_id FROM audit_chain WHERE id = 1)
    BEGIN SELECT RAISE(ABORT, 'audit_log records must be linked to the activity fingerprint chain'); END;

    CREATE TRIGGER trg_audit_log_advance AFTER INSERT ON audit_log
    BEGIN
      UPDATE audit_chain SET head_id = NEW.id, head_hash = NEW.row_hash,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = 1;
    END;

    -- The chain position only ever moves forward and can never be removed.
    CREATE TRIGGER trg_audit_chain_forward BEFORE UPDATE ON audit_chain
    WHEN NEW.start_id IS NOT OLD.start_id OR NEW.head_id <= OLD.head_id
    BEGIN SELECT RAISE(ABORT, 'audit_chain can only move forward'); END;
    CREATE TRIGGER trg_audit_chain_no_delete BEFORE DELETE ON audit_chain
    BEGIN SELECT RAISE(ABORT, 'audit_chain cannot be removed'); END;
    CREATE TRIGGER trg_audit_chain_no_insert BEFORE INSERT ON audit_chain
    BEGIN SELECT RAISE(ABORT, 'audit_chain already exists'); END;
  `)
}

export default { id: 9, name: 'activity_log_chain', up }
