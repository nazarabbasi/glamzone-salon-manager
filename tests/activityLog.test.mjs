/**
 * Activity Log: Super Admin-only access, filters, plain-English descriptions, CSV export in
 * Pakistan time, no secrets anywhere, and the tamper-evident fingerprint chain.
 *
 * Tampering is simulated the way an outside tool would do it: by removing the protective
 * triggers and editing the database file directly. Glamzone itself has no way to do this.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { MIGRATIONS } from '../src/main/db/migrations/index.js'
import { runMigrations } from '../src/main/db/migrate.js'
import { verifyActivityLog, recordAppStart, listActivity } from '../src/main/services/activity.js'
import { audit } from '../src/main/services/audit.js'
import { P } from '../src/main/security/permissions.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const PASSWORDS = ['Glamzone2026', 'Temp2026pass', 'Salon2026safe']

async function salon() {
  const app = await createTestApp()
  const setup = ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Nazar Abbasi', password: 'Glamzone2026' }))
  await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Sana Front Desk', password: 'Temp2026pass' })
  ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
  ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
  const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
  const haircut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' })).id
  const hira = (await addEmployee(app, OWNER, { fullName: 'Hira' })).id
  const ayesha = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
  const visit = ok(await app.call(ADMIN, 'visits:create', { customerId: ayesha, services: [{ serviceId: haircut, staffId: hira }] }))
  const bills = app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').all(visit.id).map((b) => b.id)
  const pay = ok(await app.call(ADMIN, 'checkout:collect', { billIds: bills, tenders: [{ method: 'cash', amount: '1500' }] }))
  // A failed sign-in with an unknown username, and one with a wrong password.
  await app.call(9, 'auth:login', { username: 'ghost', password: 'NotAPassword1' })
  await app.call(9, 'auth:login', { username: 'frontdesk', password: 'WrongGuess2026' })
  return { app, recoveryKey: setup.recoveryKey, ayesha, visitId: visit.id, receiptNo: pay.receiptNo, receiptId: pay.receiptId }
}

describe('Activity Log', () => {
  let s
  let app
  before(async () => {
    s = await salon()
    app = s.app
  })
  after(() => app.cleanup())

  test('every Activity Log route is Super Admin only; Admin is refused and the attempt is recorded', async () => {
    const routes = app.router.describe().filter((r) => r.channel.startsWith('activity:'))
    assert.deepEqual(routes.map((r) => r.channel).sort(), ['activity:exportCsv', 'activity:get', 'activity:list', 'activity:meta', 'activity:verify'])
    for (const r of routes) assert.equal(r.access, P.AUDIT_VIEW, `${r.channel} must require audit.view`)
    const before = app.savedFiles.length
    for (const [channel, payload] of [['activity:meta', {}], ['activity:list', {}], ['activity:get', { id: 1 }], ['activity:verify', {}], ['activity:exportCsv', {}]]) {
      assert.equal(err(await app.call(ADMIN, channel, payload)).code, 'FORBIDDEN', channel)
    }
    assert.equal(app.savedFiles.length, before, 'no file was written for the Admin')
    const denied = app.db.prepare("SELECT details FROM audit_log WHERE action = 'security.access_denied' AND user_id = ?").all(ADMIN).map((r) => JSON.parse(r.details).channel)
    assert.ok(denied.includes('activity:exportCsv') && denied.includes('activity:list'))
  })

  test('there is no way to edit or delete activity through the app', () => {
    const writes = app.router.describe().filter((r) => /^(activity|audit):/.test(r.channel) && /update|delete|remove|edit|clear|purge/i.test(r.channel))
    assert.deepEqual(writes, [])
    assert.throws(() => app.db.prepare("UPDATE audit_log SET action = 'x'").run(), /append-only/)
    assert.throws(() => app.db.prepare('DELETE FROM audit_log').run(), /append-only/)
  })

  test('records are described in plain English with item references', async () => {
    const { rows } = ok(await app.call(OWNER, 'activity:list', { limit: 200 }))
    const find = (action) => rows.find((r) => r.action === action)
    const pay = find('payment.collect')
    assert.equal(pay.title, 'Collected payment')
    assert.equal(pay.reference, s.receiptNo)
    assert.match(pay.summary, /Cash Rs 1,500/)
    assert.equal(pay.userName, 'Sana Front Desk')
    assert.equal(pay.groupLabel, 'Payments & discounts')
    const visit = find('visit.create')
    assert.equal(visit.reference, 'Ayesha Khan')
    assert.match(visit.summary, /Haircut \(Hira\)/)
    const unknown = rows.find((r) => r.action === 'auth.login_failed' && r.userId === null)
    assert.equal(unknown.summary, 'Unknown username "ghost"')
    assert.equal(unknown.userName, null)
    const wrong = rows.find((r) => r.action === 'auth.login_failed' && r.userId === ADMIN)
    assert.match(wrong.summary, /Wrong password \(attempt 1\)/)
    assert.equal(find('customer.create').reference, 'Ayesha Khan')
    assert.equal(find('audit.chain_started').title, 'Activity log fingerprint chain started')
    // Newest first.
    assert.deepEqual(rows.map((r) => r.id), [...rows.map((r) => r.id)].sort((a, b) => b - a))
  })

  test('a record shows its details in readable form', async () => {
    const pay = ok(await app.call(OWNER, 'activity:list', { search: s.receiptNo })).rows.find((r) => r.action === 'payment.collect')
    const d = ok(await app.call(OWNER, 'activity:get', { id: pay.id }))
    const map = Object.fromEntries(d.fields.map((f) => [f.label, f.value]))
    assert.equal(map['Receipt no'], s.receiptNo)
    assert.equal(map['Tenders › #1 › Method'], 'Cash')
    assert.equal(map['Tenders › #1 › Amount'], 'Rs 1,500')
    assert.equal(err(await app.call(OWNER, 'activity:get', { id: 999999 })).code, 'VALIDATION')
  })

  test('filters: category, user, no signed-in user, search, dates; with paging and counts', async () => {
    const all = ok(await app.call(OWNER, 'activity:list', { limit: 200 }))
    assert.equal(all.count, app.db.prepare('SELECT COUNT(*) n FROM audit_log').get().n)

    const payments = ok(await app.call(OWNER, 'activity:list', { group: 'payments', limit: 200 }))
    assert.ok(payments.rows.some((r) => r.action === 'payment.collect'))
    assert.ok(payments.rows.every((r) => /^(payment|checkout|bill)\./.test(r.action)))

    const security = ok(await app.call(OWNER, 'activity:list', { group: 'security', limit: 200 }))
    assert.ok(security.rows.every((r) => /^(auth|security)\./.test(r.action)))

    const byAdmin = ok(await app.call(OWNER, 'activity:list', { userId: ADMIN, limit: 200 }))
    assert.ok(byAdmin.count > 0 && byAdmin.rows.every((r) => r.userId === ADMIN))

    const nobody = ok(await app.call(OWNER, 'activity:list', { userId: 'none', limit: 200 }))
    assert.ok(nobody.rows.some((r) => r.action === 'auth.login_failed') && nobody.rows.every((r) => r.userId === null))

    const search = ok(await app.call(OWNER, 'activity:list', { search: 'Ayesha' }))
    assert.ok(search.rows.some((r) => r.action === 'customer.create') && search.rows.some((r) => r.action === 'visit.create'))
    const wild = ok(await app.call(OWNER, 'activity:list', { search: '%' }))
    assert.equal(wild.count, 0, 'search text is literal, not a pattern')

    const future = ok(await app.call(OWNER, 'activity:list', { from: '2999-01-01T00:00:00.000Z' }))
    assert.equal(future.count, 0)
    const now = new Date()
    const today = ok(await app.call(OWNER, 'activity:list', { from: new Date(now - 3600e3).toISOString(), to: new Date(+now + 3600e3).toISOString(), limit: 200 }))
    assert.equal(today.count, all.count)

    const page1 = ok(await app.call(OWNER, 'activity:list', { limit: 5, offset: 0 }))
    const page2 = ok(await app.call(OWNER, 'activity:list', { limit: 5, offset: 5 }))
    assert.equal(page1.rows.length, 5)
    assert.ok(page1.rows.at(-1).id > page2.rows[0].id)
    assert.equal(page1.count, all.count)

    const meta = ok(await app.call(OWNER, 'activity:meta', {}))
    assert.deepEqual(meta.users.map((u) => u.name).sort(), ['Nazar Abbasi', 'Sana Front Desk'])
    assert.ok(meta.groups.some((g) => g.key === 'payments'))

    for (const bad of [{ group: 'nope' }, { from: 'yesterday' }, { userId: 'abc' }, { search: 'x'.repeat(101) }, { unknown: 1 }]) {
      assert.equal(err(await app.call(OWNER, 'activity:list', bad)).code, 'VALIDATION', JSON.stringify(bad))
    }
  })

  test('passwords, hashes, recovery keys and tokens never appear in the log, details or CSV', async () => {
    audit(app.db, { id: OWNER, username: 'owner' }, 'test.secrets', {
      details: { password: 'TopSecretPw1', passwordHash: 'scrypt$abc', token: 'tok-123', nested: { recoveryKey: 'RK-XYZ' }, note: 'visible' }
    })
    const hashes = app.db.prepare('SELECT password_hash FROM users').all().map((u) => u.password_hash)
    const recoveryHash = app.db.prepare("SELECT value FROM settings WHERE key LIKE '%recovery%'").all().map((r) => r.value)
    const list = ok(await app.call(OWNER, 'activity:list', { limit: 200 }))
    const details = await Promise.all(list.rows.map((r) => app.call(OWNER, 'activity:get', { id: r.id }).then(ok)))
    ok(await app.call(OWNER, 'activity:exportCsv', {}))
    const csv = app.savedFiles.at(-1).content
    const everything = JSON.stringify(list) + JSON.stringify(details) + csv
    for (const secret of [...PASSWORDS, 'NotAPassword1', 'WrongGuess2026', 'TopSecretPw1', 'scrypt$abc', 'tok-123', 'RK-XYZ', s.recoveryKey, ...hashes, ...recoveryHash]) {
      assert.ok(!everything.includes(secret), `secret leaked: ${String(secret).slice(0, 12)}…`)
    }
    const secretRecord = details.find((d) => d.action === 'test.secrets')
    assert.deepEqual(secretRecord.fields, [{ label: 'Note', value: 'visible' }])
  })

  test('CSV export: follows the filters, Pakistan time, every column, recorded in the log', async () => {
    const before = app.savedFiles.length
    const r = ok(await app.call(OWNER, 'activity:exportCsv', { group: 'payments' }))
    assert.equal(r.saved, true)
    assert.equal(app.savedFiles.length, before + 1)
    const { content, defaultName } = app.savedFiles.at(-1)
    assert.match(defaultName, /^glamzone-activity-log-\d{4}-\d{2}-\d{2}\.csv$/)
    const lines = content.trim().split('\r\n')
    assert.equal(lines[0], 'Glamzone activity log')
    assert.match(lines[1], /Pakistan time/)
    assert.equal(lines[2], 'Filters: Category: Payments & discounts')
    assert.equal(lines[4], 'Record,Date,Time,User,Username,Category,Activity,Description,Item,Item type,Item ID,Details')
    const rows = lines.slice(5)
    const expected = app.db.prepare("SELECT id, created_at FROM audit_log WHERE substr(action, 1, instr(action, '.') - 1) IN ('payment', 'checkout', 'bill') ORDER BY id DESC").all()
    assert.equal(rows.length, expected.length)
    assert.equal(r.records, expected.length)
    // Times are Pakistan time (UTC+5), whatever the computer's time zone.
    const first = rows[0].split(',')
    const pk = new Date(Date.parse(expected[0].created_at) + 5 * 3600e3).toISOString()
    assert.equal(first[0], String(expected[0].id))
    assert.equal(first[1], pk.slice(0, 10))
    assert.equal(first[2], pk.slice(11, 19))
    assert.ok(rows.every((l) => l.includes('Payments & discounts')))
    const pay = rows.find((l) => l.includes('Collected payment'))
    assert.ok(pay.includes('Sana Front Desk') && pay.includes('frontdesk') && pay.includes(s.receiptNo) && pay.includes('Payment receipt'))

    const rec = app.db.prepare("SELECT user_id, details FROM audit_log WHERE action = 'activity.export' ORDER BY id DESC LIMIT 1").get()
    assert.equal(rec.user_id, OWNER)
    assert.deepEqual(JSON.parse(rec.details), { records: expected.length, file: defaultName, filters: { group: 'payments' } })
  })

  test('CSV cells cannot run as spreadsheet formulas', async () => {
    ok(await app.call(OWNER, 'customers:create', { fullName: '=HYPERLINK("x")' }))
    ok(await app.call(OWNER, 'activity:exportCsv', { search: 'HYPERLINK' }))
    const csv = app.savedFiles.at(-1).content
    assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), csv)
  })

  test('verification: an untouched log passes, and the check is recorded', async () => {
    const v = ok(await app.call(OWNER, 'activity:verify', {}))
    assert.equal(v.ok, true, JSON.stringify(v.issues))
    assert.equal(v.issueCount, 0)
    assert.equal(v.checkedRecords, app.db.prepare('SELECT COUNT(*) n FROM audit_log').get().n - 1) // the verify record is added after
    const rec = app.db.prepare("SELECT details FROM audit_log WHERE action = 'activity.verify' ORDER BY id DESC LIMIT 1").get()
    assert.deepEqual(JSON.parse(rec.details), { ok: true, checked: v.checkedRecords, issues: 0 })
    // Every record since the chain started carries fingerprints.
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM audit_log WHERE row_hash IS NULL OR prev_hash IS NULL').get().n, 0)
  })
})

describe('fingerprint chain detects tampering', () => {
  /** A salon with history, plus helpers that tamper like an outside tool would. */
  async function tamperable() {
    const { app } = await salon()
    const db = app.db
    const unlock = () => db.exec('DROP TRIGGER IF EXISTS trg_audit_log_no_update; DROP TRIGGER IF EXISTS trg_audit_log_no_delete; DROP TRIGGER IF EXISTS trg_audit_log_chained; DROP TRIGGER IF EXISTS trg_audit_log_advance')
    const ids = db.prepare('SELECT id FROM audit_log ORDER BY id').all().map((r) => r.id)
    assert.equal(verifyActivityLog(db).ok, true)
    return { app, db, unlock, ids }
  }
  const kinds = (v) => v.issues.map((i) => i.kind)

  test('a changed record is reported with its record number', async () => {
    const { app, db, unlock, ids } = await tamperable()
    const target = ids[5]
    unlock()
    db.prepare("UPDATE audit_log SET details = json_set(COALESCE(details, '{}'), '$.note', 'edited') WHERE id = ?").run(target)
    const v = verifyActivityLog(db)
    assert.equal(v.ok, false)
    assert.deepEqual(v.issues.map((i) => [i.kind, i.id]), [['modified', target]])
    assert.match(v.issues[0].message, new RegExp(`Record #${target} was changed`))
    app.cleanup()
  })

  test('a changed record whose fingerprint was also recomputed still breaks the next link', async () => {
    const { app, db, unlock, ids } = await tamperable()
    const { rowHash } = await import('../src/main/db/auditChain.js')
    const target = ids[4]
    unlock()
    db.prepare("UPDATE audit_log SET username = 'someone-else' WHERE id = ?").run(target)
    const r = db.prepare('SELECT * FROM audit_log WHERE id = ?').get(target)
    db.prepare('UPDATE audit_log SET row_hash = ? WHERE id = ?').run(rowHash(r, r.prev_hash), target)
    const v = verifyActivityLog(db)
    assert.deepEqual(v.issues.map((i) => [i.kind, i.id]), [['broken_link', ids[5]]])
    app.cleanup()
  })

  test('a removed record in the middle is reported as missing', async () => {
    const { app, db, unlock, ids } = await tamperable()
    unlock()
    db.prepare('DELETE FROM audit_log WHERE id IN (?, ?)').run(ids[6], ids[7])
    const v = verifyActivityLog(db)
    assert.deepEqual(kinds(v), ['missing'])
    assert.equal(v.issues[0].fromId, ids[6])
    assert.equal(v.issues[0].toId, ids[7])
    assert.match(v.issues[0].message, /2 removed/)
    app.cleanup()
  })

  test('removing the newest records is detected', async () => {
    const { app, db, unlock, ids } = await tamperable()
    unlock()
    db.prepare('DELETE FROM audit_log WHERE id >= ?').run(ids.at(-3))
    const v = verifyActivityLog(db)
    assert.deepEqual(kinds(v), ['truncated'])
    assert.match(v.issues[0].message, /newest 3 records are missing/)
    app.cleanup()
  })

  test('a record added outside Glamzone is detected', async () => {
    const { app, db, unlock } = await tamperable()
    unlock()
    db.prepare("INSERT INTO audit_log (action, username, created_at) VALUES ('payment.void', 'owner', '2026-01-01T00:00:00.000Z')").run()
    const v = verifyActivityLog(db)
    assert.deepEqual(kinds(v), ['unchained'])
    app.cleanup()
  })

  test('reordered records are detected at the exact positions', async () => {
    const { app, db, unlock, ids } = await tamperable()
    const [a, b] = [ids[8], ids[9]]
    const cols = 'user_id, username, action, entity_type, entity_id, details, created_at, prev_hash, row_hash'
    const ra = db.prepare(`SELECT ${cols} FROM audit_log WHERE id = ?`).get(a)
    const rb = db.prepare(`SELECT ${cols} FROM audit_log WHERE id = ?`).get(b)
    unlock()
    const set = db.prepare(`UPDATE audit_log SET ${cols.split(', ').map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`)
    set.run({ ...rb, id: a })
    set.run({ ...ra, id: b })
    const v = verifyActivityLog(db)
    assert.equal(v.ok, false)
    const positions = new Set(v.issues.map((i) => i.id))
    assert.ok(positions.has(a) && positions.has(b), JSON.stringify(v.issues))
    app.cleanup()
  })

  test('removing the chain start is reported', async () => {
    const { app, db, unlock } = await tamperable()
    unlock()
    db.prepare("DELETE FROM audit_log WHERE action = 'audit.chain_started'").run()
    const v = verifyActivityLog(db)
    assert.deepEqual(kinds(v), ['chain_start_missing'])
    app.cleanup()
  })

  test('new records keep the gap visible instead of hiding a removal', async () => {
    const { app, db, unlock, ids } = await tamperable()
    unlock()
    db.prepare('DELETE FROM audit_log WHERE id = ?').run(ids.at(-1))
    // Glamzone keeps running and writes a new record: it links to the recorded latest record.
    db.exec(`CREATE TRIGGER trg_audit_log_advance AFTER INSERT ON audit_log BEGIN
      UPDATE audit_chain SET head_id = NEW.id, head_hash = NEW.row_hash WHERE id = 1; END;`)
    audit(db, null, 'app.start', { details: { version: 'x' } })
    const v = verifyActivityLog(db)
    assert.deepEqual(kinds(v), ['missing'])
    assert.equal(v.issues[0].fromId, ids.at(-1))
    app.cleanup()
  })
})

