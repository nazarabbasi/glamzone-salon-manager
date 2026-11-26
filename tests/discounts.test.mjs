/**
 * Discounts: owner fixed/percentage (any size); Admin (employee) percentage up to the employee limit
 * the owner sets in Settings — or a lower owner-set per-account limit; reason required; permanent
 * history + audit; never below paid. These tests run with the employee limit set to 10% by the owner
 * (the 15% default and changing it: discountLimitSetting.test.mjs).
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'

const OWNER = 1
const ADMIN = 2
const err = (res) => {
  assert.equal(res.ok, false, 'expected an error')
  return res.error
}

describe('discounts', () => {
  let app
  const ids = {}
  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    ids.admin = (await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })).id
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    const scat = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: scat, price: '1500' })).id
    ids.facial = ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: scat, price: '3000' })).id
    ids.staff = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
    ids.cust = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
    ok(await app.call(OWNER, 'settings:update', { employeeDiscountMaxBp: 1000 })) // employee limit 10% for this file
  })
  after(() => app.cleanup())

  const newBill = async (services = [ids.cut, ids.facial]) => {
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.cust, services: services.map((serviceId) => ({ serviceId, staffId: ids.staff })) }))
    return { visitId: v.id, billId: app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(v.id).id }
  }
  const bill = (id) => app.db.prepare('SELECT * FROM bills WHERE id = ?').get(id)
  const quote = async (billId) => ok(await app.call(ADMIN, 'checkout:quote', { billIds: [billId] })).amountDueMinor

  test('with the employee limit at 10%: 5% and 10% accepted, 10.01% refused by the backend', async () => {
    const me = ok(await app.call(ADMIN, 'auth:me'))
    assert.equal(me.permissions.includes('discounts.apply'), true, 'UI offers discounts')
    assert.deepEqual(ok(await app.call(ADMIN, 'discounts:allowance', {})), { maxPercent: 10, fixedAllowed: false, employeeMaxPercent: 10 })

    const a = await newBill() // 4500
    assert.deepEqual(ok(await app.call(ADMIN, 'discounts:apply', { billId: a.billId, type: 'percent', value: '5', reason: 'Regular' })), { applied: true })
    assert.deepEqual([bill(a.billId).discount_minor, bill(a.billId).total_minor], [22500, 427500])

    const b = await newBill()
    ok(await app.call(ADMIN, 'discounts:apply', { billId: b.billId, type: 'percent', value: '10', reason: 'Regular' }))
    assert.deepEqual([bill(b.billId).discount_minor, bill(b.billId).total_minor], [45000, 405000])

    const c = await newBill()
    for (const value of ['10.01', '10.5', '11', '50', '100']) {
      const e = err(await app.call(ADMIN, 'discounts:apply', { billId: c.billId, type: 'percent', value, reason: 'Too much' }))
      assert.equal(e.code, 'FORBIDDEN', value)
      assert.match(e.message, /more than allowed\. Employees can give at most 10%/)
    }
    assert.equal(err(await app.call(ADMIN, 'discounts:apply', { billId: c.billId, type: 'percent', value: '0', reason: 'x' })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'discounts:apply', { billId: c.billId, type: 'percent', value: '-5', reason: 'x' })).code, 'VALIDATION')
    assert.equal(bill(c.billId).discount_minor, 0, 'refused discounts change nothing')
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'bill.discount_refused'").get().n, 5, 'every refusal is recorded')

    // Recorded with employee, percentage and amount, bill and date/time.
    const row = app.db.prepare('SELECT * FROM bill_discounts WHERE bill_id = ?').get(b.billId)
    assert.deepEqual([row.after_type, row.after_value, row.after_minor, row.changed_by], ['percent', 1000, 45000, ids.admin])
    assert.match(row.changed_at, /^\d{4}-\d{2}-\d{2}T/)
    const audit = JSON.parse(app.db.prepare("SELECT details FROM audit_log WHERE action = 'bill.discount' AND entity_id = ?").get(String(b.billId)).details)
    assert.equal(audit.givenBy, 'Front Desk')
    assert.equal(audit.effectivePercentBp, 1000)
    assert.equal(audit.billNo, bill(b.billId).bill_no)
  })

  test('Super Admin can authorise discounts above 10% (percentage and fixed); recorded as above the employee limit', async () => {
    const a = await newBill() // 4500
    const r = ok(await app.call(OWNER, 'discounts:apply', { billId: a.billId, type: 'percent', value: '25', reason: 'Owner approval' }))
    assert.deepEqual([r.discountMinor, r.totalMinor], [112500, 337500])
    const b = await newBill()
    const f = ok(await app.call(OWNER, 'discounts:apply', { billId: b.billId, type: 'fixed', value: '900', reason: 'Owner approval' })) // 20%
    assert.equal(f.totalMinor, 360000)
    const audits = app.db.prepare("SELECT details FROM audit_log WHERE action = 'bill.discount' AND username = 'owner' ORDER BY id").all().map((x) => JSON.parse(x.details))
    assert.deepEqual(audits.map((x) => [x.aboveEmployeeLimit, x.effectivePercentBp]), [[true, 2500], [true, 2000]])
    // A discount can never make a bill negative.
    assert.match(err(await app.call(OWNER, 'discounts:apply', { billId: b.billId, type: 'fixed', value: '4500.01', reason: 'x' })).message, /more than the bill/)
  })

  test('the owner sets a per-Admin limit; Admin gives a percentage within it and sees only the new amount due', async () => {
    const acct = ok(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: '10' }))
    assert.equal(acct.discountLimitPercent, 10)
    const me = ok(await app.call(ADMIN, 'auth:me'))
    assert.equal(me.permissions.includes('discounts.apply'), true)
    assert.deepEqual(ok(await app.call(ADMIN, 'discounts:allowance', {})), { maxPercent: 10, fixedAllowed: false, employeeMaxPercent: 10 })

    const { billId } = await newBill() // 4500
    const res = ok(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '10', reason: 'Loyal customer' }))
    assert.deepEqual(res, { applied: true }, 'no amounts returned to Admin')
    const b = bill(billId)
    assert.deepEqual([b.discount_type, b.discount_value, b.discount_minor, b.total_minor], ['percent', 1000, 45000, 405000])
    assert.equal(await quote(billId), 405000)
    ids.adminDiscounted = billId

    // Above the limit, fixed amounts and removal are refused.
    assert.match(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '10.01', reason: 'x' })).message, /at most 10%/)
    assert.equal(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'fixed', value: '100', reason: 'x' })).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'none', reason: 'x' })).code, 'FORBIDDEN')
    // A reason is always required.
    assert.equal(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5' })).code, 'VALIDATION')
    // Admin may lower their own percentage.
    ok(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5', reason: 'Corrected to 5%' }))
    assert.equal(bill(billId).total_minor, 427500)
  })

  test('history is permanent and audited with before/after', async () => {
    const hist = app.db.prepare('SELECT * FROM bill_discounts WHERE bill_id = ? ORDER BY id').all(ids.adminDiscounted)
    assert.deepEqual(hist.map((h) => [h.before_type, h.before_value, h.after_type, h.after_value, h.reason]), [
      ['none', 0, 'percent', 1000, 'Loyal customer'],
      ['percent', 1000, 'percent', 500, 'Corrected to 5%']
    ])
    const a = app.db
      .prepare("SELECT username, details FROM audit_log WHERE action = 'bill.discount' AND entity_id = ? ORDER BY id")
      .all(String(ids.adminDiscounted))
    assert.equal(a.length, 2)
    assert.equal(a[0].username, 'frontdesk')
    assert.match(a[0].details, /Loyal customer/)
    const detail = ok(await app.call(OWNER, 'bills:get', { id: ids.adminDiscounted }))
    assert.equal(detail.discounts.length, 2)
    assert.equal(detail.discounts[1].changedBy, 'Front Desk')
  })

  test('owner: fixed and percentage discounts, removal, and never below what is paid', async () => {
    const { billId } = await newBill() // 4500
    let b = ok(await app.call(OWNER, 'discounts:apply', { billId, type: 'fixed', value: '500', reason: 'Birthday' }))
    assert.deepEqual([b.discountType, b.discountMinor, b.totalMinor], ['fixed', 50000, 400000])
    // Admin cannot override an owner's fixed discount.
    assert.match(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5', reason: 'x' })).message, /set by the owner/)
    assert.match(err(await app.call(OWNER, 'discounts:apply', { billId, type: 'fixed', value: '4500.01', reason: 'x' })).message, /more than the bill/)
    assert.match(err(await app.call(OWNER, 'discounts:apply', { billId, type: 'percent', value: '100.5', reason: 'x' })).message, /at most 100/)
    assert.match(err(await app.call(OWNER, 'discounts:apply', { billId, type: 'fixed', value: '500', reason: 'x' })).message, /already applied/)

    // Customer pays 3,000; a discount that would push the bill below 3,000 is refused.
    ok(await app.call(ADMIN, 'checkout:collect', { billIds: [billId], tenders: [{ method: 'cash', amount: '3000' }] }))
    assert.match(err(await app.call(OWNER, 'discounts:apply', { billId, type: 'fixed', value: '1600', reason: 'x' })).message, /less than what has already been paid/)
    // Exactly to the paid amount is fine and marks the bill paid.
    b = ok(await app.call(OWNER, 'discounts:apply', { billId, type: 'fixed', value: '1500', reason: 'Settled at 3000' }))
    assert.equal(b.totalMinor, 300000)
    assert.equal(b.paymentStatus, 'paid')
    // Removing the discount makes the bill partly paid again.
    b = ok(await app.call(OWNER, 'discounts:apply', { billId, type: 'none', reason: 'Discount withdrawn' }))
    assert.deepEqual([b.discountType, b.discountMinor, b.totalMinor, b.paymentStatus], ['none', 0, 450000, 'partial'])
    // A fully paid bill cannot be discounted by an Admin.
    ok(await app.call(ADMIN, 'checkout:collect', { billIds: [billId], tenders: [{ method: 'card', amount: '1500' }] }))
    assert.match(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5', reason: 'x' })).message, /fully paid/)
  })

  test('tax is calculated after the discount, at the bill’s own rate', async () => {
    app.db.prepare("UPDATE settings SET value = 'true' WHERE key = 'tax_enabled'").run()
    app.db.prepare("UPDATE settings SET value = '1600' WHERE key = 'tax_rate_bp'").run()
    const { billId } = await newBill([ids.cut]) // 1500 + 16% = 1740
    app.db.prepare("UPDATE settings SET value = 'false' WHERE key = 'tax_enabled'").run()
    const b = ok(await app.call(OWNER, 'discounts:apply', { billId, type: 'percent', value: '10', reason: 'x' }))
    // (1500 - 150) * 16% = 216 -> 1350 + 216 = 1566
    assert.deepEqual([b.discountMinor, b.taxMinor, b.totalMinor], [15000, 21600, 156600])
  })

  test('a percentage discount follows a visit correction; limits can be withdrawn', async () => {
    const { visitId, billId } = await newBill([ids.cut]) // 1500
    ok(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '10', reason: 'Promo' }))
    const v = ok(await app.call(ADMIN, 'visits:get', { id: visitId }))
    ok(await app.call(ADMIN, 'visits:correct', {
      id: visitId, reason: 'Added facial', customerId: ids.cust, notes: null,
      services: [...v.services.map((s) => ({ lineId: s.id, serviceId: s.serviceId, staffId: s.staffId })), { serviceId: ids.facial, staffId: ids.staff }]
    }))
    const b = bill(billId)
    assert.deepEqual([b.subtotal_minor, b.discount_minor, b.total_minor], [450000, 45000, 405000])

    // A lower per-account limit is respected...
    ok(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: '5' }))
    assert.equal(ok(await app.call(ADMIN, 'discounts:allowance', {})).maxPercent, 5)
    assert.match(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5.01', reason: 'x' })).message, /limit is 5%/)
    ok(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '5', reason: 'x' }))
    // ...but an account can never be allowed more than the employee limit (10% here): refused when saved, capped if stored.
    assert.match(err(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: '10.01' })).message, /at most 10%/)
    assert.match(err(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: '101' })).message, /at most 10%/)
    app.db.prepare('UPDATE users SET discount_limit_bp = 1500 WHERE id = ?').run(ids.admin)
    assert.equal(ok(await app.call(ADMIN, 'discounts:allowance', {})).maxPercent, 10)
    assert.equal(err(await app.call(ADMIN, 'discounts:apply', { billId, type: 'percent', value: '12', reason: 'x' })).code, 'FORBIDDEN')
    // Clearing the limit returns to the employee limit (10% here).
    ok(await app.call(OWNER, 'users:update', { id: ids.admin, displayName: 'Front Desk', staffId: null, discountLimit: null }))
    assert.equal(ok(await app.call(ADMIN, 'auth:me')).permissions.includes('discounts.apply'), true)
    assert.equal(ok(await app.call(ADMIN, 'discounts:allowance', {})).maxPercent, 10)
    // The owner's account cannot carry a limit (database rule).
    assert.throws(() => app.db.prepare("UPDATE users SET discount_limit_bp = 500 WHERE role = 'super_admin'").run(), /Admin accounts only/)
    const audit = app.db.prepare("SELECT details FROM audit_log WHERE action = 'user.update' ORDER BY id DESC").get()
    assert.match(audit.details, /"discountLimitBp":null/)
  })
})
