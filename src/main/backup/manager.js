/**
 * Backup & Restore manager (no Electron imports: dialogs, drives and the database lifecycle are
 * passed in, so the same code runs in the app and in tests).
 *
 * Where backups go:
 *   - this computer: always (Glamzone's own backups folder)
 *   - an external folder / USB drive: optional, chosen by the Super Admin. A marker file in that
 *     folder lets Glamzone find the drive again when Windows gives it another drive letter.
 *     If the drive is not connected, backups still go to this computer.
 *
 * When (owner decision B2): first start each day, on normal closing, "Back up now", and safety
 * backups before a restore, before database upgrades and on the first start after an update.
 *
 * Clean-up (B3/B5): only automatic backups are ever removed, only after a newer backup has passed
 * its checks, never the newest good one, never a just-restored one. There is no delete button.
 *
 * Restore (B4): the backup is copied to a private work folder and checked; the owner confirms
 * with their password and by typing RESTORE (and again for a backup from another installation);
 * a checked pre-restore backup is made first; every other request is refused while the database
 * file is replaced; on any failure the previous database is put back automatically.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, copyFileSync } from 'node:fs'
import { basename, join, parse } from 'node:path'
import { AppError, validationError } from '../lib/errors.js'
import { audit } from '../services/audit.js'
import {
  KINDS,
  adoptBackupFile,
  copyBackup,
  createBackup,
  isGood,
  isProtectedKind,
  listBackups,
  readSettingFromFile,
  removeBackups,
  removePartials,
  retentionPlan,
  stageCandidate,
  verifyBackup
} from './backupFiles.js'
import { localDate } from '../lib/localTime.js'

export const EXTERNAL_FOLDER_NAME = 'Glamzone Backups'
export const MARKER_FILE = '.glamzone-backup-target.json'
export const RESTORE_PROTECT_DAYS = 30
export const REMINDER = { noBackupDays: 3, externalDays: 7 }
export const BACKUP_WARNING =
  'Backup files contain sensitive customer and business information. Keep external backup drives in a secure location and do not share them with unauthorized people.'

/** Settings that belong to this computer, not to the salon's history: kept when restoring. */
const MACHINE_SETTINGS = ['installation_id', 'backup_auto_enabled', 'backup_external', 'backup_state', 'backup_protected_until', 'last_app_version', 'receipt_printer_name']

const DAY = 864e5

/**
 * @param {{
 *   getDb: () => any, dbFile: string, localDir: string, workDir: string,
 *   appVersion: string, maxSchemaVersion: number,
 *   openDatabase: (file: string) => Promise<{ db: any, backupFile: string|null }>,
 *   closeDatabase: (db: any) => void,
 *   onDatabaseReplaced: (db: any) => void,
 *   sessions: { clear(): void }, setMaintenance: (msg: string|null) => void,
 *   verifyPassword: (password: string, hash: string) => Promise<boolean>,
 *   listDrives?: () => string[], rootOf?: (dir: string) => string, now?: () => Date,
 *   hooks?: { beforeBackup?: (kind) => void, afterSwap?: () => void, afterOpen?: (db) => void }
 * }} deps
 */