describe('upgrading a database that already has activity history', () => {
  function oldDatabase() {
    const dir = mkdtempSync(join(tmpdir(), 'glamzone-m9-'))
    const db = new Database(join(dir, 'x.db'))
    db.pragma('foreign_keys = ON')
    runMigrations(db, MIGRATIONS.slice(0, 8))
    const uid = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', 'x', 'super_admin')").run().lastInsertRowid
    const ins = db.prepare("INSERT INTO audit_log (user_id, username, action, entity_type, entity_id, details) VALUES (?, 'owner', ?, 'customer', ?, ?)")
    for (let i = 1; i <= 250; i++) ins.run(uid, i % 2 ? 'customer.create' : 'customer.update', String(i), JSON.stringify({ fullName: `Customer ${i}` }))
    const before = db.prepare('SELECT id, user_id, username, action, entity_type, entity_id, details, created_at FROM audit_log ORDER BY id').all()
    return { dir, db, before, cleanup: () => (db.close(), rmSync(dir, { recursive: true, force: true })) }
  }

  test('existing records are kept exactly as they were and covered by the chain start', () => {
    const t = oldDatabase()
    runMigrations(t.db, MIGRATIONS)
    const after = t.db.prepare('SELECT id, user_id, username, action, entity_type, entity_id, details, created_at FROM audit_log WHERE id <= 250 ORDER BY id').all()
    assert.deepEqual(after, t.before, 'historical content unchanged')
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM audit_log WHERE id <= 250 AND row_hash IS NULL').get().n, 250, 'old records were not rewritten')
    const start = t.db.prepare("SELECT * FROM audit_log WHERE action = 'audit.chain_started'").get()
    assert.equal(start.id, 251)
    const info = JSON.parse(start.details)
    assert.equal(info.coveredCount, 250)
    assert.deepEqual(info.blocks.map((b) => [b.firstId, b.lastId, b.count]), [[1, 100, 100], [101, 200, 100], [201, 250, 50]])
    const v = verifyActivityLog(t.db)
    assert.equal(v.ok, true, JSON.stringify(v.issues))
    assert.equal(v.earlierRecords, 250)
    t.cleanup()
  })

  test('changes to records from before the chain are located to their block', () => {
    const t = oldDatabase()
    runMigrations(t.db, MIGRATIONS)
    t.db.exec('DROP TRIGGER trg_audit_log_no_update; DROP TRIGGER trg_audit_log_no_delete')
    t.db.prepare("UPDATE audit_log SET details = '{\"fullName\":\"Changed\"}' WHERE id = 150").run()
    t.db.prepare('DELETE FROM audit_log WHERE id = 220').run()
    const v = verifyActivityLog(t.db)
    assert.deepEqual(v.issues.map((i) => [i.kind, i.fromId, i.toId]), [['legacy_modified', 101, 200], ['legacy_missing', 201, 250]])
    assert.match(v.issues[0].message, /between #101 and #200/)
    t.cleanup()
  })
})

describe('application start and updates', () => {
  test('start-ups and version changes are recorded, and stay chained', async () => {
    const app = await createTestApp()
    const actions = () => app.db.prepare("SELECT action, details FROM audit_log WHERE action LIKE 'app.%' ORDER BY id").all().map((r) => `${r.action} ${r.details}`)
    recordAppStart(app.db, '1.0.0')
    recordAppStart(app.db, '1.0.0')
    recordAppStart(app.db, '1.1.0')
    assert.deepEqual(actions(), [
      'app.start {"version":"1.0.0"}',
      'app.start {"version":"1.0.0"}',
      'app.start {"version":"1.1.0"}',
      'app.update_detected {"from":"1.0.0","to":"1.1.0"}'
    ])
    const rows = listActivity(app.db, { group: 'app' }).rows
    assert.equal(rows[0].title, 'Glamzone was updated')
    assert.equal(rows[0].summary, 'From version 1.0.0 to 1.1.0')
    assert.equal(verifyActivityLog(app.db).ok, true)
    app.cleanup()
  })
})
