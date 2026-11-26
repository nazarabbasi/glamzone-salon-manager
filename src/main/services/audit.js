/**
 * Audit logging (the Activity Log). The audit_log table is append-only at the database level
 * (UPDATE/DELETE are blocked by triggers), so entries cannot be altered later.
 *
 * Every record is linked to the previous one by a SHA-256 fingerprint chain (see
 * db/auditChain.js); the database refuses records that are not linked to the latest one.
 *
 * Never put passwords, hashes or other secrets in `details`.
 */
import { rowHash } from '../db/auditChain.js'

// Fingerprint data (templates, image pixels, raw samples) is never logged; redacted as a safeguard too.
export const FORBIDDEN_KEYS = /pass(word)?|hash|secret|token|recovery|cnic|template|pixels|sample/i

export function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, FORBIDDEN_KEYS.test(k) ? '[redacted]' : scrub(v)])
    )
  }
  return value
}

const statements = new WeakMap()
function prepared(db) {
  let s = statements.get(db)
  if (!s) {
    s = {
      head: db.prepare('SELECT head_id, head_hash FROM audit_chain WHERE id = 1'),
      maxId: db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_log'),
      insert: db.prepare(
        `INSERT INTO audit_log (id, user_id, username, action, entity_type, entity_id, details, created_at, prev_hash, row_hash)
         VALUES (@id, @user_id, @username, @action, @entity_type, @entity_id, @details, @created_at, @prev_hash, @row_hash)`
      )
    }
    s.write = db.transaction((row) => {
      const head = s.head.get()
      // Link to the recorded head (not merely the last row): if records were removed outside
      // Glamzone, the gap stays visible to verification instead of being papered over.
      const id = Math.max(s.maxId.get().id, head.head_id) + 1
      const rec = { ...row, id, created_at: new Date().toISOString() }
      s.insert.run({ ...rec, prev_hash: head.head_hash, row_hash: rowHash(rec, head.head_hash) })
      return id
    })
    statements.set(db, s)
  }
  return s
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{ id: number, username: string } | null} actor
 * @param {string} action   dotted name, e.g. 'user.create'
 * @param {{ entityType?: string, entityId?: string|number, details?: object }} [info]
 * @returns {number} the new record's id
 */
export function audit(db, actor, action, { entityType = null, entityId = null, details = null } = {}) {
  return prepared(db).write({
    user_id: actor?.id ?? null,
    username: actor?.username ?? null,
    action,
    entity_type: entityType,
    entity_id: entityId === null ? null : String(entityId),
    details: details ? JSON.stringify(scrub(details)) : null
  })
}
