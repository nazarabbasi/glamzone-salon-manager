/**
 * Development phase (Nov 2026): overtime after 21:15, explicit "No discounts" for an employee,
 * complete customer history (with Admin financial privacy), six-digit reset codes, receipt item prices.
 *
 * PREPARED FOR THE FINAL TESTING PHASE — written during development and not yet executed.
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee, setupOwnerCall, codeFromEmail, resetTokenFromEmail, TEST_OWNER_EMAIL } from './helpers.mjs'
import { overtimeMinutes } from '../src/main/services/attendance.js'

const OWNER = 1
const ADMIN = 2
const NOBODY = 9
const err = (res) => (assert.equal(res.ok, false, JSON.stringify(res)), res.error)
/** UTC instant of a Pakistan local date + time. */
const pk = (date, hhmm) => new Date(Date.parse(`${date}T${hhmm}:00Z`) - 5 * 3600e3).toISOString()

describe('overtime after 9:15 PM (Pakistan time, 4:00 AM day start)', () => {
  const day = '2026-11-20'
  const cfg = { overtimeAfter: '21:15', dayStart: '04:00' }
  test('the owner’s table', () => {
    const cases = [['20:40', 0], ['21:00', 0], ['21:15', 0], ['21:30', 15], ['22:00', 45], ['23:00', 105]]
    for (const [out, mins] of cases) assert.equal(overtimeMinutes(day, pk(day, '10:00'), pk(day, out), cfg), mins, out)
  })
  test('after midnight belongs to the same working day', () => {
    assert.equal(overtimeMinutes(day, pk(day, '10:00'), pk('2026-11-21', '00:45'), cfg), 210)
  })
  test('no check-out (missing) is never overtime; a late check-in counts from the check-in', () => {
    assert.equal(overtimeMinutes(day, pk(day, '10:00'), null, cfg), 0)
    assert.equal(overtimeMinutes(day, pk(day, '21:40'), pk(day, '22:00'), cfg), 20)
  })
  test('the threshold follows the owner setting', () => {
    assert.equal(overtimeMinutes(day, pk(day, '10:00'), pk(day, '22:00'), { ...cfg, overtimeAfter: '21:30' }), 30)
  })
})

