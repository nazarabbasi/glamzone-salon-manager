/**
 * Backup files: creating, checking, listing and cleaning up (pure Node.js, no Electron).
 *
 * A backup is two files side by side:
 *   glamzone_2026-11-17_093015_daily.db    an exact, self-contained copy of the database
 *   glamzone_2026-11-17_093015_daily.json  its manifest: when/what/which installation,
 *                                           record counts and a SHA-256 checksum of the .db
 *
 * A backup only gets its final name after it has been checked:
 *   - SQLite full integrity check and foreign-key check pass
 *   - it contains the schema version table and a Super Admin account
 *   - the checksum is recorded (and re-checked after every copy, e.g. to a USB drive)
 * Files still being written end in ".partial" and are never treated as backups.
 *
 * Backups are not encrypted (owner decision B1); they contain sensitive data.
 */
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { localDate, weekStart, monthStart, SALON_TZ } from '../lib/localTime.js'
import { validationError } from '../lib/errors.js'

export const BACKUP_FORMAT = 'glamzone-backup-v1'

/** Backup kinds. Automatic ones are cleaned up by the retention rules; the rest never are. */
export const KINDS = {
  daily: { label: 'Daily (automatic)', auto: true },
  shutdown: { label: 'On closing (automatic)', auto: true },
  manual: { label: 'Manual', auto: false },
  'pre-upgrade': { label: 'Before database upgrade', auto: false },
  'pre-update': { label: 'After app update', auto: false },
  'pre-restore': { label: 'Before restore', auto: false }
}
export const isProtectedKind = (kind) => !KINDS[kind]?.auto

/** Retention per location (owner decision B3). */
export const RETENTION = { daily: 14, weekly: 8, monthly: 12 }

const REQUIRED_TABLES = ['schema_migrations', 'users', 'settings', 'audit_log', 'customers']

// ------------------------------------------------------------------ helpers

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('error', reject)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
  })
}

