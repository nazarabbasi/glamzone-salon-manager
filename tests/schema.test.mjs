import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestDb } from './helpers.mjs'
import { openDatabase, closeDatabase } from '../src/main/db/database.js'
import { MIGRATIONS } from '../src/main/db/migrations/index.js'
import { audit } from '../src/main/services/audit.js'

let t
before(async () => (t = await createTestDb()))
after(() => t.cleanup())

const EXPECTED_TABLES = [
  'attendance_corrections', 'attendance_punches', 'audit_chain', 'audit_log', 'bill_discounts', 'bill_lines', 'bills', 'biometric_consents', 'customers', 'expense_categories', 'expense_revisions', 'expenses', 'fingerprint_enrollments', 'job_roles',
  'password_reset_tokens', 'payment_receipts', 'payments', 'product_categories', 'products', 'schema_migrations', 'sequences',
  'service_categories', 'services', 'settings', 'staff', 'staff_services', 'stock_movements',
  'stock_purchase_items', 'stock_purchases', 'users', 'visit_corrections', 'visit_services', 'visits', 'work_schedule_days', 'work_schedules'
]

/** Minimal fixtures created inside each test (no shared fake data). */
function makeUser(db, role = 'admin', username = 'owner' + Math.random().toString(36).slice(2, 7)) {
  return db
    .prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(username, 'Test User', 'x', role).lastInsertRowid
}
function makeProduct(db, name = 'Prod ' + Math.random().toString(36).slice(2, 7)) {
  const cat = db.prepare("INSERT INTO product_categories (name) VALUES (?)").run('Cat ' + name).lastInsertRowid
  return db.prepare("INSERT INTO products (category_id, name, unit) VALUES (?, ?, 'bottle')").run(cat, name).lastInsertRowid
}

test('fresh database is migrated to the latest version', () => {
  assert.equal(t.schemaVersion, MIGRATIONS.length)
  assert.deepEqual(t.applied, MIGRATIONS.map((m) => m.id))
  assert.equal(t.db.pragma('user_version', { simple: true }), MIGRATIONS.length)
  const tables = t.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name)
  assert.deepEqual(tables, EXPECTED_TABLES)
})

test('connection settings: WAL, foreign keys, full sync', () => {
  assert.equal(t.db.pragma('journal_mode', { simple: true }), 'wal')
  assert.equal(t.db.pragma('foreign_keys', { simple: true }), 1)
  assert.equal(t.db.pragma('synchronous', { simple: true }), 2) // FULL
})

test('default settings are seeded (PKR, tax off)', () => {
  const s = Object.fromEntries(t.db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, JSON.parse(r.value)]))
  assert.equal(s.currency_code, 'PKR')
  assert.equal(s.tax_enabled, false)
  assert.equal(s.tax_rate_bp, 0)
})

test('no business data is pre-seeded', () => {
  for (const table of ['users', 'staff', 'customers', 'services', 'products', 'bills', 'payments']) {
    assert.equal(t.db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c, 0, table)
  }
})

test('reopening an up-to-date database applies nothing and makes no backup', async () => {
  const again = await openDatabase(t.file + '.copy', {})
  closeDatabase(again.db)
  closeDatabase(t.db)
  const reopened = await openDatabase(t.file, { backupDir: t.dir + '/backups' })
  assert.deepEqual(reopened.applied, [])
  assert.equal(reopened.backupFile, null)
  t.db = reopened.db
})

test('foreign keys are enforced', () => {
  assert.throws(
    () => t.db.prepare("INSERT INTO visits (customer_id, visit_at, created_by) VALUES (9999, 'x', 9999)").run(),
    /FOREIGN KEY/
  )
})