export function createBackupManager(deps) {
  const { getDb, dbFile, localDir, workDir, appVersion, maxSchemaVersion, sessions, setMaintenance, hooks = {} } = deps
  const listDrives = deps.listDrives ?? (() => [])
  const rootOf = deps.rootOf ?? ((dir) => parse(dir).root) // the drive part of a path, e.g. 'E:\'
  const now = deps.now ?? (() => new Date())
  let chain = Promise.resolve()
  let busy = null // what is running now (for the status card)
  let restoring = false
  const pending = new Map() // restore token -> staged candidate

  /** Run one backup/restore operation at a time. */
  function exclusive(label, fn) {
    const run = async () => {
      busy = label
      try {
        return await fn()
      } finally {
        busy = null
      }
    }
    const result = chain.then(run, run)
    chain = result.catch(() => {})
    return result
  }

  // ---------------------------------------------------------------- settings

  const getSetting = (key, fallback = null, db = getDb()) => {
    const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return r ? JSON.parse(r.value) : fallback
  }
  const setSetting = (key, value, db = getDb()) =>
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = NULL`
      )
      .run(key, JSON.stringify(value))
  const state = () => getSetting('backup_state', {}) ?? {}
  const patchState = (patch) => setSetting('backup_state', { ...state(), ...patch })
  const installationId = () => getSetting('installation_id', null)
  const protectedFiles = () => {
    const map = getSetting('backup_protected_until', {}) ?? {}
    const t = now().toISOString()
    return new Set(Object.entries(map).filter(([, until]) => until > t).map(([f]) => f))
  }
  const actorOf = (user) => (user ? { id: user.id, username: user.username } : null)

  // ---------------------------------------------------------------- external folder

  const markerOk = (dir, markerId) => {
    try {
      const m = JSON.parse(readFileSync(join(dir, MARKER_FILE), 'utf8'))
      return m?.markerId === markerId
    } catch {
      return false
    }
  }

  /** Where the external folder is right now (follows the drive to a new letter). */
  function locateExternal() {
    const cfg = getSetting('backup_external', null)
    if (!cfg) return { configured: false, available: false }
    if (markerOk(cfg.dir, cfg.markerId)) return { configured: true, available: true, dir: cfg.dir }
    for (const root of listDrives()) {
      const candidate = join(root, cfg.rel)
      if (candidate.toLowerCase() === cfg.dir.toLowerCase()) continue
      if (markerOk(candidate, cfg.markerId)) {
        setSetting('backup_external', { ...cfg, dir: candidate })
        patchState({ externalRelocated: { from: cfg.dir, to: candidate, at: now().toISOString() } })
        audit(getDb(), null, 'backup.external_relocated', { details: { from: cfg.dir, to: candidate } })
        return { configured: true, available: true, dir: candidate, relocatedFrom: cfg.dir }
      }
    }
    return { configured: true, available: false, dir: cfg.dir }
  }

  /** The Super Admin chose a folder (from the Windows folder dialog in the main process). */
  async function setExternalFolder(user, chosen) {
    if (typeof chosen !== 'string' || !chosen) throw validationError('No folder was chosen.')
    const dir = basename(chosen).toLowerCase() === EXTERNAL_FOLDER_NAME.toLowerCase() ? chosen : join(chosen, EXTERNAL_FOLDER_NAME)
    if (dir.toLowerCase().startsWith(localDir.toLowerCase())) throw validationError('Choose a folder on another drive, such as a USB drive — not Glamzone’s own backups folder.')
    const markerId = randomUUID()
    try {
      mkdirSync(dir, { recursive: true })
      const probe = join(dir, `.write-test-${markerId}`)
      writeFileSync(probe, 'ok')
      unlinkSync(probe)
      // Keep an existing marker's id if this folder was used before (same drive, chosen again).
      let id = markerId
      try {
        const old = JSON.parse(readFileSync(join(dir, MARKER_FILE), 'utf8'))
        if (old?.installationId === installationId() && old.markerId) id = old.markerId
      } catch {
        /* new folder */
      }
      writeFileSync(join(dir, MARKER_FILE), JSON.stringify({ format: 'glamzone-backup-target-v1', markerId: id, installationId: installationId(), createdAt: now().toISOString() }, null, 2))
      const rel = dir.slice(rootOf(dir).length)
      setSetting('backup_external', { dir, rel, markerId: id, setAt: now().toISOString() })
    } catch (err) {
      if (err instanceof AppError) throw err
      throw validationError(`Glamzone cannot save backups in that folder (${err.code === 'EACCES' || err.code === 'EPERM' ? 'no permission to write there' : err.message}). Choose another folder.`)
    }
    patchState({ externalMissingSince: null })
    audit(getDb(), actorOf(user), 'backup.external_set', { details: { folder: dir } })
    // Put the newest good backup on the drive straight away.
    const newest = listBackups(localDir).find(isGood)
    let copied = null
    if (newest) {
      try {
        copied = (await copyBackup(newest, dir)).file
        patchState({ lastExternalOkAt: now().toISOString() })
      } catch {
        copied = null
      }
    }
    return { dir, copied }
  }

  function clearExternal(user) {
    const cfg = getSetting('backup_external', null)
    setSetting('backup_external', null)
    patchState({ externalMissingSince: null })
    audit(getDb(), actorOf(user), 'backup.external_cleared', { details: { folder: cfg?.dir ?? null } })
  }

  // ---------------------------------------------------------------- backing up

  function prune(dir, location) {
    const plan = retentionPlan(listBackups(dir), { protectedFiles: protectedFiles() })
    if (!plan.remove.length) return []
    const removed = removeBackups(plan.remove)
    audit(getDb(), null, 'backup.cleanup', { details: { location, removed } })
    return removed
  }

  /** Make one backup now (not exclusive — callers hold the lock). */
  async function backupInner(kind, user) {
    const db = getDb()
    let manifest
    try {
      hooks.beforeBackup?.(kind)
      manifest = await createBackup(db, localDir, { kind, appVersion, installationId: installationId(), createdBy: user?.username ?? null, maxSchemaVersion, now: now() })
    } catch (err) {
      const message = err?.message ?? String(err)
      patchState({ lastFailure: { at: now().toISOString(), kind, message } })
      audit(db, actorOf(user), 'backup.failed', { details: { kind, location: 'this computer', reason: message } })
      throw new AppError('BACKUP_FAILED', `The backup could not be made: ${message}`)
    }
    const removedLocal = prune(localDir, 'this computer')
    let external = 'not set up'
    let removedExternal = []
    const ext = locateExternal()
    if (ext.configured && !ext.available) {
      external = 'not connected'
      if (!state().externalMissingSince) patchState({ externalMissingSince: now().toISOString() })
    } else if (ext.available) {
      try {
        await copyBackup(manifest, ext.dir)
        patchState({ lastExternalOkAt: now().toISOString(), externalMissingSince: null })
        external = 'saved'
        removedExternal = prune(ext.dir, 'external drive')
      } catch (err) {
        const msg = err?.code === 'ENOSPC' ? 'the drive is full' : err?.message ?? String(err)
        external = `failed: ${msg}`
        patchState({ lastFailure: { at: now().toISOString(), kind, message: `Copy to the external drive failed: ${msg}` } })
      }
    }
    patchState({ lastSuccessAt: now().toISOString(), lastFailure: external.startsWith('failed') ? state().lastFailure : null })
    audit(db, actorOf(user), 'backup.created', {
      details: { kind, file: manifest.file, sizeBytes: manifest.sizeBytes, external, removed: removedLocal.length + removedExternal.length }
    })
    return { file: manifest.file, kind, createdAt: manifest.createdAt, sizeBytes: manifest.sizeBytes, external, removed: { local: removedLocal, external: removedExternal } }
  }

  const backupNow = (user) => exclusive('Backing up', () => backupInner('manual', user))

  // ---------------------------------------------------------------- listing and status

  function list() {
    const ext = locateExternal()
    const current = installationId()
    const protectedSet = protectedFiles()
    const byFile = new Map()
    const add = (m, location) => {
      const e = byFile.get(m.file) ?? {
        id: m.file,
        createdAt: m.createdAt,
        kind: m.kind,
        kindLabel: KINDS[m.kind]?.label ?? m.kind,
        sizeBytes: m.sizeBytes,
        appVersion: m.appVersion,
        schemaVersion: m.schemaVersion,
        counts: m.counts ?? {},
        createdBy: m.createdBy ?? null,
        otherInstallation: !!(m.installationId && current && m.installationId !== current),
        protected: isProtectedKind(m.kind) || protectedSet.has(m.file),
        locations: {}
      }
      e.locations[location] = { good: isGood(m), present: m.present, lastCheck: m.lastCheck ?? null }
      byFile.set(m.file, e)
    }
    for (const m of listBackups(localDir)) add(m, 'local')
    if (ext.available) for (const m of listBackups(ext.dir)) add(m, 'external')
    return [...byFile.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  const firstUse = () => getDb().prepare('SELECT MIN(created_at) AS t FROM audit_log').get().t ?? now().toISOString()

  function status() {
    const ext = locateExternal()
    const st = state()
    const all = list()
    const newestGood = all.find((b) => Object.values(b.locations).some((l) => l.good))
    const newestExternal = all.find((b) => b.locations.external?.good)
    const t = now().getTime()
    const lastExternalOkAt = st.lastExternalOkAt ?? null
    const cfg = getSetting('backup_external', null)
    return {
      autoEnabled: getSetting('backup_auto_enabled', true) !== false,
      localDir,
      warning: BACKUP_WARNING,
      busy,
      lastBackup: newestGood ? { createdAt: newestGood.createdAt, kind: newestGood.kind, kindLabel: newestGood.kindLabel } : null,
      lastFailure: st.lastFailure ?? null,
      external: {
        configured: ext.configured,
        available: ext.available,
        dir: ext.dir ?? null,
        // Shown for 7 days after Glamzone found the drive under a new letter.
        relocatedFrom:
          ext.relocatedFrom ??
          (st.externalRelocated && st.externalRelocated.to === ext.dir && t - Date.parse(st.externalRelocated.at) < 7 * DAY ? st.externalRelocated.from : null),
        lastBackupAt: newestExternal?.createdAt ?? lastExternalOkAt,
        missingSince: ext.configured && !ext.available ? st.externalMissingSince ?? null : null
      },
      reminders: {
        // Counted from the newest good backup, or (none yet) from when Glamzone was first used.
        noRecentBackup: t - Date.parse(newestGood?.createdAt ?? firstUse()) > REMINDER.noBackupDays * DAY,
        externalOverdue: !!cfg && t - Date.parse(lastExternalOkAt ?? cfg.setAt) > REMINDER.externalDays * DAY
      }
    }
  }

  function findBackup(id, location) {
    if (typeof id !== 'string' || !/^glamzone_[\w-]+\.db$/.test(id)) throw validationError('Unknown backup.')
    if (!['local', 'external'].includes(location)) throw validationError('Unknown backup location.')
    let dir = localDir
    if (location === 'external') {
      const ext = locateExternal()
      if (!ext.available) throw validationError('The external backup drive is not connected.')
      dir = ext.dir
    }
    const m = listBackups(dir).find((b) => b.file === id)
    if (!m) throw validationError('That backup no longer exists.')
    return m
  }

  async function verify(user, { id, location }) {
    const m = findBackup(id, location)
    const r = await verifyBackup(m, { maxSchemaVersion })
    audit(getDb(), actorOf(user), r.ok ? 'backup.verified' : 'backup.verify_failed', { details: { file: id, location: location === 'local' ? 'this computer' : 'external drive', problems: r.problems } })
    return r
  }

  /**
   * The sealed CNIC key stored in a backup (to unlock CNICs with a newer backup). Read-only; the
   * backup is not restored or changed. `source`: { id, location } from the list, or { filePath }
   * chosen in a Windows dialog by the main process.
   * @returns {{ fileName: string, record: string|null }}
   */
  function readCnicKeyRecord(source) {
    let path
    if (source.filePath) {
      path = source.filePath
    } else {
      const m = findBackup(source.id, source.location)
      path = join(m.dir, m.file)
    }
    return { fileName: basename(path), record: readSettingFromFile(path, 'cnic_key') }
  }

  function setAuto(user, enabled) {
    setSetting('backup_auto_enabled', !!enabled)
    audit(getDb(), actorOf(user), 'backup.settings', { details: { autoEnabled: !!enabled } })
  }

  // ---------------------------------------------------------------- automatic backups

  /**
   * At start-up, right after the database is opened (and before anything else writes):
   *  - register the automatic pre-upgrade copy (made before migrations) as a proper backup
   *  - first start after an app update without a database upgrade: a pre-update backup
   */
  async function startup({ preUpgradeFile = null, lastAppVersion = null } = {}) {
    return exclusive('Preparing backups', async () => {
      removePartials(localDir)
      rmSync(workDir, { recursive: true, force: true })
      cleanupAside()
      const done = []
      // Pre-upgrade copies (this start, and any from before Backup & Restore existed).
      const files = existsSync(localDir) ? readdirSync(localDir).filter((f) => /^pre-upgrade-v\d+-.*\.db$/.test(f) && !f.endsWith('.not-verified.db')) : []
      for (const f of files) {
        try {
          const m = await adoptBackupFile(join(localDir, f), localDir, { kind: 'pre-upgrade', appVersion: lastAppVersion ?? appVersion, installationId: installationId(), maxSchemaVersion, createdAt: statSync(join(localDir, f)).mtime.toISOString() })
          const ext = locateExternal()
          let external = ext.available ? 'saved' : ext.configured ? 'not connected' : 'not set up'
          if (ext.available) {
            try {
              await copyBackup(m, ext.dir)
            } catch (err) {
              external = `failed: ${err.message}`
            }
          }
          audit(getDb(), null, 'backup.created', { details: { kind: 'pre-upgrade', file: m.file, sizeBytes: m.sizeBytes, external, removed: 0 } })
          done.push(m.file)
        } catch (err) {
          // Keep the file (never delete a copy of real data) but stop retrying it at every start.
          try {
            renameSync(join(localDir, f), join(localDir, f.replace(/\.db$/, '.not-verified.db')))
          } catch {
            /* ignore */
          }
          audit(getDb(), null, 'backup.failed', { details: { kind: 'pre-upgrade', location: 'this computer', reason: err.message } })
        }
      }
      if (lastAppVersion && lastAppVersion !== appVersion && !preUpgradeFile && hasOwner()) {
        try {
          done.push((await backupInner('pre-update', null)).file)
        } catch {
          /* recorded by backupInner; start-up continues */
        }
      }
      return done
    })
  }

  /** Nothing to back up until the owner account exists (first-time setup not finished). */
  const hasOwner = () => !!getDb().prepare("SELECT 1 FROM users WHERE role = 'super_admin'").get()

  /** First start of the day (Pakistan date): one daily backup. */
  async function dailyIfDue() {
    if (getSetting('backup_auto_enabled', true) === false || restoring || !hasOwner()) return null
    const today = localDate(now())
    if (listBackups(localDir).some((m) => m.kind === 'daily' && localDate(m.createdAt) === today)) return null
    return exclusive('Daily backup', () => backupInner('daily', null)).catch(() => null)
  }

  /** Normal closing: one backup, finished before the app exits. */
  async function onShutdown() {
    // Closing during a restore (or a backup): first let it finish — or roll back — completely.
    if (restoring || busy) await chain.catch(() => {})
    if (getSetting('backup_auto_enabled', true) === false || !hasOwner()) return null
    return exclusive('Backup on closing', () => backupInner('shutdown', null)).catch(() => null)
  }

  // ---------------------------------------------------------------- restore

  function liveCounts(db) {
    const c = (sql) => {
      try {
        return db.prepare(sql).get().n
      } catch {
        return null
      }
    }
    return {
      customers: c('SELECT COUNT(*) AS n FROM customers WHERE deleted_at IS NULL'),
      visits: c('SELECT COUNT(*) AS n FROM visits'),
      payments: c('SELECT COUNT(*) AS n FROM payment_receipts'),
      products: c('SELECT COUNT(*) AS n FROM products'),
      users: c('SELECT COUNT(*) AS n FROM users'),
      activity: c('SELECT COUNT(*) AS n FROM audit_log')
    }
  }

  /**
   * Check a backup before restoring it. `source` is { id, location } from the list, or
   * { filePath } chosen in the Windows file dialog (main process only).
   */
  async function prepareRestore(user, senderId, source) {
    return exclusive('Checking backup', async () => {
      let path
      let manifest = null
      let location = 'file'
      if (source.filePath) {
        path = source.filePath
        const sibling = path.replace(/\.db$/i, '.json')
        if (sibling !== path && existsSync(sibling)) {
          try {
            const m = JSON.parse(readFileSync(sibling, 'utf8'))
            if (m?.format && m.sha256) manifest = m
          } catch {
            manifest = null
          }
        }
      } else {
        const m = findBackup(source.id, source.location)
        manifest = m
        location = source.location
        path = join(m.dir, m.file)
      }
      const staged = await stageCandidate(path, workDir, { manifest, maxSchemaVersion })
      const current = installationId()
      const backupInstallation = staged.info.installationId ?? manifest?.installationId ?? null
      const db = getDb()
      const currentSchema = db.prepare('SELECT COALESCE(MAX(id), 0) AS v FROM schema_migrations').get().v
      const preview = {
        ok: staged.ok,
        problems: staged.problems,
        backup: {
          fileName: basename(path),
          location,
          createdAt: manifest?.createdAt ?? statSync(path).mtime.toISOString(),
          kind: manifest?.kind ?? null,
          kindLabel: manifest ? KINDS[manifest.kind]?.label ?? manifest.kind : 'Chosen file',
          appVersion: manifest?.appVersion ?? null,
          schemaVersion: staged.info.schemaVersion,
          salonName: staged.info.salonName,
          counts: staged.info.counts ?? {},
          checksum: manifest ? 'matches' : 'no checksum file found next to the backup'
        },
        current: { counts: liveCounts(db), schemaVersion: currentSchema },
        otherInstallation: backupInstallation !== current,
        unknownInstallation: !backupInstallation,
        willUpgrade: (staged.info.schemaVersion ?? 0) < currentSchema
      }
      if (!staged.ok) {
        rmSync(workDir, { recursive: true, force: true })
        return preview
      }
      pending.clear() // one restore at a time
      const token = randomUUID()
      pending.set(token, { staged: staged.staged, userId: user.id, senderId, preview, sourceFile: location === 'file' ? null : manifest?.file, backupInstallation, at: Date.now(), attempts: 0 })
      return { ...preview, token }
    })
  }

  /** Start-up tidy-up (an interrupted restore is handled earlier by recoverInterruptedRestore). */
  function cleanupAside() {
    rmSync(`${dbFile}.restoring`, { force: true })
  }

  // Maintenance stays on only if the rollback itself failed (see the catch below).
  let lockedMessage = null
  const restoringLocked = () => lockedMessage !== null
  const setMaintenanceLocked = (msg) => {
    lockedMessage = msg
    setMaintenance(msg)
  }

  async function confirmRestore(user, senderId, { token, password, confirmText, confirmOtherInstallation }) {
    const p = pending.get(token)
    if (!p || p.userId !== user.id || p.senderId !== senderId || Date.now() - p.at > 15 * 60e3) {
      throw validationError('This restore was not prepared or has expired. Choose the backup again.')
    }
    if (confirmText !== 'RESTORE') throw validationError('Type RESTORE in capital letters to confirm.')
    if (p.preview.otherInstallation && confirmOtherInstallation !== true) {
      throw validationError('Confirm that you want to restore a backup from another installation.')
    }
    if (typeof password !== 'string' || !password || !(await deps.verifyPassword(password, user.password_hash))) {
      audit(getDb(), actorOf(user), 'backup.restore_password_failed', { details: { backup: p.preview.backup.fileName } })
      if (++p.attempts >= 5) pending.delete(token)
      throw validationError('The password is not correct.')
    }
    pending.delete(token)

    return exclusive('Restoring', async () => {
      // 1) A checked safety copy of the current data. If this fails, nothing is changed.
      const pre = await backupInner('pre-restore', user)
      const machine = Object.fromEntries(MACHINE_SETTINGS.map((k) => [k, getSetting(k, null)]))
      const preview = p.preview
      restoring = true
      setMaintenance('Glamzone is restoring a backup. Please wait…')
      sessions.clear()
      const original = getDb()
      const aside = `${dbFile}.before-restore`
      let newDb = null
      let swapped = false
      try {
        deps.closeDatabase(original)
        // 2) Put the current database aside (not deleted) and move the checked copy into place.
        for (const ext of ['', '-wal', '-shm']) rmSync(`${aside}${ext}`, { force: true })
        renameSync(dbFile, aside)
        for (const ext of ['-wal', '-shm']) if (existsSync(`${dbFile}${ext}`)) renameSync(`${dbFile}${ext}`, `${aside}${ext}`)
        swapped = true
        copyFileSync(p.staged, `${dbFile}.restoring`)
        const fd = openSync(`${dbFile}.restoring`, 'r+')
        fsyncSync(fd)
        closeSync(fd)
        renameSync(`${dbFile}.restoring`, dbFile)
        hooks.afterSwap?.()
        // 3) Open it (older backups are upgraded, with their own pre-upgrade copy).
        const opened = await deps.openDatabase(dbFile)
        newDb = opened.db
        if (newDb.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('the restored database failed its check')
        hooks.afterOpen?.(newDb)
        // 4) Keep this computer's identity and backup settings.
        newDb.transaction(() => {
          for (const [k, v] of Object.entries(machine)) if (v !== null) setSetting(k, v, newDb)
          if (p.sourceFile) {
            const map = { ...(getSetting('backup_protected_until', {}, newDb) ?? {}), [p.sourceFile]: new Date(now().getTime() + RESTORE_PROTECT_DAYS * DAY).toISOString() }
            setSetting('backup_protected_until', map, newDb)
          }
          audit(newDb, null, 'backup.restored', {
            details: {
              restoredBy: user.username,
              backup: preview.backup.fileName,
              backupCreatedAt: preview.backup.createdAt,
              backupKind: preview.backup.kind,
              fromOtherInstallation: preview.otherInstallation,
              backupInstallationId: p.backupInstallation,
              preRestoreBackup: pre.file,
              upgradedFromVersion: preview.willUpgrade ? preview.backup.schemaVersion : null
            }
          })
        })()
        deps.onDatabaseReplaced(newDb)
        for (const ext of ['', '-wal', '-shm']) rmSync(`${aside}${ext}`, { force: true })
        rmSync(workDir, { recursive: true, force: true })
        if (opened.backupFile) {
          // The restored (older) database was upgraded: register its pre-upgrade copy.
          try {
            const m = await adoptBackupFile(opened.backupFile, localDir, { kind: 'pre-upgrade', appVersion, installationId: installationId(), maxSchemaVersion })
            audit(newDb, null, 'backup.created', { details: { kind: 'pre-upgrade', file: m.file, sizeBytes: m.sizeBytes, external: 'not copied', removed: 0 } })
          } catch {
            /* the restore itself succeeded */
          }
        }
        return { restored: true, backupCreatedAt: preview.backup.createdAt, preRestoreBackup: pre.file }
      } catch (err) {
        // 5) Anything went wrong: put the previous database back exactly as it was.
        const reason = err?.message ?? String(err)
        try {
          if (newDb?.open) deps.closeDatabase(newDb)
        } catch {
          /* ignore */
        }
        let back
        try {
          if (swapped) {
            for (const ext of ['', '-wal', '-shm']) rmSync(`${dbFile}${ext}`, { force: true })
            rmSync(`${dbFile}.restoring`, { force: true })
            renameSync(aside, dbFile)
            for (const ext of ['-wal', '-shm']) if (existsSync(`${aside}${ext}`)) renameSync(`${aside}${ext}`, `${dbFile}${ext}`)
          }
          back = (await deps.openDatabase(dbFile)).db
        } catch (rollbackErr) {
          setMaintenanceLocked(`The restore failed and the previous data could not be reopened automatically. Do not close Glamzone; your data is safe in the pre-restore backup ${pre.file}. (${rollbackErr.message})`)
          throw new AppError('RESTORE_FAILED', `The restore failed and Glamzone could not reopen the previous data automatically. The pre-restore backup ${pre.file} contains everything up to the restore.`)
        }
        deps.onDatabaseReplaced(back)
        audit(back, actorOf(user), 'backup.restore_failed', { details: { backup: preview.backup.fileName, reason, preRestoreBackup: pre.file } })
        rmSync(workDir, { recursive: true, force: true })
        throw new AppError('RESTORE_FAILED', `The backup could not be restored (${reason}). Nothing was changed: your data is exactly as it was before.`)
      } finally {
        restoring = false
        if (!restoringLocked()) setMaintenance(null)
      }
    })
  }
  return {
    status,
    list,
    backupNow,
    verify,
    readCnicKeyRecord,
    setAuto,
    locateExternal,
    setExternalFolder,
    clearExternal,
    startup,
    dailyIfDue,
    onShutdown,
    prepareRestore,
    confirmRestore,
    get isRestoring() {
      return restoring
    }
  }
}

/**
 * Run BEFORE opening the database at start-up. The set-aside database is deleted only after a
 * restore has fully succeeded, so if it still exists Glamzone stopped in the middle of a restore
 * (power cut, crash): the previous database is put back, exactly as it was. (A checked
 * pre-restore backup was made before anything was changed, so nothing can be lost either way.)
 * @returns {'none'|'returned-previous'}
 */
export function recoverInterruptedRestore(dbFile) {
  const aside = `${dbFile}.before-restore`
  rmSync(`${dbFile}.restoring`, { force: true })
  if (!existsSync(aside)) return 'none'
  for (const ext of ['', '-wal', '-shm']) rmSync(`${dbFile}${ext}`, { force: true })
  renameSync(aside, dbFile)
  for (const ext of ['-wal', '-shm']) if (existsSync(`${aside}${ext}`)) renameSync(`${aside}${ext}`, `${dbFile}${ext}`)
  return 'returned-previous'
}