describe('development phase features', () => {
  let app
  const ids = {}
  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    ids.admin = (await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })).id
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '2000' })).id
    ids.colour = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Colour', categoryId: hair, price: '6500' })).id
    ids.hira = (await addEmployee(app, OWNER, { fullName: 'Hira' })).id
    ids.sana = (await addEmployee(app, OWNER, { fullName: 'Sana' })).id
    const pc = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Retail' })).id
    ids.shampoo = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: pc, trackingType: 'pieces', unit: 'bottle', isRetail: true, retailPrice: '1250' })).id
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.shampoo, quantity: '10', lineCost: '7000' }] }))
    ids.ayesha = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan', phone: '0321-7654321' })).id
  })
  after(() => app.cleanup())

  test('"No discounts": the owner can switch discounts off for an employee (UI and backend)', async () => {
    ok(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: 'none' }))
    const me = ok(await app.call(ADMIN, 'auth:me'))
    assert.equal(me.permissions.includes('discounts.apply'), false)
    const acct = ok(await app.call(OWNER, 'users:list')).find((u) => u.id === ids.admin)
    assert.equal(acct.discountsDisabled, true)
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.cut, staffId: ids.hira }] }))
    const billId = app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(v.id).id
    assert.match(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5', reason: 'x' })).message, /switched off/)
    ok(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: null }))
    ok(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '10', reason: 'Loyal' }))
    assert.throws(() => app.db.prepare("UPDATE users SET discounts_disabled = 1 WHERE role = 'super_admin'").run(), /Admin accounts only/)
  })

  test('customer history: newest first, services with staff, products, discount %, payments and receipts (owner)', async () => {
    const v = ok(await app.call(ADMIN, 'visits:create', {
      customerId: ids.ayesha, notes: 'Shade 6.0',
      services: [{ serviceId: ids.cut, staffId: ids.hira }, { serviceId: ids.colour, staffId: ids.sana }],
      products: [{ productId: ids.shampoo, quantity: '2' }]
    }))
    const bills = app.db.prepare('SELECT id FROM bills WHERE visit_id = ? OR linked_visit_id = ?').all(v.id, v.id).map((b) => b.id)
    for (const b of bills) ok(await app.call(OWNER, 'discounts:apply', { billId: b, type: 'percent', value: '10', reason: 'Loyal' }))
    ok(await app.call(ADMIN, 'checkout:collect', { billIds: bills, tenders: [{ method: 'cash', amount: '5000' }, { method: 'card', amount: '2000' }] }))
    const h = ok(await app.call(OWNER, 'customers:history', { id: ids.ayesha }))
    const e = h.entries[0]
    assert.equal(e.visitId, v.id, 'newest first')
    assert.deepEqual(e.services.map((s) => [s.name, s.staff, s.priceMinor]), [['Haircut', 'Hira', 200000], ['Hair Colour', 'Sana', 650000]])
    assert.deepEqual(e.products.map((p) => [p.name, p.quantityMilli, p.lineTotalMinor]), [['Shampoo', 2000, 250000]])
    assert.deepEqual([e.subtotalMinor, e.discountMinor, e.discountPercentBp, e.totalMinor, e.paidMinor, e.balanceMinor], [1100000, 110000, 1000, 990000, 700000, 290000])
    assert.equal(e.settlement, 'partial')
    assert.deepEqual(e.paymentMethods.sort(), ['Card', 'Cash'])
    assert.equal(e.receipts.length, 1)
    assert.equal(e.notes, 'Shade 6.0')
    assert.equal(h.summary.visitCount, 2)
    assert.equal(h.summary.lastVisit.services[0].staff, 'Hira')
  })

  test('customer history for Admin: the same visits, no amounts, methods or receipts', async () => {
    const h = ok(await app.call(ADMIN, 'customers:history', { id: ids.ayesha }))
    const json = JSON.stringify(h)
    for (const k of ['priceMinor', 'totalMinor', 'paidMinor', 'balanceMinor', 'receipts', 'paymentMethods', 'lineTotalMinor', 'unitPriceMinor', 'totalBilledMinor']) assert.ok(!json.includes(`"${k}"`), k)
    assert.equal(h.entries[0].services[1].staff, 'Sana')
    assert.equal(err(await app.call(NOBODY, 'customers:history', { id: ids.ayesha })).code, 'UNAUTHENTICATED')
  })

  test('password reset email: a six-digit code (no link), which works once', async () => {
    ok(await app.call(NOBODY, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL }))
    await app.emailAuth.idle()
    const code = codeFromEmail(app.outbox, TEST_OWNER_EMAIL)
    assert.match(code, /^\d{6}$/)
    assert.equal(resetTokenFromEmail(app.outbox, TEST_OWNER_EMAIL), null, 'no glamzone:// link (owner decision 2026-11-23)')
    ok(await app.call(NOBODY, 'auth:resetPassword', { code, newPassword: 'ByCode2027safe' }))
    assert.equal(err(await app.call(NOBODY, 'auth:resetPassword', { code, newPassword: 'Again2027safe' })).code, 'UNAUTHENTICATED', 'the same code cannot be used twice')
    ok(await app.call(NOBODY, 'auth:login', { username: 'owner', password: 'ByCode2027safe' }))
  })

  test('recovery key documents are only for the key just created', async () => {
    // The password reset above ended every owner session (by design); sign in again.
    ok(await app.call(OWNER, 'auth:login', { username: 'owner', password: 'ByCode2027safe' }))
    assert.equal(err(await app.call(OWNER, 'auth:saveRecoveryKeyPdf', { recoveryKey: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH' })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'auth:printRecoveryKey', { recoveryKey: 'x' })).code, 'FORBIDDEN')
  })
})