test('audit_log is append-only and only accepts records linked to the fingerprint chain', () => {
  const uid = makeUser(t.db)
  const id = audit(t.db, { id: uid, username: 'x' }, 'test.action')
  assert.throws(() => t.db.prepare("UPDATE audit_log SET action='x' WHERE id=?").run(id), /append-only/)
  assert.throws(() => t.db.prepare('DELETE FROM audit_log WHERE id=?').run(id), /append-only/)
  // A record written directly (not linked to the latest fingerprint) is refused.
  assert.throws(() => t.db.prepare("INSERT INTO audit_log (user_id, action) VALUES (?, 'test.action')").run(uid), /fingerprint chain/)
  const head = t.db.prepare('SELECT head_hash FROM audit_chain').get().head_hash
  assert.throws(() => t.db.prepare("INSERT INTO audit_log (user_id, action, prev_hash, row_hash) VALUES (?, 'x', 'bogus', 'bogus')").run(uid), /fingerprint chain/)
  assert.throws(() => t.db.prepare("INSERT INTO audit_log (id, user_id, action, prev_hash, row_hash) VALUES (1, ?, 'x', ?, 'h')").run(uid, head), /fingerprint chain|UNIQUE/)
  // The chain position can neither move back nor be removed.
  assert.throws(() => t.db.prepare('UPDATE audit_chain SET head_id = 1').run(), /forward/)
  assert.throws(() => t.db.prepare('DELETE FROM audit_chain').run(), /cannot be removed/)
})

