/**
 * Schema migration runner.
 *
 * Each migration runs inside its own transaction: it is either fully applied
 * or not applied at all. Applied migrations are recorded in `schema_migrations`.
 * This module has no Electron dependency so it can be unit-tested directly.
 */
import { MIGRATIONS } from './migrations/index.js'

export class MigrationError extends Error {}

/** Validate the migration list itself (catches developer mistakes early). */
function validate(migrations) {
  migrations.forEach((m, i) => {
    if (m.id !== i + 1) throw new MigrationError(`Migration ids must be consecutive; expected ${i + 1}, got ${m.id}`)
    if (!m.name || !['string', 'function'].includes(typeof m.up)) {
      throw new MigrationError(`Migration ${m.id} is malformed`)
    }
  })
}

function ensureMigrationTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    applied_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`)
}

/** @returns {{ current: number, latest: number, pending: Array }} */
export function getMigrationState(db, migrations = MIGRATIONS) {
  validate(migrations)
  ensureMigrationTable(db)
  const current = db.prepare('SELECT COALESCE(MAX(id), 0) AS v FROM schema_migrations').get().v
  const latest = migrations.length
  if (current > latest) {
    throw new MigrationError(
      `This database (schema v${current}) was created by a newer version of the app (supports v${latest}). ` +
        'Please install the latest version.'
    )
  }
  return { current, latest, pending: migrations.filter((m) => m.id > current) }
}

/**
 * Apply all pending migrations.
 * @returns {number[]} ids of migrations applied
 */
export function runMigrations(db, migrations = MIGRATIONS) {
  const { pending } = getMigrationState(db, migrations)
  const record = db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)')
  const applied = []

  for (const m of pending) {
    db.transaction(() => {
      // `up` is either SQL text or a function(db) for migrations that need code (e.g. backfills).
      if (typeof m.up === 'function') m.up(db)
      else db.exec(m.up)
      record.run(m.id, m.name)
    })()
    applied.push(m.id)
  }

  if (applied.length) {
    db.pragma(`user_version = ${migrations.length}`)
    const violations = db.pragma('foreign_key_check')
    if (violations.length) {
      throw new MigrationError(`Foreign key violations after migration: ${JSON.stringify(violations.slice(0, 5))}`)
    }
  }
  return applied
}
