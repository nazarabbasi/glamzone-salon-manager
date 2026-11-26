/**
 * Visit correction policy: who may correct what, bill consistency, audit history,
 * and no financial data in Admin responses.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, rawPayment, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'

const OWNER = 1
const ADMIN_A = 2
const ADMIN_B = 3
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const MONEY_KEY = /price|amount|total|cost|subtotal|tax|discount|paid|payment|balance|minor|bill|revenue|profit/i
function moneyKeys(value, path = '$', found = []) {
  if (Array.isArray(value)) value.forEach((v, i) => moneyKeys(v, `${path}[${i}]`, found))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (MONEY_KEY.test(k)) found.push(`${path}.${k}`)
      moneyKeys(v, `${path}.${k}`, found)
    }
  }
  return found
}

describe('visit corrections', () => {
  let app
  const ids = {}
  const bill = (visitId) => app.db.prepare('SELECT * FROM bills WHERE visit_id = ?').get(visitId)
  const lines = (visitId) =>
    app.db
      .prepare(
        `SELECT vs.id, vs.service_id, vs.staff_id, bl.unit_price_minor, bl.staff_id AS line_staff
           FROM visit_services vs JOIN bill_lines bl ON bl.visit_service_id = vs.id WHERE vs.visit_id = ? ORDER BY vs.id`
      )
      .all(visitId)
  const newVisit = async (win, customerId, services) =>
    ok(await app.call(win, 'visits:create', { customerId, services })).id
  const toPayload = (v, overrides = {}) => ({
    id: v.id,
    reason: 'Fix',
    customerId: v.customerId,
    notes: v.notes ?? undefined,
    services: v.services.map((s) => ({ lineId: s.id, serviceId: s.serviceId, staffId: s.staffId })),
    ...overrides
  })

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    for (const [win, username] of [[ADMIN_A, 'frontdesk'], [ADMIN_B, 'reception']]) {
      await createAdminAccount(app, OWNER, { username, displayName: username, password: 'Temp2026pass' })
      ok(await app.call(win, 'auth:login', { username, password: 'Temp2026pass' }))
      ok(await app.call(win, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    }
    const cat = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.cat = cat
    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: cat, price: '1500' })).id
    ids.color = ok(await app.call(OWNER, 'catalog:createService', { name: 'Colour', categoryId: cat, price: '4500' })).id
    ids.facial = ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: cat, price: '3000' })).id
    ids.retired = ok(await app.call(OWNER, 'catalog:createService', { name: 'Retired', categoryId: cat, price: '100' })).id
    ids.hina = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
    ids.zara = (await addEmployee(app, OWNER, { fullName: 'Zara' })).id
    ids.gone = (await addEmployee(app, OWNER, { fullName: 'Gone' })).id
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.retired, name: 'Retired', categoryId: cat, price: '100', isActive: false }))
    ids.x = ok(await app.call(ADMIN_A, 'customers:create', { fullName: 'Ayesha Khan' })).id
    ids.y = ok(await app.call(ADMIN_A, 'customers:create', { fullName: 'Maria Siddiqui' })).id
  })
  after(() => app.cleanup())

  test('Admin corrects own same-day visit: kept line keeps its price, staff/services/bill updated', async () => {
    ids.v1 = await newVisit(ADMIN_A, ids.x, [
      { serviceId: ids.cut, staffId: ids.hina },
      { serviceId: ids.color, staffId: ids.hina }
    ])
    // Owner raises the Colour price AFTER the visit was recorded.
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.color, name: 'Colour', categoryId: ids.cat, price: '5000', isActive: true }))

    const v = ok(await app.call(ADMIN_A, 'visits:get', { id: ids.v1 }))
    assert.equal(v.canCorrect, true)
    const colourLine = v.services.find((s) => s.serviceId === ids.color)
    const res = ok(await app.call(ADMIN_A, 'visits:correct', {
      id: ids.v1,
      reason: 'Colour was done by Zara; haircut was actually a facial',
      customerId: ids.x,
      services: [
        { lineId: colourLine.id, serviceId: ids.color, staffId: ids.zara },
        { serviceId: ids.facial, staffId: ids.zara }
      ]
    }))
    assert.deepEqual(moneyKeys(res), [], 'Admin correction response has no financial fields')
    assert.deepEqual(res.services.map((s) => [s.serviceName, s.staffName]), [['Colour', 'Zara'], ['Facial', 'Zara']])
    assert.equal(res.correctionCount, 1)
    assert.equal(res.corrections[0].reason, 'Colour was done by Zara; haircut was actually a facial')
    assert.deepEqual(res.corrections[0].before.services.map((s) => s.service), ['Haircut', 'Colour'])

    const l = lines(ids.v1)
    assert.deepEqual(l.map((x) => [x.service_id, x.unit_price_minor, x.staff_id, x.line_staff]), [
      [ids.color, 450000, ids.zara, ids.zara], // original price kept, staff updated on both tables
      [ids.facial, 300000, ids.zara, ids.zara] // new line at today's price
    ])
    const b = bill(ids.v1)
    assert.deepEqual([b.subtotal_minor, b.tax_minor, b.total_minor, b.payment_status], [750000, 0, 750000, 'unpaid'])
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM bill_lines WHERE bill_id = ?').get(b.id).n, 2, 'removed line deleted')
  })

  test('Super Admin reviews the correction and its effect on the bill', async () => {
    const v = ok(await app.call(OWNER, 'visits:get', { id: ids.v1 }))
    const c = v.corrections[0]
    assert.equal(c.correctedBy, 'frontdesk')
    assert.equal(c.billBefore.totalMinor, 600000)
    assert.equal(c.billAfter.totalMinor, 750000)
    assert.deepEqual(c.billBefore.lines.map((x) => [x.description, x.unitPriceMinor]), [['Haircut', 150000], ['Colour', 450000]])
    const audit = app.db.prepare("SELECT username, details FROM audit_log WHERE action = 'visit.correct'").get()
    assert.equal(audit.username, 'frontdesk')
    const d = JSON.parse(audit.details)
    assert.deepEqual([d.bill.before.totalMinor, d.bill.after.totalMinor], [600000, 750000])
  })

  test('correction history is append-only', () => {
    assert.throws(() => app.db.prepare("UPDATE visit_corrections SET reason = 'x'").run(), /append-only/)
    assert.throws(() => app.db.prepare('DELETE FROM visit_corrections').run(), /append-only/)
  })

  test("Admin cannot correct another user's visit", async () => {
    const v = ok(await app.call(ADMIN_B, 'visits:get', { id: ids.v1 }))
    assert.equal(v.canCorrect, false)
    assert.match(v.correctBlockedReason, /only correct visits you recorded/)
    const e = err(await app.call(ADMIN_B, 'visits:correct', toPayload(v, { notes: 'x' })))
    assert.equal(e.code, 'FORBIDDEN')
  })

  test('Admin cannot correct a visit from a previous day', async () => {
    const id = await newVisit(ADMIN_A, ids.x, [{ serviceId: ids.cut, staffId: ids.hina }])
    const yesterday = new Date(Date.now() - 26 * 3600_000).toISOString()
    app.db.prepare('UPDATE visits SET visit_at = ? WHERE id = ?').run(yesterday, id)
    const v = ok(await app.call(ADMIN_A, 'visits:get', { id }))
    assert.equal(v.canCorrect, false)
    const e = err(await app.call(ADMIN_A, 'visits:correct', toPayload(v, { notes: 'late fix' })))
    assert.equal(e.code, 'FORBIDDEN')
    assert.match(e.message, /on the day/)
    // The Super Admin can.
    ok(await app.call(OWNER, 'visits:correct', toPayload(v, { notes: 'late fix', reason: 'Owner fix' })))
  })

  test('once a payment exists only the Super Admin can correct; overpayment is refused; status re-derived', async () => {
    const id = await newVisit(ADMIN_A, ids.x, [{ serviceId: ids.cut, staffId: ids.hina }, { serviceId: ids.facial, staffId: ids.hina }])
    const b = bill(id) // 1500 + 3000 = 4500
    const owner = app.db.prepare("SELECT id FROM users WHERE role = 'super_admin'").get().id
    rawPayment(app.db, b.id, 400000, owner)

    const v = ok(await app.call(ADMIN_A, 'visits:get', { id }))
    assert.equal(v.canCorrect, false)
    assert.match(v.correctBlockedReason, /payment has already been recorded/)
    assert.equal(err(await app.call(ADMIN_A, 'visits:correct', toPayload(v, { notes: 'x' }))).code, 'FORBIDDEN')

    // Removing the facial would make the total 1500 < 4000 paid -> refused, nothing changed.
    const ov = ok(await app.call(OWNER, 'visits:get', { id }))
    const cutLine = ov.services.find((s) => s.serviceId === ids.cut)
    const e = err(await app.call(OWNER, 'visits:correct', { id, reason: 'x', customerId: ids.x, services: [{ lineId: cutLine.id, serviceId: ids.cut, staffId: ids.hina }] }))
    assert.equal(e.code, 'CONFLICT')
    assert.match(e.message, /overpaid/)
    assert.equal(lines(id).length, 2, 'rolled back')

    // Adding a service: total 4500 + 1500 = 6000, paid 4000 -> partial.
    ok(await app.call(OWNER, 'visits:correct', toPayload(ov, { reason: 'Added blow-dry style cut', services: [...toPayload(ov).services, { serviceId: ids.cut, staffId: ids.zara }] })))
    const after = bill(id)
    assert.deepEqual([after.total_minor, after.payment_status], [600000, 'partial'])
  })

  test('the bill keeps its own tax rate and refuses to drop below an existing discount', async () => {
    app.db.prepare("UPDATE settings SET value = 'true' WHERE key = 'tax_enabled'").run()
    app.db.prepare("UPDATE settings SET value = '1600' WHERE key = 'tax_rate_bp'").run()
    const id = await newVisit(ADMIN_A, ids.y, [{ serviceId: ids.cut, staffId: ids.hina }])
    app.db.prepare("UPDATE settings SET value = 'false' WHERE key = 'tax_enabled'").run() // setting changes later
    const v = ok(await app.call(ADMIN_A, 'visits:get', { id }))
    ok(await app.call(ADMIN_A, 'visits:correct', toPayload(v, { services: [...toPayload(v).services, { serviceId: ids.facial, staffId: ids.zara }] })))
    const b = bill(id) // (1500 + 3000) * 16% = 720
    assert.deepEqual([b.subtotal_minor, b.tax_rate_bp, b.tax_minor, b.total_minor], [450000, 1600, 72000, 522000])

    // Owner gives a fixed Rs 4,000 discount (set directly to isolate the correction rule).
    app.db.prepare("UPDATE bills SET discount_type = 'fixed', discount_value = 400000, discount_minor = 400000, tax_minor = 8000, total_minor = 450000 - 400000 + 8000 WHERE id = ?").run(b.id)
    const v2 = ok(await app.call(ADMIN_A, 'visits:get', { id }))
    const keepCut = v2.services.filter((s) => s.serviceId === ids.cut).map((s) => ({ lineId: s.id, serviceId: s.serviceId, staffId: s.staffId }))
    const e = err(await app.call(ADMIN_A, 'visits:correct', { id, reason: 'x', customerId: ids.y, services: keepCut }))
    assert.equal(e.code, 'CONFLICT')
    assert.equal(e.message, 'This change affects a bill adjustment. Please ask the owner.', 'Admin gets a non-financial message')
    assert.match(err(await app.call(OWNER, 'visits:correct', { id, reason: 'x', customerId: ids.y, services: keepCut })).message, /discount/)
  })

  test('changing the customer moves the visit and its bill', async () => {
    const id = await newVisit(ADMIN_A, ids.x, [{ serviceId: ids.cut, staffId: ids.hina }])
    const before = ok(await app.call(ADMIN_A, 'customers:get', { id: ids.y })).visitCount
    const v = ok(await app.call(ADMIN_A, 'visits:get', { id }))
    const res = ok(await app.call(ADMIN_A, 'visits:correct', toPayload(v, { customerId: ids.y, reason: 'Wrong customer selected' })))
    assert.equal(res.customerName, 'Maria Siddiqui')
    assert.equal(bill(id).customer_id, ids.y)
    assert.equal(ok(await app.call(ADMIN_A, 'customers:get', { id: ids.y })).visitCount, before + 1)
    assert.deepEqual(res.corrections.at(-1).before.customer, { id: ids.x, name: 'Ayesha Khan' })
  })

  test('input validation', async () => {
    const id = await newVisit(ADMIN_A, ids.x, [{ serviceId: ids.cut, staffId: ids.hina }])
    const other = await newVisit(ADMIN_A, ids.x, [{ serviceId: ids.facial, staffId: ids.hina }])
    const v = ok(await app.call(ADMIN_A, 'visits:get', { id }))
    const ov = ok(await app.call(ADMIN_A, 'visits:get', { id: other }))
    const base = toPayload(v)
    const code = async (payload) => err(await app.call(ADMIN_A, 'visits:correct', payload)).code

    assert.equal(await code({ ...base, reason: '  ' }), 'VALIDATION', 'reason required')
    assert.equal(await code(base), 'VALIDATION', 'nothing changed')
    assert.equal(await code({ ...base, services: [] }), 'VALIDATION')
    assert.equal(await code({ ...base, services: [{ lineId: ov.services[0].id, serviceId: ids.facial, staffId: ids.hina }] }), 'VALIDATION', 'line from another visit')
    assert.equal(await code({ ...base, services: [{ ...base.services[0], price: 0 }] }), 'VALIDATION', 'no client prices')
    assert.equal(await code({ ...base, totalMinor: 1 }), 'VALIDATION', 'no client totals')
    assert.equal(await code({ ...base, services: [...base.services, { serviceId: ids.retired, staffId: ids.hina }] }), 'VALIDATION', 'inactive service')
    ok(await app.call(OWNER, 'staff:setActive', { id: ids.gone, active: false }))
    assert.equal(await code({ ...base, services: [{ ...base.services[0], staffId: ids.gone }] }), 'VALIDATION', 'inactive staff')
    assert.equal(await code({ ...base, services: [base.services[0], base.services[0]] }), 'VALIDATION', 'duplicate line')
    assert.equal(await code({ ...base, customerId: 99999, reason: 'x' }), 'VALIDATION')
  })

  test('cancelled visits cannot be corrected by anyone; Admin still cannot cancel', async () => {
    const id = await newVisit(ADMIN_A, ids.x, [{ serviceId: ids.cut, staffId: ids.hina }])
    assert.equal(err(await app.call(ADMIN_A, 'visits:cancel', { id, reason: 'x' })).code, 'FORBIDDEN')
    ok(await app.call(OWNER, 'visits:cancel', { id, reason: 'Test' }))
    const v = ok(await app.call(OWNER, 'visits:get', { id }))
    assert.equal(v.canCorrect, false)
    assert.equal(err(await app.call(OWNER, 'visits:correct', toPayload(v, { notes: 'x' }))).code, 'FORBIDDEN')
  })

  test('Admin responses for history-bearing endpoints never contain financial fields', async () => {
    for (const [ch, p] of [['visits:get', { id: ids.v1 }], ['visits:list', {}], ['visits:list', { customerId: ids.x }]]) {
      const res = await app.call(ADMIN_A, ch, p)
      assert.deepEqual(moneyKeys(res), [], ch)
    }
  })
})