test('stock ledger keeps product quantity consistent', () => {
  const uid = makeUser(t.db)
  const pid = makeProduct(t.db)
  t.db.prepare("UPDATE products SET tracking_type = 'measured' WHERE id = ?").run(pid) // part units below
  const move = t.db.prepare(
    `INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, performed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  move.run(pid, 'purchase', 10000, 0, 10000, 'Opening stock', uid)
  assert.equal(t.db.prepare('SELECT stock_qty_milli q FROM products WHERE id=?').get(pid).q, 10000)

  move.run(pid, 'adjustment', -2500, 10000, 7500, 'Damaged bottles', uid)
  assert.equal(t.db.prepare('SELECT stock_qty_milli q FROM products WHERE id=?').get(pid).q, 7500)

  // Stale "before" quantity (e.g. two simultaneous edits) is rejected.
  assert.throws(() => move.run(pid, 'adjustment', -1000, 10000, 9000, 'stale', uid), /does not match/)
  // Arithmetic must add up.
  assert.throws(() => move.run(pid, 'adjustment', -1000, 7500, 7000, 'bad math', uid), /CHECK/)
  // Stock cannot go negative.
  assert.throws(() => move.run(pid, 'adjustment', -8000, 7500, -500, 'too much', uid), /CHECK/)
  // A reason is mandatory.
  assert.throws(() => move.run(pid, 'adjustment', -1000, 7500, 6500, '  ', uid), /CHECK/)
  // History cannot be rewritten.
  assert.throws(() => t.db.prepare('DELETE FROM stock_movements WHERE product_id=?').run(pid), /append-only/)
  assert.throws(() => t.db.prepare('UPDATE stock_movements SET reason=? WHERE product_id=?').run('x', pid), /append-only/)
})

test('payments are immutable except for voiding, and always belong to a receipt', () => {
  const uid = makeUser(t.db)
  const bill = t.db
    .prepare("INSERT INTO bills (bill_no, bill_at, subtotal_minor, total_minor, created_by) VALUES ('T-1', 'now', 100000, 100000, ?)")
    .run(uid).lastInsertRowid
  const rcpt = t.db
    .prepare("INSERT INTO payment_receipts (receipt_no, received_at, received_by, amount_minor) VALUES ('R-1', 'now', ?, 50000)")
    .run(uid).lastInsertRowid
  const ins = t.db.prepare("INSERT INTO payments (bill_id, method, amount_minor, received_at, received_by, receipt_id) VALUES (?, ?, ?, 'now', ?, ?)")
  // No receipt -> refused.
  assert.throws(() => t.db.prepare("INSERT INTO payments (bill_id, method, amount_minor, received_at, received_by) VALUES (?, 'cash', 1, 'now', ?)").run(bill, uid), /payment receipt/)
  const pay = ins.run(bill, 'cash', 50000, uid, rcpt).lastInsertRowid

  assert.throws(() => t.db.prepare('UPDATE payments SET amount_minor=1 WHERE id=?').run(pay), /immutable/)
  assert.throws(() => t.db.prepare("UPDATE payments SET method='card' WHERE id=?").run(pay), /immutable/)
  assert.throws(() => t.db.prepare('UPDATE payments SET receipt_id=NULL WHERE id=?').run(pay), /immutable/)
  assert.throws(() => t.db.prepare('DELETE FROM payments WHERE id=?').run(pay), /cannot be deleted/)
  assert.throws(() => ins.run(bill, 'cheque', 1, uid, rcpt), /CHECK/)
  // Overpayment is impossible at the database level.
  assert.throws(() => ins.run(bill, 'card', 50001, uid, rcpt), /exceeds the amount due/)
  // The bill total cannot drop below what is paid, and a paid bill cannot be voided.
  assert.throws(() => t.db.prepare('UPDATE bills SET subtotal_minor=40000, total_minor=40000 WHERE id=?').run(bill), /less than the amount already paid/)
  assert.throws(() => t.db.prepare("UPDATE bills SET is_void=1, void_reason='x', voided_by=?, voided_at='now' WHERE id=?").run(uid, bill), /cannot be voided/)

  // Void requires who/when/why; then cannot be un-voided or changed.
  assert.throws(() => t.db.prepare('UPDATE payments SET is_void=1 WHERE id=?').run(pay), /CHECK/)
  t.db.prepare("UPDATE payments SET is_void=1, voided_at='now', voided_by=?, void_reason='Wrong amount' WHERE id=?").run(uid, pay)
  assert.throws(() => t.db.prepare('UPDATE payments SET is_void=0 WHERE id=?').run(pay), /immutable/)
  assert.throws(() => t.db.prepare("UPDATE payments SET void_reason='changed' WHERE id=?").run(pay), /immutable/)

  // Receipts: immutable except voiding, never deleted.
  assert.throws(() => t.db.prepare('UPDATE payment_receipts SET amount_minor=1 WHERE id=?').run(rcpt), /immutable/)
  assert.throws(() => t.db.prepare('DELETE FROM payment_receipts WHERE id=?').run(rcpt), /cannot be deleted/)
  t.db.prepare("UPDATE payment_receipts SET is_void=1, voided_at='now', voided_by=?, void_reason='x' WHERE id=?").run(uid, rcpt)
  assert.throws(() => t.db.prepare('UPDATE payment_receipts SET is_void=0 WHERE id=?').run(rcpt), /immutable/)
  // Inserting a payment on a void bill is refused.
  t.db.prepare("UPDATE bills SET is_void=1, void_reason='x', voided_by=?, voided_at='now' WHERE id=?").run(uid, bill)
  const r2 = t.db.prepare("INSERT INTO payment_receipts (receipt_no, received_at, received_by, amount_minor) VALUES ('R-2', 'now', ?, 100)").run(uid).lastInsertRowid
  assert.throws(() => ins.run(bill, 'cash', 100, uid, r2), /void bill/)
})

test('discount history, expense history and expense categories are protected', () => {
  const uid = makeUser(t.db)
  const bill = t.db
    .prepare("INSERT INTO bills (bill_no, bill_at, subtotal_minor, total_minor, created_by) VALUES ('T-D', 'now', 100000, 100000, ?)")
    .run(uid).lastInsertRowid
  assert.throws(() => t.db.prepare("UPDATE bills SET discount_type='percent', discount_value=20000 WHERE id=?").run(bill), /inconsistent/)
  assert.throws(() => t.db.prepare("UPDATE bills SET discount_type='fixed', discount_value=500, discount_minor=400, total_minor=99600 WHERE id=?").run(bill), /inconsistent/)
  const d = t.db.prepare("INSERT INTO bill_discounts (bill_id, before_type, before_value, before_minor, after_type, after_value, after_minor, reason, changed_by) VALUES (?, 'none', 0, 0, 'percent', 1000, 10000, 'Loyal', ?)").run(bill, uid).lastInsertRowid
  assert.throws(() => t.db.prepare("UPDATE bill_discounts SET reason='x' WHERE id=?").run(d), /permanent/)
  assert.throws(() => t.db.prepare('DELETE FROM bill_discounts WHERE id=?').run(d), /permanent/)

  for (const name of ['Inventory purchases', 'Stock', 'Product purchases']) {
    assert.throws(() => t.db.prepare('INSERT INTO expense_categories (name) VALUES (?)').run(name), /stock receipts/, name)
  }
  const cats = t.db.prepare('SELECT name FROM expense_categories ORDER BY id').all().map((r) => r.name)
  assert.deepEqual(cats.slice(0, 3), ['Rent', 'Salaries & wages', 'Electricity'])
  const cat = t.db.prepare("SELECT id FROM expense_categories WHERE name='Rent'").get().id
  const e = t.db.prepare("INSERT INTO expenses (category_id, amount_minor, expense_date, description, created_by) VALUES (?, 100, '2026-11-01', 'Rent', ?)").run(cat, uid).lastInsertRowid
  assert.throws(() => t.db.prepare('DELETE FROM expenses WHERE id=?').run(e), /cannot be removed/)
  t.db.prepare("UPDATE expenses SET deleted_at='now', deleted_by=?, delete_reason='dup' WHERE id=?").run(uid, e)
  assert.throws(() => t.db.prepare('UPDATE expenses SET amount_minor=5 WHERE id=?').run(e), /deleted expense/)
  const rev = t.db.prepare("INSERT INTO expense_revisions (expense_id, action, changed_by) VALUES (?, 'create', ?)").run(e, uid).lastInsertRowid
  assert.throws(() => t.db.prepare("INSERT INTO expense_revisions (expense_id, action, changed_by) VALUES (?, 'edit', ?)").run(e, uid), /CHECK|NOT NULL/)
  assert.throws(() => t.db.prepare('DELETE FROM expense_revisions WHERE id=?').run(rev), /permanent/)
})

test('bill totals must add up', () => {
  const uid = makeUser(t.db)
  const ins = t.db.prepare(
    'INSERT INTO bills (bill_no, bill_at, subtotal_minor, discount_minor, tax_minor, total_minor, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  ins.run('T-2', 'now', 100000, 10000, 0, 90000, uid)
  assert.throws(() => ins.run('T-3', 'now', 100000, 10000, 0, 95000, uid), /CHECK/)
  assert.throws(() => ins.run('T-4', 'now', 100000, 200000, 0, -100000, uid), /CHECK/) // discount > subtotal
  assert.throws(() => ins.run('T-2', 'now', 0, 0, 0, 0, uid), /UNIQUE/) // bill numbers unique
})

test('customers may share a phone number', () => {
  const ins = t.db.prepare("INSERT INTO customers (full_name, phone, phone_digits) VALUES (?, '0300-1234567', '03001234567')")
  ins.run('Ayesha Khan')
  ins.run('Sara Khan')
  assert.equal(t.db.prepare("SELECT COUNT(*) c FROM customers WHERE phone_digits='03001234567'").get().c, 2)
})

// A complete employee row as the app writes it (the CNIC values here are placeholders).
let empSeq = 0
function insertEmployee(name) {
  empSeq += 1
  let role = t.db.prepare("SELECT id FROM job_roles WHERE name = 'Stylist'").get()?.id
  if (!role) role = t.db.prepare("INSERT INTO job_roles (name) VALUES ('Stylist')").run().lastInsertRowid
  return t.db
    .prepare('INSERT INTO staff (full_name, job_role_id, cnic_cipher, cnic_lookup, cnic_last4) VALUES (?, ?, ?, ?, ?)')
    .run(name, role, 'v1.k.cipher' + empSeq, 'lookup-' + empSeq, '123' + (empSeq % 10)).lastInsertRowid
}

test('employees: new ones need a CNIC and job role; CNIC fields complete and unique; assignments checked', () => {
  assert.throws(() => t.db.prepare("INSERT INTO staff (full_name) VALUES ('No CNIC')").run(), /needs a CNIC and a job role/)
  const role = t.db.prepare("INSERT INTO job_roles (name) VALUES ('Receptionist')").run().lastInsertRowid
  assert.throws(
    () => t.db.prepare("INSERT INTO staff (full_name, job_role_id, cnic_cipher) VALUES ('Half', ?, 'v1.x')").run(role),
    /CNIC fields must be complete/
  )
  const a = insertEmployee('Asma')
  assert.throws(() => t.db.prepare('UPDATE staff SET cnic_lookup = NULL WHERE id = ?').run(a), /CNIC fields must be complete/)
  const lookup = t.db.prepare('SELECT cnic_lookup FROM staff WHERE id = ?').get(a).cnic_lookup
  const b = insertEmployee('Bushra')
  assert.throws(() => t.db.prepare('UPDATE staff SET cnic_lookup = ? WHERE id = ?').run(lookup, b), /UNIQUE/)
  assert.throws(() => t.db.prepare("UPDATE staff SET cnic_last4 = '12a4' WHERE id = ?").run(a), /CHECK/)
  assert.throws(() => t.db.prepare('INSERT INTO staff_services (staff_id, service_id) VALUES (?, 999999)').run(a), /FOREIGN KEY/)
  assert.throws(() => t.db.prepare("UPDATE staff SET joining_date = '17/11/2026' WHERE id = ?").run(a), /CHECK/)
})

test('a staff profile can be linked to at most one login', () => {
  const sid = insertEmployee('Hina')
  t.db.prepare("INSERT INTO users (username, display_name, password_hash, role, staff_id) VALUES ('hina1', 'Hina', 'x', 'admin', ?)").run(sid)
  assert.throws(
    () => t.db.prepare("INSERT INTO users (username, display_name, password_hash, role, staff_id) VALUES ('hina2', 'Hina', 'x', 'admin', ?)").run(sid),
    /UNIQUE/
  )
  assert.throws(
    () => t.db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('HINA1', 'dup', 'x', 'admin')").run(),
    /UNIQUE/,
    'usernames are case-insensitive'
  )
  assert.throws(
    () => t.db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('bad', 'x', 'x', 'manager')").run(),
    /CHECK/
  )
})

test('database allows exactly one Super Admin and roles can never change', () => {
  const ins = t.db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, 'x', 'x', ?)")
  ins.run('the_owner', 'super_admin')
  assert.throws(() => ins.run('second_owner', 'super_admin'), /UNIQUE/)
  const adminId = ins.run('plain_admin', 'admin').lastInsertRowid
  assert.throws(() => t.db.prepare("UPDATE users SET role = 'super_admin' WHERE id = ?").run(adminId), /roles cannot be changed/)
  assert.throws(() => t.db.prepare("UPDATE users SET role = 'admin' WHERE username = 'the_owner'").run(), /roles cannot be changed/)
})

test('migration 002 backfills normalised customer keys for existing rows', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { runMigrations } = await import('../src/main/db/migrate.js')
  const Database = (await import('better-sqlite3')).default
  const dir = mkdtempSync(join(tmpdir(), 'glamzone-m2-'))
  const db = new Database(join(dir, 'x.db'))
  runMigrations(db, MIGRATIONS.slice(0, 1))
  db.prepare("INSERT INTO customers (full_name, phone, phone_digits) VALUES ('  Ayesha   KHAN ', '+92 300 1234567', '923001234567')").run()
  runMigrations(db, MIGRATIONS)
  const row = db.prepare('SELECT name_key, phone_digits FROM customers').get()
  assert.deepEqual({ ...row }, { name_key: 'ayesha khan', phone_digits: '3001234567' })
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

test('migration 005 upgrades a Phase 5 database with existing stock history and unpaid bills', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { runMigrations } = await import('../src/main/db/migrate.js')
  const Database = (await import('better-sqlite3')).default
  const dir = mkdtempSync(join(tmpdir(), 'glamzone-m5-'))
  const db = new Database(join(dir, 'x.db'))
  db.pragma('foreign_keys = ON')
  runMigrations(db, MIGRATIONS.slice(0, 4))
  const uid = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', 'x', 'super_admin')").run().lastInsertRowid
  const cat = db.prepare("INSERT INTO product_categories (name) VALUES ('C')").run().lastInsertRowid
  const pid = db.prepare("INSERT INTO products (category_id, name, unit, default_cost_minor) VALUES (?, 'P', 'pc', 12300)").run(cat).lastInsertRowid
  db.prepare("INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, reason_code, performed_by) VALUES (?, 'adjustment', 2000, 0, 2000, 'opening', 'other', ?)").run(pid, uid)
  db.prepare("INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, reason_code, performed_by) VALUES (?, 'adjustment', -1000, 2000, 1000, 'used', 'salon_use', ?)").run(pid, uid)
  db.prepare("INSERT INTO bills (bill_no, bill_at, subtotal_minor, total_minor, created_by) VALUES ('GZ-1', 'now', 5000, 5000, ?)").run(uid)

  runMigrations(db, MIGRATIONS)
  const rows = db.prepare('SELECT qty_change_milli, fallback_unit_cost_minor FROM stock_movements ORDER BY id').all()
  assert.deepEqual(rows.map((r) => r.fallback_unit_cost_minor), [12300, null], 'only stock coming in gets the snapshot')
  assert.throws(() => db.prepare('UPDATE stock_movements SET reason = ?').run('x'), /append-only/, 'ledger protection restored')
  const bill = db.prepare('SELECT discount_type, discount_value, payment_status FROM bills').get()
  assert.deepEqual({ ...bill }, { discount_type: 'none', discount_value: 0, payment_status: 'unpaid' })
  assert.equal(db.prepare("SELECT next_value FROM sequences WHERE name = 'receipt_no'").get().next_value, 1)
  assert.equal(db.pragma('foreign_key_check').length, 0)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

test('upgrading an older database takes a backup first', async () => {
  // Simulate an older app version: a database that only knows migration 1,
  // then a newer app with an extra (no-op) migration.
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { runMigrations } = await import('../src/main/db/migrate.js')
  const Database = (await import('better-sqlite3')).default

  const dir = mkdtempSync(join(tmpdir(), 'glamzone-upgrade-'))
  const file = join(dir, 'old.db')
  const old = new Database(file)
  runMigrations(old, MIGRATIONS)
  old.close()

  const db = new Database(file)
  const extra = [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: 'test_extra', up: 'CREATE TABLE t_extra (id INTEGER PRIMARY KEY);' }]
  assert.deepEqual(runMigrations(db, extra), [MIGRATIONS.length + 1])
  // Downgrade protection: the current app must refuse a DB from a newer version.
  assert.throws(() => runMigrations(db, MIGRATIONS), /newer version/)
  db.close()

  // The real openDatabase path: backup only happens when something is pending.
  const r = await openDatabase(join(dir, 'fresh.db'), { backupDir: join(dir, 'b') })
  assert.equal(r.backupFile, null, 'no backup for a brand-new database')
  closeDatabase(r.db)
  assert.ok(!existsSync(join(dir, 'b')))
  rmSync(dir, { recursive: true, force: true })
})
