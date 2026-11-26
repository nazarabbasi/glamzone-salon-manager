/**
 * Backup & Restore: verified backups, external drive (incl. a changed drive letter and a missing
 * drive), retention that never loses the last good backup, safe restore with password + RESTORE,
 * other-installation confirmation, automatic rollback, interrupted-restore recovery, start-up /
 * daily / closing backups — and Super Admin only.
 *
 * Every test uses its own temporary folders; "drives" are folders treated as drive roots.
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { createTestApp, ok, createAdminAccount } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { listBackups, retentionPlan, sha256File, inspectDatabaseFile } from '../src/main/backup/backupFiles.js'
import { recoverInterruptedRestore, MARKER_FILE, BACKUP_WARNING } from '../src/main/backup/manager.js'
import { verifyActivityLog } from '../src/main/services/activity.js'
import { runMigrations } from '../src/main/db/migrate.js'
import { MIGRATIONS } from '../src/main/db/migrations/index.js'
import { P } from '../src/main/security/permissions.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const customers = (db) => db.prepare('SELECT full_name FROM customers ORDER BY id').all().map((r) => r.full_name)
const setting = (db, key) => JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key).value)
const actions = (db, prefix = 'backup.') => db.prepare('SELECT action, details FROM audit_log WHERE action LIKE ? ORDER BY id').all(`${prefix}%`).map((r) => ({ action: r.action, ...JSON.parse(r.details ?? '{}') }))

/** A salon with an owner (sender 1) and a signed-in Admin (sender 2). */
async function salon(backupOptions = {}) {
  const app = await createTestApp({ backupOptions })
  ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Nazar Abbasi', password: 'Glamzone2026' }))
  await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Sana Front Desk', password: 'Temp2026pass' })
  ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
  ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
  ok(await app.call(OWNER, 'customers:create', { fullName: 'Ayesha Khan' }))
  return app
}
const signInOwner = async (app) => ok(await app.call(OWNER, 'auth:login', { username: 'owner', password: 'Glamzone2026' }))

/** Folders that behave like drive roots (E:\, F:\ ...) for the external-drive tests. */
function drives(app) {
  const base = join(app.dir, 'drives')
  mkdirSync(base, { recursive: true })
  const root = (letter) => join(base, `drive${letter}`) + '\\'
  return {
    root,
    opts: {
      listDrives: () => readdirSync(base).map((d) => join(base, d) + '\\'),
      rootOf: (dir) => /^(.*?[\\/]drive[A-Z][\\/])/.exec(dir)?.[1] ?? dir.slice(0, 3)
    }
  }
}

