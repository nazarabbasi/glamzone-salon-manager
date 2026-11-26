/**
 * Opens and prepares a SQLite database file.
 * Pure Node.js (no Electron imports) so the same code is used by the app and by tests.
 */
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getMigrationState, runMigrations } from './migrate.js'

export class DatabaseOpenError extends Error {}

/**
 * Apply connection settings. Must run on every new connection.
 *  - WAL journal: crash-safe and allows reads while writing.
 *  - synchronous=FULL: every committed transaction is flushed to disk; protects business
 *    data against sudden power loss on a laptop, at negligible cost for this workload.
 *  - foreign_keys: SQLite disables FK enforcement by default; we always enable it.
 */
export function configureConnection(db) {
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  if (db.pragma('foreign_keys', { simple: true }) !== 1) {
    throw new DatabaseOpenError('Could not enable foreign key enforcement.')
  }
}

/**
 * Open (creating if needed), verify, back up if upgrading, and migrate a database file.
 * @param {string} file       path to the .db file
 * @param {{ backupDir?: string }} [options]  where to save an automatic pre-upgrade backup
 * @returns {Promise<{ db: import('better-sqlite3').Database, schemaVersion: number, applied: number[], backupFile: string|null }>}
 */
export async function openDatabase(file, { backupDir } = {}) {
  mkdirSync(dirname(file), { recursive: true })

  let db
  try {
    db = new Database(file)
  } catch (err) {
    throw new DatabaseOpenError(`Could not open database file: ${err.message}`)
  }

  try {
    configureConnection(db)

    const check = db.pragma('quick_check', { simple: true })
    if (check !== 'ok') {
      throw new DatabaseOpenError(`Database integrity check failed: ${check}`)
    }

    // Before upgrading an existing database, take a full backup copy first.
    const { current, pending } = getMigrationState(db)
    let backupFile = null
    if (current > 0 && pending.length && backupDir) {
      mkdirSync(backupDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      backupFile = join(backupDir, `pre-upgrade-v${current}-${stamp}.db`)
      await db.backup(backupFile)
    }

    const applied = runMigrations(db)
    const schemaVersion = getMigrationState(db).current
    return { db, schemaVersion, applied, backupFile }
  } catch (err) {
    db.close()
    throw err
  }
}

/** Flush the WAL into the main file and close cleanly. */
export function closeDatabase(db) {
  if (!db?.open) return
  try {
    db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
}
