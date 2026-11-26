/**
 * Application database singleton (Electron-specific wrapper around database.js).
 *
 * Location (never inside the source folder):
 *   Production:  %APPDATA%\Glamzone Salon Manager\data\glamzone.db (backups: ...\backups)
 *   Development: <workspace>\DevelopmentData\data\glamzone.db, backups in <workspace>\Backups
 *                (workspace = the folder holding the project, e.g. E:\Glamzone; see main/index.js)
 */
import { app } from 'electron'
import { join } from 'node:path'
import { openDatabase, closeDatabase } from './database.js'

let db = null
let status = null

export const getDataDir = () => join(app.getPath('userData'), 'data')
export const getDatabaseFile = () => join(getDataDir(), 'glamzone.db')
// Development only (set by main/index.js; never honoured by the installed app).
export const getBackupDir = () => (!app.isPackaged && process.env.GLAMZONE_DEV_BACKUP_DIR) || join(app.getPath('userData'), 'backups')
export const getRestoreWorkDir = () => join(getDataDir(), 'restore-work')

export async function initDatabase() {
  const result = await openDatabase(getDatabaseFile(), { backupDir: getBackupDir() })
  db = result.db
  status = {
    file: getDatabaseFile(),
    schemaVersion: result.schemaVersion,
    migrationsApplied: result.applied,
    preUpgradeBackup: result.backupFile
  }
  if (result.applied.length) console.log(`[db] applied migrations: ${result.applied.join(', ')}`)
  return status
}

/** @returns {import('better-sqlite3').Database} */
export function getDb() {
  if (!db) throw new Error('Database is not initialised')
  return db
}

export const getDatabaseStatus = () => status

/** Open a database file the way the app does (used when a backup is restored). */
export async function openAppDatabaseFile(file) {
  const result = await openDatabase(file, { backupDir: getBackupDir() })
  return { db: result.db, backupFile: result.backupFile, schemaVersion: result.schemaVersion }
}

/** Switch the app to another open database (after a restore). */
export function replaceDb(next) {
  db = next
  status = { ...status, schemaVersion: next.prepare('SELECT COALESCE(MAX(id), 0) AS v FROM schema_migrations').get().v, restoredAt: new Date().toISOString() }
}

export { closeDatabase }

export function shutdownDatabase() {
  closeDatabase(db)
  db = null
}