describe('making backups', () => {
  test('Back up now: a checked, self-contained copy with its manifest, recorded in the log', async () => {
    const app = await salon()
    const r = ok(await app.call(OWNER, 'backups:backupNow', {}))
    assert.match(r.file, /^glamzone_\d{4}-\d{2}-\d{2}_\d{6}_manual\.db$/)
    const dir = join(app.dir, 'backups')
    const files = readdirSync(dir).sort()
    assert.deepEqual(files, [r.file, r.file.replace('.db', '.json')].sort(), 'no -wal/-shm/.partial files')
    const m = JSON.parse(readFileSync(join(dir, r.file.replace('.db', '.json')), 'utf8'))
    assert.equal(m.format, 'glamzone-backup-v1')
    assert.equal(m.kind, 'manual')
    assert.equal(m.createdBy, 'owner')
    assert.equal(m.schemaVersion, MIGRATIONS.length)
    assert.equal(m.installationId, setting(app.db, 'installation_id'))
    assert.equal(m.sha256, await sha256File(join(dir, r.file)))
    assert.deepEqual({ customers: m.counts.customers, users: m.counts.users }, { customers: 1, users: 2 })
    assert.equal(readFileSync(join(dir, r.file))[18], 1, 'standalone file (no WAL needed)')
    assert.equal(inspectDatabaseFile(join(dir, r.file)).ok, true)
    const log = actions(app.db).at(-1)
    assert.deepEqual({ action: log.action, kind: log.kind, file: log.file, external: log.external }, { action: 'backup.created', kind: 'manual', file: r.file, external: 'not set up' })
    // Later changes are not in the backup.
    ok(await app.call(OWNER, 'customers:create', { fullName: 'Later Customer' }))
    assert.equal(inspectDatabaseFile(join(dir, r.file)).counts.customers, 1)
    app.cleanup()
  })

  test('status and list for the Backup & Restore page', async () => {
    const clock = { t: Date.now() }
    const app = await salon({ now: () => new Date(clock.t) })
    let s = ok(await app.call(OWNER, 'backups:status', {}))
    assert.equal(s.lastBackup, null)
    assert.equal(s.reminders.noRecentBackup, false, 'a brand-new installation is not nagged')
    clock.t += 4 * 864e5
    assert.equal(ok(await app.call(OWNER, 'backups:status', {})).reminders.noRecentBackup, true, 'but is after 3 days with no backup at all')
    clock.t -= 4 * 864e5
    assert.equal(s.warning, BACKUP_WARNING)
    assert.equal(s.autoEnabled, true)
    ok(await app.call(OWNER, 'backups:backupNow', {}))
    s = ok(await app.call(OWNER, 'backups:status', {}))
    assert.equal(s.reminders.noRecentBackup, false)
    assert.equal(s.lastBackup.kind, 'manual')
    const [b] = ok(await app.call(OWNER, 'backups:list', {}))
    assert.equal(b.kindLabel, 'Manual')
    assert.equal(b.protected, true)
    assert.equal(b.otherInstallation, false)
    assert.deepEqual(Object.keys(b.locations), ['local'])
    assert.equal(b.locations.local.good, true)
    ok(await app.call(OWNER, 'backups:setAuto', { enabled: false }))
    assert.equal(ok(await app.call(OWNER, 'backups:status', {})).autoEnabled, false)
    clock.t += 4 * 864e5
    assert.equal(ok(await app.call(OWNER, 'backups:status', {})).reminders.noRecentBackup, true, 'reminder after 3 days without a backup')
    app.cleanup()
  })

  test('Verify finds a damaged backup and marks it as not usable', async () => {
    const app = await salon()
    const r = ok(await app.call(OWNER, 'backups:backupNow', {}))
    assert.equal(ok(await app.call(OWNER, 'backups:verify', { id: r.file, location: 'local' })).ok, true)
    const path = join(app.dir, 'backups', r.file)
    const bytes = readFileSync(path)
    bytes[bytes.length - 100] ^= 0xff
    writeFileSync(path, bytes)
    const v = ok(await app.call(OWNER, 'backups:verify', { id: r.file, location: 'local' }))
    assert.equal(v.ok, false)
    assert.match(v.problems[0], /checksum differs/)
    assert.equal(ok(await app.call(OWNER, 'backups:list', {}))[0].locations.local.good, false)
    assert.deepEqual(actions(app.db).slice(-2).map((a) => a.action), ['backup.verified', 'backup.verify_failed'])
    // Names are checked; paths are never accepted.
    assert.equal(err(await app.call(OWNER, 'backups:verify', { id: '..\\..\\x.db', location: 'local' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'backups:verify', { id: r.file, location: 'local', path: 'C:\\x' })).code, 'VALIDATION')
    app.cleanup()
  })

  test('a failed backup is reported, recorded and removes nothing', async () => {
    let fail = false
    const app = await salon({ hooks: { beforeBackup: () => { if (fail) throw new Error('disk error (simulated)') } } })
    const first = ok(await app.call(OWNER, 'backups:backupNow', {}))
    fail = true
    const e = err(await app.call(OWNER, 'backups:backupNow', {}))
    assert.equal(e.code, 'BACKUP_FAILED')
    assert.match(e.message, /disk error/)
    assert.ok(existsSync(join(app.dir, 'backups', first.file)), 'the earlier backup is untouched')
    assert.equal(ok(await app.call(OWNER, 'backups:status', {})).lastFailure.message, 'disk error (simulated)')
    assert.equal(actions(app.db).at(-1).action, 'backup.failed')
    app.cleanup()
  })
})

describe('retention (14 daily, 8 weekly, 12 monthly per location)', () => {
  const day = (n, kind = 'daily', extra = {}) => ({
    file: `glamzone_${n}_${kind}.db`,
    kind,
    createdAt: new Date(Date.UTC(2026, 0, 1) + n * 864e5 + 6 * 3600e3).toISOString(),
    lastCheck: { ok: true },
    present: true,
    ...extra
  })

  test('keeps exactly the newest per day / week / month and every protected backup', () => {
    const list = []
    for (let n = 0; n < 400; n++) list.push(day(n, 'daily'), { ...day(n, 'shutdown'), createdAt: new Date(Date.parse(day(n).createdAt) + 10 * 3600e3).toISOString() })
    for (const kind of ['manual', 'pre-upgrade', 'pre-update', 'pre-restore']) list.push(day(5, kind))
    const { keep, remove } = retentionPlan(list)
    const kept = keep.filter((m) => m.kind === 'daily' || m.kind === 'shutdown')
    // 14 days + up to 8 weeks + up to 12 months, overlapping at the newest end.
    assert.ok(kept.length >= 14 && kept.length <= 14 + 8 + 12, String(kept.length))
    const days = new Set(kept.map((m) => m.createdAt.slice(0, 10)))
    assert.equal(kept.length, days.size, 'one per day at most')
    assert.ok(kept.every((m) => m.kind === 'shutdown'), 'the newest of each day is kept (the closing one)')
    assert.equal(keep.filter((m) => ['manual', 'pre-upgrade', 'pre-update', 'pre-restore'].includes(m.kind)).length, 4, 'protected kinds are never removed')
    assert.ok(remove.every((m) => m.kind === 'daily' || m.kind === 'shutdown'))
    assert.equal(keep.length + remove.length, list.length)
    const newest = list.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
    assert.ok(keep.includes(newest))
  })

  test('never removes a just-restored backup, and never removes anything if no good backup would remain', () => {
    const list = Array.from({ length: 30 }, (_, n) => day(n))
    const target = list[2].file
    assert.ok(!retentionPlan(list, { protectedFiles: new Set([target]) }).remove.some((m) => m.file === target))
    const allBad = Array.from({ length: 30 }, (_, n) => day(n, 'daily', { lastCheck: { ok: false } }))
    assert.deepEqual(retentionPlan(allBad).remove, [])
    const missing = Array.from({ length: 30 }, (_, n) => day(n, 'daily', { present: n < 29 ? false : true }))
    assert.ok(retentionPlan(missing).keep.some((m) => m.present), 'the only present backup is kept')
  })

  test('clean-up runs after each new backup, in each location, and is recorded', async () => {
    const clock = { t: Date.parse('2026-01-01T06:00:00Z') }
    const app = await salon({ now: () => new Date(clock.t) })
    for (let n = 0; n < 20; n++) {
      clock.t += 864e5
      await app.backups.dailyIfDue()
    }
    const left = listBackups(join(app.dir, 'backups')).filter((m) => m.kind === 'daily')
    assert.ok(left.length < 20 && left.length >= 14, String(left.length))
    assert.ok(actions(app.db).some((a) => a.action === 'backup.cleanup' && a.location === 'this computer'))
    app.cleanup()
  })
})

describe('external drive', () => {
  test('choose a folder: marker written, newest backup copied, later backups copied and checked', async () => {
    let d
    const app = await salon({ listDrives: () => d.opts.listDrives(), rootOf: (x) => d.opts.rootOf(x) })
    d = drives(app)
    mkdirSync(d.root('E'), { recursive: true })
    ok(await app.call(OWNER, 'backups:backupNow', {}))
    app.dialogs.folder = join(d.root('E'), 'Salon')
    const r = ok(await app.call(OWNER, 'backups:chooseExternal', {}))
    assert.equal(r.chosen, true)
    assert.equal(r.dir, join(d.root('E'), 'Salon', 'Glamzone Backups'))
    assert.ok(existsSync(join(r.dir, MARKER_FILE)))
    assert.ok(r.copied && existsSync(join(r.dir, r.copied)), 'newest backup copied straight away')
    const b = ok(await app.call(OWNER, 'backups:backupNow', {}))
    assert.equal(b.external, 'saved')
    assert.equal(await sha256File(join(r.dir, b.file)), await sha256File(join(app.dir, 'backups', b.file)))
    const entry = ok(await app.call(OWNER, 'backups:list', {})).find((x) => x.id === b.file)
    assert.deepEqual(Object.keys(entry.locations).sort(), ['external', 'local'])
    assert.equal(ok(await app.call(OWNER, 'backups:verify', { id: b.file, location: 'external' })).ok, true)
    // Cancelled dialog: nothing changes.
    app.dialogs.folder = null
    assert.deepEqual(ok(await app.call(OWNER, 'backups:chooseExternal', {})), { chosen: false })
    app.cleanup()
  })

  test('the drive gets another letter: Glamzone finds it again and says so', async () => {
    let d
    const app = await salon({ listDrives: () => d.opts.listDrives(), rootOf: (x) => d.opts.rootOf(x) })
    d = drives(app)
    mkdirSync(d.root('E'), { recursive: true })
    app.dialogs.folder = d.root('E')
    ok(await app.call(OWNER, 'backups:chooseExternal', {}))
    renameSync(d.root('E'), d.root('G')) // Windows now calls the same drive G:
    const s = ok(await app.call(OWNER, 'backups:status', {}))
    assert.equal(s.external.available, true)
    assert.equal(s.external.dir, join(d.root('G'), 'Glamzone Backups'))
    assert.equal(s.external.relocatedFrom, join(d.root('E'), 'Glamzone Backups'))
    assert.equal(ok(await app.call(OWNER, 'backups:backupNow', {})).external, 'saved')
    assert.ok(actions(app.db).some((a) => a.action === 'backup.external_relocated'))
    // Still explained on the next look (the drive is usually found by the start-up backup).
    assert.equal(ok(await app.call(OWNER, 'backups:status', {})).external.relocatedFrom, join(d.root('E'), 'Glamzone Backups'))
    app.cleanup()
  })

  test('drive not connected: backups still go to this computer; the owner is told', async () => {
    let d
    const clock = { t: Date.now() }
    const app = await salon({ listDrives: () => d.opts.listDrives(), rootOf: (x) => d.opts.rootOf(x), now: () => new Date(clock.t) })
    d = drives(app)
    mkdirSync(d.root('E'), { recursive: true })
    app.dialogs.folder = d.root('E')
    ok(await app.call(OWNER, 'backups:chooseExternal', {}))
    renameSync(d.root('E'), join(app.dir, 'unplugged')) // drive removed
    const r = ok(await app.call(OWNER, 'backups:backupNow', {}))
    assert.equal(r.external, 'not connected')
    assert.ok(existsSync(join(app.dir, 'backups', r.file)), 'local backup made')
    let s = ok(await app.call(OWNER, 'backups:status', {}))
    assert.equal(s.external.available, false)
    assert.ok(s.external.missingSince)
    assert.equal(s.reminders.externalOverdue, false)
    clock.t += 8 * 864e5
    s = ok(await app.call(OWNER, 'backups:status', {}))
    assert.equal(s.reminders.externalOverdue, true, 'reminder after 7 days without a USB backup')
    assert.equal(err(await app.call(OWNER, 'backups:verify', { id: r.file, location: 'external' })).code, 'VALIDATION')
    renameSync(join(app.dir, 'unplugged'), d.root('E')) // plugged back in
    assert.equal(ok(await app.call(OWNER, 'backups:backupNow', {})).external, 'saved')
    ok(await app.call(OWNER, 'backups:clearExternal', {}))
    assert.equal(ok(await app.call(OWNER, 'backups:status', {})).external.configured, false)
    app.cleanup()
  })

  test("Glamzone's own backups folder cannot be chosen as the external drive", async () => {
    const app = await salon()
    app.dialogs.folder = join(app.dir, 'backups')
    assert.equal(err(await app.call(OWNER, 'backups:chooseExternal', {})).code, 'VALIDATION')
    app.cleanup()
  })
})

describe('restore', () => {
  async function prepared(app, source = null) {
    const list = ok(await app.call(OWNER, 'backups:list', {}))
    return ok(await app.call(OWNER, 'backups:prepareRestore', source ?? { id: list.find((b) => b.kind === 'manual').id, location: 'local' }))
  }

  test('restores the backup after password + RESTORE; signs everyone out; keeps this computer\'s identity', async () => {
    const app = await salon()
    const installation = setting(app.db, 'installation_id')
    const b = ok(await app.call(OWNER, 'backups:backupNow', {}))
    ok(await app.call(OWNER, 'customers:create', { fullName: 'Bushra Ali' }))
    ok(await app.call(OWNER, 'settings:update', { receiptFooter: 'Changed after the backup' }))
    assert.deepEqual(customers(app.db), ['Ayesha Khan', 'Bushra Ali'])

    const p = await prepared(app)
    assert.equal(p.ok, true)
    assert.equal(p.backup.fileName, b.file)
    assert.equal(p.backup.checksum, 'matches')
    assert.equal(p.backup.counts.customers, 1)
    assert.equal(p.current.counts.customers, 2)
    assert.equal(p.otherInstallation, false)
    assert.ok(p.token)

    let e = err(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'wrong-password', confirmText: 'RESTORE' }))
    assert.equal(e.code, 'VALIDATION')
    assert.match(e.message, /password is not correct/)
    assert.equal(actions(app.db).at(-1).action, 'backup.restore_password_failed')
    e = err(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'restore' }))
    assert.match(e.message, /Type RESTORE/)
    assert.equal(err(await app.call(ADMIN, 'backups:confirmRestore', { token: p.token, password: 'Salon2026safe', confirmText: 'RESTORE' })).code, 'FORBIDDEN')

    const r = ok(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE' }))
    assert.equal(r.restored, true)
    assert.match(r.preRestoreBackup, /_pre-restore\.db$/)
    assert.deepEqual(customers(app.db), ['Ayesha Khan'], 'data is back to the backup')
    assert.equal(setting(app.db, 'receipt_footer'), 'Thank you for visiting Glamzone!', 'salon settings come from the backup')
    assert.equal(setting(app.db, 'installation_id'), installation, "this computer's identity is kept")
    // Everyone is signed out (accounts and passwords are those of the backup).
    assert.equal(err(await app.call(OWNER, 'customers:search', {})).code, 'UNAUTHENTICATED')
    assert.equal(err(await app.call(ADMIN, 'customers:search', {})).code, 'UNAUTHENTICATED')
    await signInOwner(app)
    const restored = actions(app.db).find((a) => a.action === 'backup.restored')
    assert.equal(restored.restoredBy, 'owner')
    assert.equal(restored.backup, b.file)
    assert.equal(restored.preRestoreBackup, r.preRestoreBackup)
    assert.equal(verifyActivityLog(app.db).ok, true, 'the restored activity log verifies')
    // The pre-restore backup holds the data from just before the restore.
    const pre = listBackups(join(app.dir, 'backups')).find((m) => m.file === r.preRestoreBackup)
    assert.equal(pre.counts.customers, 2)
    const list = ok(await app.call(OWNER, 'backups:list', {}))
    assert.equal(list.find((x) => x.id === b.file).protected, true)
    assert.equal(list.find((x) => x.id === r.preRestoreBackup).protected, true)
    assert.ok(!existsSync(`${app.file}.before-restore`), 'temporary files removed')
    assert.ok(!existsSync(join(app.dir, 'restore-work')))
    // The token cannot be used twice.
    assert.equal(err(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE' })).code, 'VALIDATION')
    app.cleanup()
  })

  test('every other request is refused while the database is being replaced', async () => {
    let app
    let during = null
    app = await salon({ hooks: { afterSwap: () => { during = app.router.dispatch(ADMIN, 'customers:search', {}) } } })
    ok(await app.call(OWNER, 'backups:backupNow', {}))
    const p = await prepared(app)
    ok(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE' }))
    const res = await during
    assert.equal(res.error.code, 'MAINTENANCE')
    assert.match(res.error.message, /restoring a backup/)
    await signInOwner(app)
    ok(await app.call(OWNER, 'customers:search', {}))
    app.cleanup()
  })

  test('closing Glamzone during a restore waits for it to finish, then makes the closing backup', async () => {
    let app
    let closing = null
    app = await salon({ hooks: { afterSwap: () => { closing = app.backups.onShutdown() } } })
    ok(await app.call(OWNER, 'backups:backupNow', {}))
    ok(await app.call(OWNER, 'customers:create', { fullName: 'Bushra Ali' }))
    const p = await prepared(app)
    ok(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE' }))
    const r = await closing
    assert.ok(r && r.kind === 'shutdown', 'closing backup made after the restore finished')
    const m = listBackups(join(app.dir, 'backups')).find((b) => b.file === r.file)
    assert.equal(m.counts.customers, 1, 'it contains the restored data')
    app.cleanup()
  })

  test('if anything fails after the swap, the previous database comes back unchanged', async () => {
    const app = await salon({ hooks: { afterOpen: () => { throw new Error('simulated failure while opening') } } })
    ok(await app.call(OWNER, 'backups:backupNow', {}))
    ok(await app.call(OWNER, 'customers:create', { fullName: 'Bushra Ali' }))
    const p = await prepared(app)
    const e = err(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE' }))
    assert.equal(e.code, 'RESTORE_FAILED')
    assert.match(e.message, /Nothing was changed/)
    assert.deepEqual(customers(app.db), ['Ayesha Khan', 'Bushra Ali'])
    assert.equal(app.db.pragma('quick_check', { simple: true }), 'ok')
    assert.equal(actions(app.db).at(-1).action, 'backup.restore_failed')
    assert.equal(verifyActivityLog(app.db).ok, true)
    await signInOwner(app)
    ok(await app.call(OWNER, 'customers:search', {}), 'not stuck in maintenance')
    assert.ok(!existsSync(`${app.file}.before-restore`))
    app.cleanup()
  })

  test('a backup from another installation needs an extra confirmation; the identity stays', async () => {
    const other = await salon()
    ok(await other.call(OWNER, 'customers:create', { fullName: 'Other Salon Customer' }))
    const ob = ok(await other.call(OWNER, 'backups:backupNow', {}))
    const app = await salon()
    const mine = setting(app.db, 'installation_id')
    const carried = join(app.dir, 'usb-copy')
    mkdirSync(carried)
    for (const f of [ob.file, ob.file.replace('.db', '.json')]) copyFileSync(join(other.dir, 'backups', f), join(carried, f))
    app.dialogs.file = join(carried, ob.file)
    const p = ok(await app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
    assert.equal(p.ok, true)
    assert.equal(p.otherInstallation, true)
    assert.equal(p.backup.location, 'file')
    assert.equal(p.backup.checksum, 'matches')
    assert.equal(p.backup.counts.customers, 2)
    assert.match(err(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE' })).message, /another installation/)
    ok(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE', confirmOtherInstallation: true }))
    assert.deepEqual(customers(app.db), ['Ayesha Khan', 'Other Salon Customer'])
    assert.equal(setting(app.db, 'installation_id'), mine)
    await signInOwner(app)
    assert.equal(actions(app.db).find((a) => a.action === 'backup.restored').fromOtherInstallation, true)
    other.cleanup()
    app.cleanup()
  })

  test('damaged, foreign, newer-version and unknown files are refused before anything changes', async () => {
    const app = await salon()
    const b = ok(await app.call(OWNER, 'backups:backupNow', {}))
    const dir = join(app.dir, 'candidates')
    mkdirSync(dir)
    // Damaged (checksum file present).
    copyFileSync(join(app.dir, 'backups', b.file), join(dir, 'damaged.db'))
    copyFileSync(join(app.dir, 'backups', b.file.replace('.db', '.json')), join(dir, 'damaged.json'))
    const bytes = readFileSync(join(dir, 'damaged.db'))
    bytes[4096 + 50] ^= 0xff
    writeFileSync(join(dir, 'damaged.db'), bytes)
    // Newer version of Glamzone.
    copyFileSync(join(app.dir, 'backups', b.file), join(dir, 'newer.db'))
    const n = new Database(join(dir, 'newer.db'))
    n.prepare("INSERT INTO schema_migrations (id, name) VALUES (999, 'future')").run()
    n.close()
    // Not Glamzone at all, and not a database at all.
    const x = new Database(join(dir, 'other.db'))
    x.exec('CREATE TABLE t (a)')
    x.close()
    writeFileSync(join(dir, 'text.db'), 'hello')
    for (const [file, pattern] of [['damaged.db', /checksum differs/], ['newer.db', /newer version of Glamzone/], ['other.db', /not a Glamzone database/], ['text.db', /not a readable database/]]) {
      app.dialogs.file = join(dir, file)
      const p = ok(await app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
      assert.equal(p.ok, false, file)
      assert.equal(p.token, undefined)
      assert.match(p.problems.join(' '), pattern, file)
    }
    assert.deepEqual(customers(app.db), ['Ayesha Khan'])
    app.cleanup()
  })

  test('an older backup is upgraded after restoring', async () => {
    const app = await salon()
    const dir = join(app.dir, 'old')
    mkdirSync(dir)
    const old = new Database(join(dir, 'glamzone-old.db'))
    old.pragma('foreign_keys = ON')
    runMigrations(old, MIGRATIONS.slice(0, 8))
    old.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', (SELECT 'x'), 'super_admin')").run()
    old.prepare("INSERT INTO customers (full_name, name_key) VALUES ('From Version 8', 'from version 8')").run()
    old.close()
    app.dialogs.file = join(dir, 'glamzone-old.db')
    const p = ok(await app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
    assert.equal(p.ok, true, p.problems.join())
    assert.equal(p.willUpgrade, true)
    assert.equal(p.unknownInstallation, true)
    assert.equal(p.backup.checksum, 'no checksum file found next to the backup')
    ok(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: 'Glamzone2026', confirmText: 'RESTORE', confirmOtherInstallation: true }))
    assert.equal(app.db.prepare('SELECT MAX(id) v FROM schema_migrations').get().v, MIGRATIONS.length)
    assert.deepEqual(customers(app.db), ['From Version 8'])
    assert.ok(listBackups(join(app.dir, 'backups')).some((m) => m.kind === 'pre-upgrade'), 'its pre-upgrade copy is kept as a backup')
    app.cleanup()
  })

  test('an interrupted restore (power cut) puts the previous database back at the next start', async () => {
    const app = await salon()
    const file = app.file
    app.backups // keep reference
    const db = app.db
    db.pragma('wal_checkpoint(TRUNCATE)')
    copyFileSync(file, `${file}.before-restore`)
    writeFileSync(`${file}.restoring`, 'half-copied')
    // Simulate the crash moment: the new file was half in place.
    db.close()
    writeFileSync(file, 'garbage')
    assert.equal(recoverInterruptedRestore(file), 'returned-previous')
    assert.ok(!existsSync(`${file}.before-restore`) && !existsSync(`${file}.restoring`))
    const back = new Database(file, { readonly: true })
    assert.deepEqual(back.prepare('SELECT full_name FROM customers').all().map((r) => r.full_name), ['Ayesha Khan'])
    back.close()
    assert.equal(recoverInterruptedRestore(file), 'none')
    app.db = new Database(file)
    app.cleanup()
  })
})

describe('automatic backups', () => {
  test('first start each day, closing, pre-update, and adopting the pre-upgrade copy', async () => {
    const clock = { t: Date.parse('2026-03-10T05:00:00Z') }
    const app = await salon({ now: () => new Date(clock.t) })
    const dir = join(app.dir, 'backups')
    assert.ok(await app.backups.dailyIfDue())
    assert.equal(await app.backups.dailyIfDue(), null, 'once per day')
    clock.t += 3600e3
    assert.equal(await app.backups.dailyIfDue(), null)
    clock.t += 864e5
    assert.ok(await app.backups.dailyIfDue(), 'next day')
    assert.ok(await app.backups.onShutdown())
    // One automatic backup is kept per day: the closing backup replaces that day's morning one.
    assert.deepEqual(listBackups(dir).map((m) => [m.kind, m.createdAt.slice(0, 10)]), [['shutdown', '2026-03-11'], ['daily', '2026-03-10']])

    // A pre-upgrade copy made by the database code before migrations.
    await app.db.backup(join(dir, 'pre-upgrade-v9-2026-03-11T05-00-00-000Z.db'))
    const done = await app.backups.startup({ preUpgradeFile: join(dir, 'pre-upgrade-v9-2026-03-11T05-00-00-000Z.db'), lastAppVersion: '0.9.0' })
    assert.equal(done.length, 1, 'no extra pre-update backup when the pre-upgrade copy exists')
    assert.ok(listBackups(dir).some((m) => m.kind === 'pre-upgrade'))
    assert.ok(!existsSync(join(dir, 'pre-upgrade-v9-2026-03-11T05-00-00-000Z.db')), 'renamed into a normal backup')
    // First start after an update without a database upgrade.
    await app.backups.startup({ lastAppVersion: '0.9.0' })
    assert.ok(listBackups(dir).some((m) => m.kind === 'pre-update'))
    await app.backups.startup({ lastAppVersion: 'test' })
    assert.equal(listBackups(dir).filter((m) => m.kind === 'pre-update').length, 1, 'not when the version is unchanged')

    ok(await app.call(OWNER, 'backups:setAuto', { enabled: false }))
    clock.t += 864e5
    assert.equal(await app.backups.dailyIfDue(), null, 'automatic backups off')
    assert.equal(await app.backups.onShutdown(), null)
    app.cleanup()
  })
})

describe('pre-upgrade copies of older databases', () => {
  test('a version 1 database without an owner yet is still kept as a backup', async () => {
    const app = await salon()
    const dir = join(app.dir, 'backups')
    mkdirSync(dir, { recursive: true })
    const old = new Database(join(dir, 'pre-upgrade-v1-2026-01-01T00-00-00-000Z.db'))
    runMigrations(old, MIGRATIONS.slice(0, 1))
    old.close()
    const done = await app.backups.startup({ preUpgradeFile: join(dir, 'pre-upgrade-v1-2026-01-01T00-00-00-000Z.db') })
    assert.equal(done.length, 1)
    const m = listBackups(dir).find((b) => b.kind === 'pre-upgrade')
    assert.equal(m.schemaVersion, 1)
    assert.equal(ok(await app.call(OWNER, 'backups:verify', { id: m.file, location: 'local' })).ok, true, 'its check passes')
    // But it cannot be restored: nobody could sign in.
    const p = ok(await app.call(OWNER, 'backups:prepareRestore', { id: m.file, location: 'local' }))
    assert.equal(p.ok, false)
    assert.match(p.problems.join(), /no Super Admin/)
    app.cleanup()
  })

  test('a copy that fails its check is kept but not retried at every start', async () => {
    const app = await salon()
    const dir = join(app.dir, 'backups')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'pre-upgrade-v3-2026-01-01T00-00-00-000Z.db'), 'not a database')
    assert.deepEqual(await app.backups.startup({}), [])
    assert.ok(existsSync(join(dir, 'pre-upgrade-v3-2026-01-01T00-00-00-000Z.not-verified.db')), 'kept, renamed')
    assert.deepEqual(await app.backups.startup({}), [])
    assert.equal(actions(app.db).filter((a) => a.action === 'backup.failed').length, 1, 'reported once')
    app.cleanup()
  })
})

describe('before first-time setup', () => {
  test('no automatic backups until the owner account exists (nothing to back up yet)', async () => {
    const app = await createTestApp()
    assert.equal(await app.backups.dailyIfDue(), null)
    assert.equal(await app.backups.onShutdown(), null)
    assert.deepEqual(await app.backups.startup({ lastAppVersion: '0.0.1' }), [])
    assert.equal(ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' })) !== null, true)
    assert.ok(await app.backups.dailyIfDue(), 'after setup it works')
    assert.equal(actions(app.db).filter((a) => a.action === 'backup.failed').length, 0)
    app.cleanup()
  })
})

describe('access', () => {
  test('every Backup & Restore route is Super Admin only; Admin is refused and recorded; no delete route', async () => {
    const app = await salon()
    const routes = app.router.describe().filter((r) => r.channel.startsWith('backups:'))
    assert.equal(routes.length, 9)
    for (const r of routes) assert.equal(r.access, P.BACKUP_MANAGE, r.channel)
    assert.ok(!routes.some((r) => /delete|remove/i.test(r.channel)), 'no delete route (decision B5)')
    for (const r of routes) assert.equal(err(await app.call(ADMIN, r.channel, {})).code, 'FORBIDDEN', r.channel)
    assert.equal(readdirSync(app.dir).includes('backups') ? readdirSync(join(app.dir, 'backups')).length : 0, 0, 'nothing was created')
    const denied = app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'security.access_denied' AND details LIKE '%backups:%'").get().n
    assert.equal(denied, 9)
    app.cleanup()
  })
})
