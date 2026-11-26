/**
 * Final modifications (owner decisions 2026-11-26):
 *   Task 1 — Dashboard "My day": the signed-in employee's OWN collections today (cash / card / online,
 *            split payments allocated per method, voids excluded, corrections stay with the collector)
 *            and the visits they recorded today.
 *   Task 2 — Configurable employee discount limit: default 15%, Super Admin only, enforced by the backend,
 *            lower per-account limits and "No discounts" preserved, old 10% values do not hold anyone back.
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createTestApp, createTestDb, ok, createAdminAccount, addEmployee, setupOwnerCall } from './helpers.mjs'
import { changedDomains } from '../src/main/ipc/dataEvents.js'
import { localDate, localDayStartIso } from '../src/main/lib/localTime.js'
import { openDatabase, closeDatabase } from '../src/main/db/database.js'
import { employeeMaxDiscountBp } from '../src/main/services/discounts.js'

const OWNER = 1
const ADMIN_A = 2
const ADMIN_B = 3
const err = (res) => {
  assert.equal(res.ok, false, `expected an error, got ${JSON.stringify(res).slice(0, 200)}`)
  return res.error
}

async function salon() {
  const app = await createTestApp()
  const ids = {}
  ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
  for (const [sender, username, displayName] of [[ADMIN_A, 'rabia', 'Rabia'], [ADMIN_B, 'sana', 'Sana']]) {
    ids[username] = (await createAdminAccount(app, OWNER, { username, displayName, password: 'Temp2026pass' })).id
    ok(await app.call(sender, 'auth:login', { username, password: 'Temp2026pass' }))
    ok(await app.call(sender, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
  }
  const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
  ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' })).id
  ids.colour = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Coloring', categoryId: hair, price: '6000' })).id
  ids.facial = ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: hair, price: '20000' })).id
  ids.hira = (await addEmployee(app, OWNER, { fullName: 'Hira' })).id
  ids.ayesha = ok(await app.call(ADMIN_A, 'customers:create', { fullName: 'Ayesha Khan' })).id
  ids.maria = ok(await app.call(ADMIN_A, 'customers:create', { fullName: 'Maria Iqbal' })).id
  ids.zara = ok(await app.call(ADMIN_B, 'customers:create', { fullName: 'Zara Ali' })).id
  const visit = async (sender, customerId, services) => {
    const v = ok(await app.call(sender, 'visits:create', { customerId, services: services.map((serviceId) => ({ serviceId, staffId: ids.hira })) }))
    return { visitId: v.id, billId: app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(v.id).id }
  }
  return { app, ids, visit }
}

// ====================================================================== Task 1
describe('Task 1 — Dashboard "My day": own collections and visits', () => {
  let app, ids, visit
  const bills = {}
  before(async () => {
    ;({ app, ids, visit } = await salon())
    // Rabia records two visits and one that is later cancelled; Sana records one.
    bills.a1 = await visit(ADMIN_A, ids.ayesha, [ids.cut, ids.facial]) // 21,500
    bills.a2 = await visit(ADMIN_A, ids.maria, [ids.colour]) // 6,000
    bills.a3 = await visit(ADMIN_A, ids.maria, [ids.cut]) // 1,500 — cancelled below
    bills.b1 = await visit(ADMIN_B, ids.zara, [ids.facial]) // 20,000
    ok(await app.call(OWNER, 'visits:cancel', { id: bills.a3.visitId, reason: 'Customer left' })) // cancelling is owner-only
  })
  after(() => app.cleanup())

  test('Rabia collects with a split payment: each portion is credited to its own method (Rs 25,000 = 10,000 + 8,000 + 7,000)', async () => {
    ok(await app.call(ADMIN_A, 'checkout:collect', {
      billIds: [bills.a1.billId],
      tenders: [{ method: 'cash', amount: '10000' }, { method: 'card', amount: '8000', reference: '4242' }, { method: 'online', amount: '3500' }]
    }))
    // One receipt paying two bills of different customers is not possible, so a second collection: online 3,500 on Maria's bill.
    ok(await app.call(ADMIN_A, 'checkout:collect', { billIds: [bills.a2.billId], tenders: [{ method: 'online', amount: '3500' }] }))
    const mine = ok(await app.call(ADMIN_A, 'dashboard:myDay', {}))
    assert.deepEqual(mine.collections, { totalMinor: 2500000, cashMinor: 1000000, cardMinor: 800000, onlineMinor: 700000, receiptCount: 2 })
    assert.equal(mine.date, localDate())
  })

  test('collections come from payment transactions, not bill totals: a part-paid bill counts only what was paid', async () => {
    // Maria's bill is 6,000 but only 3,500 has been paid; the bill total is never added.
    const mine = ok(await app.call(ADMIN_A, 'dashboard:myDay', {}))
    assert.equal(mine.collections.totalMinor, 2500000)
    assert.equal(app.db.prepare('SELECT total_minor FROM bills WHERE id = ?').get(bills.a2.billId).total_minor, 600000)
  })

  test('each employee sees only their own collections — never a colleague’s', async () => {
    ok(await app.call(ADMIN_B, 'checkout:collect', { billIds: [bills.b1.billId], tenders: [{ method: 'cash', amount: '5000' }] }))
    const sana = ok(await app.call(ADMIN_B, 'dashboard:myDay', {}))
    assert.deepEqual(sana.collections, { totalMinor: 500000, cashMinor: 500000, cardMinor: 0, onlineMinor: 0, receiptCount: 1 })
    const rabia = ok(await app.call(ADMIN_A, 'dashboard:myDay', {}))
    assert.equal(rabia.collections.totalMinor, 2500000, 'Sana’s collection is not added to Rabia’s')
    // The owner's own "My day" holds only what the owner collected (nothing yet); the full figures stay in the reports.
    assert.equal(ok(await app.call(OWNER, 'dashboard:myDay', {})).collections.totalMinor, 0)
    const report = ok(await app.call(OWNER, 'reports:financial', { from: localDate(), to: localDate() }))
    assert.equal(report.summary.collectedMinor, 3000000, 'the owner’s report still shows every collection')
  })

  test('nobody can ask for another person’s figures: the route takes no parameters', async () => {
    assert.equal(err(await app.call(ADMIN_A, 'dashboard:myDay', { userId: ids.sana })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN_A, 'dashboard:myDay', { receivedBy: ids.sana })).code, 'VALIDATION')
    assert.equal(err(await app.call(99, 'dashboard:myDay', {})).code, 'UNAUTHENTICATED')
  })

  test('voided collections drop out; an owner correction stays credited to the employee who took the money', async () => {
    const receipts = app.db.prepare('SELECT id, amount_minor FROM payment_receipts WHERE received_by = ? ORDER BY id').all(ids.rabia)
    // Owner corrects Rabia's second collection: it was card, not online (void + re-enter by the owner).
    ok(await app.call(OWNER, 'payments:correct', { id: receipts[1].id, reason: 'Wrong method', billIds: [bills.a2.billId], tenders: [{ method: 'card', amount: '3500', reference: '1111' }] }))
    let mine = ok(await app.call(ADMIN_A, 'dashboard:myDay', {}))
    assert.deepEqual(mine.collections, { totalMinor: 2500000, cashMinor: 1000000, cardMinor: 1150000, onlineMinor: 350000, receiptCount: 2 })
    assert.equal(ok(await app.call(OWNER, 'dashboard:myDay', {})).collections.totalMinor, 0, 'the correction is not the owner’s collection')
    // Owner voids Rabia's first collection: it no longer counts anywhere.
    ok(await app.call(OWNER, 'payments:void', { id: receipts[0].id, reason: 'Entered twice' }))
    mine = ok(await app.call(ADMIN_A, 'dashboard:myDay', {}))
    assert.deepEqual(mine.collections, { totalMinor: 350000, cashMinor: 0, cardMinor: 350000, onlineMinor: 0, receiptCount: 1 })
    const report = ok(await app.call(OWNER, 'reports:financial', { from: localDate(), to: localDate() }))
    assert.equal(report.summary.collectedMinor, 850000, 'same basis as the owner’s "Money received": valid payments only')
  })

  test('only today counts: a collection from yesterday is not included', async () => {
    const yesterday = new Date(Date.parse(localDayStartIso(localDate())) - 3600_000).toISOString()
    const b = await visit(ADMIN_A, ids.ayesha, [ids.cut])
    const rid = app.db
      .prepare("INSERT INTO payment_receipts (receipt_no, customer_id, received_at, received_by, amount_minor) VALUES ('RC-OLD', ?, ?, ?, 150000)")
      .run(ids.ayesha, yesterday, ids.rabia).lastInsertRowid
    app.db.prepare("INSERT INTO payments (bill_id, method, amount_minor, received_at, received_by, receipt_id) VALUES (?, 'cash', 150000, ?, ?, ?)").run(b.billId, yesterday, ids.rabia, rid)
    assert.equal(ok(await app.call(ADMIN_A, 'dashboard:myDay', {})).collections.totalMinor, 350000)
  })

  test('visits recorded today by the signed-in employee: customer, time, services, status — no amounts', async () => {
    const mine = ok(await app.call(ADMIN_A, 'dashboard:myDay', {}))
    const names = mine.visits.map((v) => v.customerName)
    assert.ok(!names.includes('Zara Ali'), 'Sana’s visit is not in Rabia’s list')
    const ayesha = mine.visits.find((v) => v.id === bills.a1.visitId)
    assert.deepEqual(ayesha.services, ['Haircut', 'Facial'])
    assert.equal(ayesha.status, 'completed')
    assert.ok(['paid', 'partial', 'unpaid'].includes(ayesha.paymentStatus), 'a payment status word, never an amount')
    const cancelled = mine.visits.find((v) => v.id === bills.a3.visitId)
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.paymentStatus, null)
    assert.ok(mine.visits.every((v) => typeof v.visitAt === 'string'))
    assert.ok(!/Minor"/.test(JSON.stringify(mine.visits)), 'no money in the visit list')
    const sana = ok(await app.call(ADMIN_B, 'dashboard:myDay', {}))
    assert.deepEqual(sana.visits.map((v) => v.customerName), ['Zara Ali'])
  })

  test('live updates: payments, bills and visits signal a change, and the dashboard section listens for them', () => {
    assert.ok(changedDomains('checkout:collect').includes('payments'))
    assert.ok(changedDomains('payments:void').includes('payments'))
    assert.ok(changedDomains('visits:create').includes('visits'))
    const src = readFileSync(new URL('../src/renderer/src/pages/MyDay.jsx', import.meta.url), 'utf8')
    assert.match(src, /useDataChanged\(LIVE_DOMAINS, day\.reload\)/)
    assert.match(src, /LIVE_DOMAINS = \['payments', 'bills', 'visits'\]/)
    const hook = readFileSync(new URL('../src/renderer/src/lib/useDataChanged.js', import.meta.url), 'utf8')
    assert.match(hook, /onDataChanged/)
    const dash = readFileSync(new URL('../src/renderer/src/pages/Dashboard.jsx', import.meta.url), 'utf8')
    assert.match(dash, /<MyDay /)
  })
})

// ====================================================================== Task 2
describe('Task 2 — configurable employee discount limit', () => {
  let app, ids, visit
  before(async () => {
    ;({ app, ids, visit } = await salon())
  })
  after(() => app.cleanup())
  const apply = (sender, billId, value) => app.call(sender, 'discounts:apply', { billId, type: 'percent', value, reason: 'Test' })

  test('default is 15%, stored in the database: employees may give 15%, 15.01% is refused with a clear message', async () => {
    assert.equal(app.db.prepare("SELECT value FROM settings WHERE key = 'employee_discount_max_bp'").get().value, '1500')
    assert.equal(ok(await app.call(OWNER, 'settings:get')).employeeDiscountMaxBp, 1500)
    assert.deepEqual(ok(await app.call(ADMIN_A, 'discounts:allowance', {})), { maxPercent: 15, fixedAllowed: false, employeeMaxPercent: 15 })
    const a = await visit(ADMIN_A, ids.ayesha, [ids.colour]) // 6,000
    ok(await apply(ADMIN_A, a.billId, '15'))
    assert.equal(app.db.prepare('SELECT discount_minor FROM bills WHERE id = ?').get(a.billId).discount_minor, 90000)
    const b = await visit(ADMIN_A, ids.ayesha, [ids.colour])
    for (const v of ['15.01', '16', '50']) {
      const e = err(await apply(ADMIN_A, b.billId, v))
      assert.equal(e.code, 'FORBIDDEN')
      assert.match(e.message, /more than allowed\. Employees can give at most 15%/)
    }
  })

  test('only the Super Admin can read or change it — Admin is refused through the API too', async () => {
    assert.equal(err(await app.call(ADMIN_A, 'settings:update', { employeeDiscountMaxBp: 10000 })).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN_A, 'settings:get')).code, 'FORBIDDEN')
    assert.equal(ok(await app.call(OWNER, 'settings:get')).employeeDiscountMaxBp, 1500, 'unchanged')
  })

  test('validated 0–100%: out-of-range or malformed values are refused', async () => {
    for (const v of [-1, 10001, 15.5, '15', null, true]) {
      assert.equal(err(await app.call(OWNER, 'settings:update', { employeeDiscountMaxBp: v })).code, 'VALIDATION', String(v))
    }
  })

  test('the owner raises it to 20%: applies immediately on the backend; the change is audited', async () => {
    ok(await app.call(OWNER, 'settings:update', { employeeDiscountMaxBp: 2000 }))
    assert.equal(ok(await app.call(ADMIN_A, 'discounts:allowance', {})).maxPercent, 20)
    const b = await visit(ADMIN_A, ids.maria, [ids.colour])
    ok(await apply(ADMIN_A, b.billId, '20'))
    assert.match(err(await apply(ADMIN_A, (await visit(ADMIN_A, ids.maria, [ids.colour])).billId, '20.5')).message, /at most 20%/)
    const audit = app.db.prepare("SELECT details FROM audit_log WHERE action = 'settings.update' ORDER BY id DESC").get()
    assert.deepEqual(JSON.parse(audit.details).employeeDiscountMaxBp, { from: 1500, to: 2000 })
  })

  test('a lower per-account limit and "No discounts" are preserved whatever the employee limit', async () => {
    ok(await app.call(OWNER, 'users:update', { id: ids.rabia, displayName: 'Rabia', staffId: null, discountLimit: '5' }))
    ok(await app.call(OWNER, 'users:update', { id: ids.sana, displayName: 'Sana', staffId: null, discountLimit: 'none' }))
    assert.equal(ok(await app.call(ADMIN_A, 'discounts:allowance', {})).maxPercent, 5)
    const b = await visit(ADMIN_A, ids.maria, [ids.colour])
    assert.match(err(await apply(ADMIN_A, b.billId, '6')).message, /Your discount limit is 5%/)
    assert.equal(err(await apply(ADMIN_B, b.billId, '1')).code, 'FORBIDDEN')
    const list = ok(await app.call(OWNER, 'users:list'))
    assert.equal(list.find((u) => u.id === ids.rabia).effectiveDiscountPercent, 5)
    assert.equal(list.find((u) => u.id === ids.sana).discountsDisabled, true)
    // A per-account limit can never exceed the employee limit (20% now).
    assert.match(err(await app.call(OWNER, 'users:update', { id: ids.rabia, displayName: 'Rabia', staffId: null, discountLimit: '21' })).message, /at most 20%/)
    ok(await app.call(OWNER, 'users:update', { id: ids.rabia, displayName: 'Rabia', staffId: null, discountLimit: null }))
    assert.equal(ok(await app.call(OWNER, 'users:list')).find((u) => u.id === ids.rabia).effectiveDiscountPercent, 20)
  })

  test('at 0% employees cannot give any discount (button hidden, backend refuses); the owner is unaffected', async () => {
    ok(await app.call(OWNER, 'settings:update', { employeeDiscountMaxBp: 0 }))
    const b = await visit(ADMIN_A, ids.maria, [ids.colour])
    const e = err(await apply(ADMIN_A, b.billId, '1'))
    assert.equal(e.code, 'FORBIDDEN')
    assert.match(e.message, /employee discount limit to 0%/)
    assert.equal(ok(await app.call(ADMIN_A, 'discounts:allowance', {})).maxPercent, null)
    assert.equal(ok(await app.call(ADMIN_A, 'auth:me')).permissions.includes('discounts.apply'), false)
    // The owner's own discount rights never change.
    assert.deepEqual(ok(await app.call(OWNER, 'discounts:allowance', {})), { maxPercent: 100, fixedAllowed: true, employeeMaxPercent: 0 })
    ok(await apply(OWNER, b.billId, '50'))
    ok(await app.call(OWNER, 'settings:update', { employeeDiscountMaxBp: 1500 }))
    assert.equal(ok(await app.call(ADMIN_A, 'auth:me')).permissions.includes('discounts.apply'), true)
  })

  test('the setting survives a restart (it lives in the database)', async () => {
    ok(await app.call(OWNER, 'settings:update', { employeeDiscountMaxBp: 1200 }))
    closeDatabase(app.db)
    const reopened = await openDatabase(app.file)
    app.db = reopened.db // cleanup() closes this one
    assert.equal(employeeMaxDiscountBp(reopened.db), 1200)
    // A damaged stored value never disables the limit check: it falls back to the 15% default.
    reopened.db.prepare("UPDATE settings SET value = '\"lots\"' WHERE key = 'employee_discount_max_bp'").run()
    assert.equal(employeeMaxDiscountBp(reopened.db), 1500)
  })

  test('upgrade: an old 10% per-account value no longer holds an employee at 10%; genuinely lower limits are kept', async () => {
    const t = await createTestDb({
      legacy: {
        upTo: 14,
        seed: (db) => {
          const ins = db.prepare("INSERT INTO users (username, display_name, password_hash, role, discount_limit_bp, discounts_disabled) VALUES (?, ?, 'x', 'admin', ?, ?)")
          ins.run('ten', 'Old Ten', 1000, 0)
          ins.run('capped', 'Old Above', 1500, 0)
          ins.run('five', 'Old Five', 500, 0)
          ins.run('none', 'No Discounts', null, 1)
          ins.run('std', 'Standard', null, 0)
        }
      }
    })
    try {
      const rows = Object.fromEntries(t.db.prepare('SELECT username, discount_limit_bp, discounts_disabled FROM users').all().map((r) => [r.username, [r.discount_limit_bp, r.discounts_disabled]]))
      assert.deepEqual(rows, { ten: [null, 0], capped: [null, 0], five: [500, 0], none: [null, 1], std: [null, 0] })
      assert.equal(t.db.prepare("SELECT value FROM settings WHERE key = 'employee_discount_max_bp'").get().value, '1500')
    } finally {
      t.cleanup()
    }
  })
})