const stampFmt = new Intl.DateTimeFormat('en-GB', { timeZone: SALON_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
/** File name stem in Pakistan time, unique within `dir`. */
export function backupName(dir, kind, now = new Date()) {
  const stem = `glamzone_${localDate(now)}_${stampFmt.format(now).replace(/:/g, '')}_${kind}`
  let name = stem
  for (let i = 2; existsSync(join(dir, `${name}.db`)) || existsSync(join(dir, `${name}.json`)); i++) name = `${stem}-${i}`
  return name
}

function writeJsonAtomic(path, value) {
  writeFileSync(`${path}.partial`, JSON.stringify(value, null, 2), 'utf8')
  renameSync(`${path}.partial`, path)
}

/** Remove leftovers of interrupted backups (never a finished backup). */
export function removePartials(dir) {
  if (!existsSync(dir)) return
  for (const f of readdirSync(dir)) if (f.endsWith('.partial')) rmSync(join(dir, f), { force: true })
}

const count = (db, sql) => {
  try {
    return db.prepare(sql).get().n
  } catch {
    return null // table not present in an older version
  }
}

/**
 * Open a database file read-only and check it thoroughly.
 * @returns {{ ok: boolean, problems: string[], schemaVersion: number|null, installationId: string|null, salonName: string|null, counts: object }}
 */
export function inspectDatabaseFile(path, { maxSchemaVersion = Infinity, requireOwner = true } = {}) {
  const problems = []
  const info = { schemaVersion: null, installationId: null, salonName: null, counts: {} }
  let db
  try {
    db = new Database(path, { readonly: true, fileMustExist: true })
  } catch (err) {
    return { ok: false, problems: [`It is not a readable database file (${err.message}).`], ...info }
  }
  try {
    const integrity = db.pragma('integrity_check', { simple: true })
    if (integrity !== 'ok') problems.push(`The database integrity check failed (${integrity}).`)
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name))
    const missing = REQUIRED_TABLES.filter((t) => !tables.has(t))
    if (missing.length) {
      problems.push('It is not a Glamzone database.')
      return { ok: false, problems, ...info }
    }
    if (db.pragma('foreign_key_check').length) problems.push('Some records refer to records that do not exist (foreign-key check failed).')
    info.schemaVersion = db.prepare('SELECT COALESCE(MAX(id), 0) AS v FROM schema_migrations').get().v
    if (info.schemaVersion > maxSchemaVersion) {
      problems.push(`It was made by a newer version of Glamzone (database version ${info.schemaVersion}; this app supports up to ${maxSchemaVersion}). Install the latest Glamzone first.`)
    }
    info.hasOwner = count(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin'") === 1
    // Required to restore (otherwise nobody could sign in); not for keeping an exact copy.
    if (requireOwner && !info.hasOwner) problems.push('It has no Super Admin account.')
    const setting = (key) => {
      try {
        const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
        return r ? JSON.parse(r.value) : null
      } catch {
        return null
      }
    }
    info.installationId = setting('installation_id')
    info.salonName = setting('receipt_salon_name')
    info.counts = {
      customers: count(db, 'SELECT COUNT(*) AS n FROM customers WHERE deleted_at IS NULL') ?? count(db, 'SELECT COUNT(*) AS n FROM customers'),
      visits: count(db, 'SELECT COUNT(*) AS n FROM visits'),
      payments: count(db, 'SELECT COUNT(*) AS n FROM payment_receipts'),
      products: count(db, 'SELECT COUNT(*) AS n FROM products'),
      users: count(db, 'SELECT COUNT(*) AS n FROM users'),
      activity: count(db, 'SELECT COUNT(*) AS n FROM audit_log')
    }
  } catch (err) {
    problems.push(`The file could not be checked (${err.message}).`)
  } finally {
    db.close()
  }
  return { ok: problems.length === 0, problems, ...info }
}

/**
 * One setting from a database file, opened read-only (e.g. the sealed CNIC key of a backup).
 * @returns {string|null} the raw stored value, or null if that setting is not there
 */
export function readSettingFromFile(path, key) {
  let db
  try {
    db = new Database(path, { readonly: true, fileMustExist: true })
  } catch (err) {
    throw validationError(`That file is not a readable Glamzone backup (${err.message}).`)
  }
  try {
    const hasSettings = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get()
    if (!hasSettings) throw validationError('That file is not a Glamzone backup.')
    return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null
  } finally {
    db.close()
  }
}

/**
 * Make a standalone copy: single file, no -wal/-shm needed (journal_mode DELETE).
 * Our backups are already in this mode; this matters for files copied by hand.
 */
export function makeStandalone(path) {
  const db = new Database(path, { fileMustExist: true })
  try {
    db.pragma('journal_mode = DELETE')
  } finally {
    db.close()
  }
}

// ------------------------------------------------------------------ creating

/**
 * Create a verified backup of an open database in `dir`.
 * @returns {Promise<object>} the manifest (with `file` and `dir`)
 */
export async function createBackup(db, dir, { kind, appVersion, installationId, createdBy = null, maxSchemaVersion, now = new Date() }) {
  if (!KINDS[kind]) throw new Error(`Unknown backup kind: ${kind}`)
  mkdirSync(dir, { recursive: true })
  removePartials(dir)
  const name = backupName(dir, kind, now)
  const partial = join(dir, `${name}.db.partial`)
  try {
    await db.backup(partial) // SQLite online backup: a consistent snapshot while the app keeps working
    makeStandalone(partial)
    const check = inspectDatabaseFile(partial, { maxSchemaVersion })
    if (!check.ok) throw new Error(`The new backup failed its check: ${check.problems.join(' ')}`)
    const sha256 = await sha256File(partial)
    const manifest = {
      format: BACKUP_FORMAT,
      kind,
      createdAt: now.toISOString(),
      appVersion,
      schemaVersion: check.schemaVersion,
      installationId: check.installationId ?? installationId ?? null,
      salonName: check.salonName,
      createdBy,
      sizeBytes: statSync(partial).size,
      sha256,
      counts: check.counts,
      verifiedAt: new Date().toISOString(),
      lastCheck: { at: new Date().toISOString(), ok: true }
    }
    renameSync(partial, join(dir, `${name}.db`))
    writeJsonAtomic(join(dir, `${name}.json`), manifest)
    return { ...manifest, file: `${name}.db`, dir }
  } catch (err) {
    rmSync(partial, { force: true })
    throw err
  }
}

/**
 * Register an existing database copy (e.g. the automatic pre-upgrade copy) as a backup:
 * check it and write its manifest. The file is renamed to the standard pattern.
 */
export async function adoptBackupFile(path, dir, { kind, appVersion, installationId, maxSchemaVersion, createdAt }) {
  makeStandalone(path)
  const check = inspectDatabaseFile(path, { maxSchemaVersion, requireOwner: false })
  if (!check.ok) throw new Error(check.problems.join(' '))
  const when = createdAt ? new Date(createdAt) : new Date(statSync(path).mtimeMs)
  const name = backupName(dir, kind, when)
  const target = join(dir, `${name}.db`)
  renameSync(path, target)
  const manifest = {
    format: BACKUP_FORMAT,
    kind,
    createdAt: when.toISOString(),
    appVersion,
    schemaVersion: check.schemaVersion,
    installationId: check.installationId ?? installationId ?? null,
    salonName: check.salonName,
    createdBy: null,
    sizeBytes: statSync(target).size,
    sha256: await sha256File(target),
    counts: check.counts,
    verifiedAt: new Date().toISOString(),
    lastCheck: { at: new Date().toISOString(), ok: true }
  }
  writeJsonAtomic(join(dir, `${name}.json`), manifest)
  return { ...manifest, file: `${name}.db`, dir }
}

/**
 * Copy a verified backup to another folder (e.g. the USB drive); the copy's checksum must match.
 */
export async function copyBackup(manifest, destDir) {
  mkdirSync(destDir, { recursive: true })
  removePartials(destDir)
  const stem = manifest.file.replace(/\.db$/, '')
  const partial = join(destDir, `${stem}.db.partial`)
  try {
    await copyFile(join(manifest.dir, manifest.file), partial)
    const sha = await sha256File(partial)
    if (sha !== manifest.sha256) throw new Error('The copy on the backup drive does not match the original (checksum differs).')
    renameSync(partial, join(destDir, manifest.file))
    const { file, dir, ...plain } = manifest
    writeJsonAtomic(join(destDir, `${stem}.json`), { ...plain, lastCheck: { at: new Date().toISOString(), ok: true } })
    return { ...plain, file, dir: destDir }
  } catch (err) {
    rmSync(partial, { force: true })
    throw err
  }
}

// ------------------------------------------------------------------ listing and checking

/** All backups in a folder (finished ones only), newest first. Unreadable manifests are skipped. */
export function listBackups(dir) {
  if (!dir || !existsSync(dir)) return []
  const out = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue
    try {
      const m = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      if (m?.format !== BACKUP_FORMAT) continue
      const file = f.replace(/\.json$/, '.db')
      out.push({ ...m, file, dir, present: existsSync(join(dir, file)) })
    } catch {
      /* not one of ours */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.file.localeCompare(a.file))
}

/** Re-check a backup now: the checksum and the full database check. Updates its manifest. */
export async function verifyBackup(manifest, { maxSchemaVersion } = {}) {
  const path = join(manifest.dir, manifest.file)
  const problems = []
  if (!existsSync(path)) problems.push('The backup file is missing.')
  else {
    const sha = await sha256File(path)
    if (sha !== manifest.sha256) problems.push('The backup file has changed or is damaged (checksum differs).')
    else {
      const check = inspectDatabaseFile(path, { maxSchemaVersion, requireOwner: false })
      problems.push(...check.problems)
    }
  }
  const lastCheck = { at: new Date().toISOString(), ok: problems.length === 0, problems }
  try {
    const { file, dir, present, ...plain } = manifest
    writeJsonAtomic(join(manifest.dir, manifest.file.replace(/\.db$/, '.json')), { ...plain, lastCheck })
  } catch {
    /* read-only drive: the result is still reported */
  }
  return { ok: lastCheck.ok, problems, lastCheck }
}

// ------------------------------------------------------------------ retention

/** Usable (checked and present) backups. */
export const isGood = (m) => m.present !== false && m.lastCheck?.ok !== false

/**
 * Decide which automatic backups to remove from one folder (owner decision B3):
 *  - keep the newest automatic backup of each of the last 14 days, 8 weeks and 12 months
 *    that have backups (by Pakistan date)
 *  - never remove manual, pre-upgrade, pre-update or pre-restore backups
 *  - never remove the newest good backup, or any backup protected (e.g. just restored)
 *  - never remove anything if no good backup would remain
 * @returns {{ remove: object[], keep: object[] }}
 */
export function retentionPlan(backups, { protectedFiles = new Set() } = {}) {
  const sorted = [...backups].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const keep = new Set()
  const newestGood = sorted.find(isGood)
  if (newestGood) keep.add(newestGood.file)
  const auto = sorted.filter((m) => !isProtectedKind(m.kind))
  for (const [limit, keyOf] of [
    [RETENTION.daily, (m) => localDate(m.createdAt)],
    [RETENTION.weekly, (m) => weekStart(localDate(m.createdAt))],
    [RETENTION.monthly, (m) => monthStart(localDate(m.createdAt))]
  ]) {
    const seen = new Set()
    for (const m of auto.filter(isGood)) {
      const k = keyOf(m)
      if (seen.has(k)) continue
      if (seen.size >= limit) break
      seen.add(k)
      keep.add(m.file)
    }
  }
  const remove = auto.filter((m) => !keep.has(m.file) && !protectedFiles.has(m.file))
  const goodLeft = sorted.filter((m) => isGood(m) && !remove.includes(m))
  if (!goodLeft.length) return { remove: [], keep: sorted }
  return { remove, keep: sorted.filter((m) => !remove.includes(m)) }
}

/** Delete the backups chosen by retentionPlan (both files of each). */
export function removeBackups(list) {
  const removed = []
  for (const m of list) {
    rmSync(join(m.dir, m.file), { force: true })
    rmSync(join(m.dir, m.file.replace(/\.db$/, '.json')), { force: true })
    removed.push(m.file)
  }
  return removed
}

// ------------------------------------------------------------------ restore helpers

/**
 * Copy a candidate backup into a private work folder and check it there (the original is never
 * modified). Verifies the checksum when a manifest is available.
 */
export async function stageCandidate(sourcePath, workDir, { manifest = null, maxSchemaVersion }) {
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  const staged = join(workDir, 'candidate.db')
  copyFileSync(sourcePath, staged)
  const problems = []
  const sha = await sha256File(staged)
  if (manifest && sha !== manifest.sha256) problems.push('The backup file has changed or is damaged (checksum differs).')
  if (!problems.length) {
    try {
      makeStandalone(staged)
    } catch (err) {
      problems.push(`It is not a readable database file (${err.message}).`)
    }
  }
  const check = problems.length ? { ok: false, problems: [], counts: {} } : inspectDatabaseFile(staged, { maxSchemaVersion })
  return { staged, sha256: sha, ok: problems.length === 0 && check.ok, problems: [...problems, ...check.problems], info: check, fileName: basename(sourcePath) }
}
