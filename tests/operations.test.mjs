/**
 * Phase 4: staff, customers (duplicates, search, edits, deletion), services, visits —
 * and proof that Admin responses never contain financial data.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { hasPermission, ROLES } from '../src/main/security/permissions.js'
import { PUBLIC, AUTHENTICATED } from '../src/main/ipc/router.js'
import { phoneKey, nameKey, editDistance } from '../src/main/lib/normalize.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 200)}`), res.error)

/** Any key that could carry money. */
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

test('normalisation helpers', () => {
  for (const p of ['0300-1234567', '+92 300 1234567', '923001234567', '0092 300 1234567', '(0300) 123 4567']) {
    assert.equal(phoneKey(p), '3001234567', p)
  }
  assert.equal(phoneKey(''), null)
  assert.equal(nameKey('  Ayésha   KHAN-Ali '), 'ayesha khan ali')
  assert.equal(editDistance('ayesha khan', 'aysha khan'), 1)
})

describe('Phase 4 operations', () => {
  let app
  const ids = {}

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Desk2026safe' }))
  })
  after(() => app.cleanup())

  // ------------------------------------------------------------------ services
  test('services: Super Admin sets prices; Admin never receives them', async () => {
    ids.hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.skin = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Skin' })).id
    assert.equal(err(await app.call(OWNER, 'catalog:createCategory', { name: 'hair' })).code, 'CONFLICT')

    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: ids.hair, price: '1,500', durationMinutes: 45 })).id
    ids.color = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Colour', categoryId: ids.hair, price: '4500.50' })).id
    ids.facial = ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: ids.skin, price: '3000' })).id
    ids.old = ok(await app.call(OWNER, 'catalog:createService', { name: 'Old Treatment', categoryId: ids.skin, price: '100' })).id
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.old, name: 'Old Treatment', categoryId: ids.skin, price: '100', isActive: false }))

    assert.equal(err(await app.call(OWNER, 'catalog:createService', { name: 'Bad', categoryId: ids.hair, price: '12.345' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'catalog:createService', { name: 'haircut', categoryId: ids.hair, price: '1' })).code, 'CONFLICT')
    assert.equal(err(await app.call(ADMIN, 'catalog:createService', { name: 'X', categoryId: ids.hair, price: '0' })).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'catalog:updateService', { id: ids.cut, name: 'Haircut', categoryId: ids.hair, price: '1', isActive: true })).code, 'FORBIDDEN')

    const ownerList = ok(await app.call(OWNER, 'catalog:listServices', { includeInactive: true }))
    assert.equal(ownerList.find((s) => s.id === ids.color).priceMinor, 450050)
    assert.equal(ownerList.length, 4)

    const adminList = ok(await app.call(ADMIN, 'catalog:listServices', { includeInactive: true }))
    assert.equal(adminList.length, 3, 'Admin cannot list inactive services')
    assert.deepEqual(moneyKeys(adminList), [])
  })

  // ------------------------------------------------------------------ staff
  test('Super Admin manages employee profiles; Admin sees active names and their services only', async () => {
    ids.hina = (await addEmployee(app, OWNER, { fullName: 'Hina Malik', jobRole: 'Senior Stylist', phone: '0321 7654321' })).id
    ids.zara = (await addEmployee(app, OWNER, { fullName: 'Zara Ahmed', jobRole: 'Beautician' })).id
    ids.gone = (await addEmployee(app, OWNER, { fullName: 'Former Staff' })).id
    ok(await app.call(OWNER, 'staff:setActive', { id: ids.gone, active: false }))

    assert.equal(err(await app.call(ADMIN, 'staff:create', { fullName: 'X' })).code, 'FORBIDDEN')
    const adminView = ok(await app.call(ADMIN, 'staff:list', { includeInactive: true }))
    assert.deepEqual(adminView.map((s) => s.fullName).sort(), ['Hina Malik', 'Zara Ahmed'], 'inactive hidden from Admin')
    assert.deepEqual(Object.keys(adminView[0]).sort(), ['fullName', 'id', 'jobRole', 'serviceIds'], 'Admin gets names, roles and services only')

    const ownerView = ok(await app.call(OWNER, 'staff:list', { includeInactive: true }))
    assert.equal(ownerView.length, 3)
    const hina = ownerView.find((s) => s.id === ids.hina)
    assert.equal(hina.phone, '0321 7654321')
    assert.equal(hina.jobRole, 'Senior Stylist')
    assert.match(hina.cnicMasked, /^\*{5}-\*{4}\d{3}-\d$/)
  })

  // ------------------------------------------------------------------ customers
  test('customers: create, then duplicates are caught across phone formats and name variations', async () => {
    ids.ayesha = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan', phone: '0300-1234567' })).id

    const samePhone = err(await app.call(ADMIN, 'customers:create', { fullName: 'Someone Else', phone: '+92 300 1234567' }))
    assert.equal(samePhone.code, 'DUPLICATE')
    assert.deepEqual(samePhone.details.matches[0].reasons, ['Same phone number'])

    const reordered = err(await app.call(ADMIN, 'customers:create', { fullName: 'khan  AYESHA' }))
    assert.equal(reordered.code, 'DUPLICATE')
    assert.ok(reordered.details.matches[0].reasons.includes('Same name'))

    const typo = err(await app.call(ADMIN, 'customers:create', { fullName: 'Aysha Khan' }))
    assert.ok(typo.details.matches[0].reasons.includes('Similar name'))

    // Family member sharing the number: allowed after explicit confirmation.
    ids.sara = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Sara Khan', phone: '03001234567', allowDuplicate: true })).id
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM customers WHERE phone_digits = '3001234567'").get().n, 2)

    ok(await app.call(ADMIN, 'customers:create', { fullName: 'Maria Siddiqui', email: 'maria@example.com' }))
    assert.equal(err(await app.call(ADMIN, 'customers:create', { fullName: 'Bad Mail', email: 'nope' })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'customers:create', { fullName: 'Bad Phone', phone: '12' })).code, 'VALIDATION')
  })

  test('duplicate check endpoint (live warnings) and unrelated names do not match', async () => {
    const live = ok(await app.call(ADMIN, 'customers:checkDuplicates', { fullName: 'ayesha khan' }))
    assert.equal(live[0].id, ids.ayesha)
    assert.deepEqual(ok(await app.call(ADMIN, 'customers:checkDuplicates', { fullName: 'Fatima Noor' })), [])
    const self = ok(await app.call(ADMIN, 'customers:checkDuplicates', { fullName: 'Ayesha Khan', excludeId: ids.ayesha }))
    assert.ok(!self.some((m) => m.id === ids.ayesha), 'a record is not its own duplicate')
  })

  test('search by partial name or by phone in any format', async () => {
    const byName = ok(await app.call(ADMIN, 'customers:search', { query: 'khan' }))
    assert.equal(byName.count, 2)
    // Both roles can search by phone; only the owner sees the full numbers.
    const byPhone = ok(await app.call(OWNER, 'customers:search', { query: '+92300123' }))
    assert.equal(byPhone.count, 2)
    // Admin may search by phone too (owner decision 2026-11-23); the numbers come back masked.
    const adminByPhone = ok(await app.call(ADMIN, 'customers:search', { query: '+92300123' }))
    assert.equal(adminByPhone.count, 2)
    assert.ok(adminByPhone.rows.every((r) => !r.phone || r.phone.startsWith('••••')), 'masked for Admin')
    const special = ok(await app.call(ADMIN, 'customers:search', { query: '%_' }))
    assert.equal(special.count, 0, 'LIKE wildcards are escaped')
    const sorted = ok(await app.call(ADMIN, 'customers:search', { sort: 'name' }))
    assert.deepEqual(sorted.rows.map((r) => r.fullName), ['Ayesha Khan', 'Maria Siddiqui', 'Sara Khan'])
  })

  test('Admin edits contact details; change is audited with before/after; Admin cannot delete', async () => {
    ok(await app.call(ADMIN, 'customers:update', { id: ids.maria ?? (ids.maria = ok(await app.call(ADMIN, 'customers:search', { query: 'maria' })).rows[0].id), fullName: 'Maria Siddiqui', phone: '0333 5550001', email: 'maria@example.com', notes: 'Prefers mornings' }))
    const entry = app.db.prepare("SELECT username, details FROM audit_log WHERE action = 'customer.update' ORDER BY id DESC").get()
    assert.equal(entry.username, 'frontdesk')
    const d = JSON.parse(entry.details)
    assert.deepEqual(d.before, { phone: null, notes: null })
    assert.deepEqual(d.after, { phone: '0333 5550001', notes: 'Prefers mornings' })

    // Editing a name into an existing customer's name is caught too.
    assert.equal(err(await app.call(ADMIN, 'customers:update', { id: ids.maria, fullName: 'Ayesha Khan' })).code, 'DUPLICATE')
    assert.equal(err(await app.call(ADMIN, 'customers:delete', { id: ids.maria, reason: 'x' })).code, 'FORBIDDEN')
  })

  // ------------------------------------------------------------------ visits
  test('Admin registers a visit with multiple services and per-service staff', async () => {
    const v = ok(await app.call(ADMIN, 'visits:create', {
      customerId: ids.ayesha,
      notes: 'Wants shorter layers',
      services: [
        { serviceId: ids.cut, staffId: ids.hina },
        { serviceId: ids.color, staffId: ids.hina },
        { serviceId: ids.facial, staffId: ids.zara }
      ]
    }))
    ids.visit1 = v.id
    assert.equal(v.services.length, 3)
    assert.deepEqual(v.services.map((s) => [s.serviceName, s.staffName]), [
      ['Haircut', 'Hina Malik'], ['Hair Colour', 'Hina Malik'], ['Facial', 'Zara Ahmed']
    ])
    // Phase 6 checkout exception: ONLY the amount due for this new visit, nothing else.
    const { checkout, ...visitOnly } = v
    assert.deepEqual(checkout, { amountDueMinor: 150000 + 450050 + 300000 })
    assert.deepEqual(moneyKeys(visitOnly), [], 'Admin response has no other financial fields')
    assert.ok(Math.abs(Date.now() - new Date(v.visitAt).getTime()) < 5000, 'time set by the system')

    // Stored correctly in SQLite.
    const rows = app.db.prepare('SELECT service_id, staff_id, service_name FROM visit_services WHERE visit_id = ? ORDER BY id').all(v.id)
    assert.deepEqual(rows.map((r) => [r.service_id, r.staff_id]), [[ids.cut, ids.hina], [ids.color, ids.hina], [ids.facial, ids.zara]])
    const bill = app.db.prepare('SELECT * FROM bills WHERE visit_id = ?').get(v.id)
    assert.equal(bill.bill_no, 'GZ-000001')
    assert.equal(bill.subtotal_minor, 150000 + 450050 + 300000)
    assert.equal(bill.total_minor, bill.subtotal_minor)
    assert.equal(bill.payment_status, 'unpaid')
    const lines = app.db.prepare('SELECT staff_id, unit_price_minor FROM bill_lines WHERE bill_id = ? ORDER BY id').all(bill.id)
    assert.deepEqual(lines.map((l) => [l.staff_id, l.unit_price_minor]), [[ids.hina, 150000], [ids.hina, 450050], [ids.zara, 300000]])
  })

  test('visit input is validated (no client-supplied prices, times, or unavailable items)', async () => {
    const base = { customerId: ids.ayesha, services: [{ serviceId: ids.cut, staffId: ids.hina }] }
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, services: [] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, services: [{ serviceId: ids.cut, staffId: ids.hina, price: 0 }] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, visitAt: '2020-01-01T00:00:00Z' })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, services: [{ serviceId: ids.old, staffId: ids.hina }] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, services: [{ serviceId: ids.cut, staffId: ids.gone }] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, services: [{ serviceId: ids.cut }] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, customerId: 99999 })).code, 'VALIDATION')
  })

  test('later price changes never alter past visits; tax setting is applied to new bills', async () => {
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.cut, name: 'Haircut', categoryId: ids.hair, price: '2000', durationMinutes: 45, isActive: true }))
    const old = ok(await app.call(OWNER, 'visits:get', { id: ids.visit1 }))
    assert.equal(old.services[0].priceMinor, 150000)
    assert.equal(old.bill.totalMinor, 900050)

    app.db.prepare("UPDATE settings SET value = 'true' WHERE key = 'tax_enabled'").run()
    app.db.prepare("UPDATE settings SET value = '1600' WHERE key = 'tax_rate_bp'").run()
    const v = ok(await app.call(OWNER, 'visits:create', { customerId: ids.sara, services: [{ serviceId: ids.cut, staffId: ids.zara }] }))
    assert.deepEqual([v.bill.billNo, v.bill.subtotalMinor, v.bill.taxMinor, v.bill.totalMinor], ['GZ-000002', 200000, 32000, 232000])
    app.db.prepare("UPDATE settings SET value = 'false' WHERE key = 'tax_enabled'").run()
    ids.visit2 = v.id
  })

  test('visit history and filters', async () => {
    ok(await app.call(ADMIN, 'visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.facial, staffId: ids.zara }] }))

    const history = ok(await app.call(ADMIN, 'visits:list', { customerId: ids.ayesha }))
    assert.equal(history.count, 2)
    assert.ok(history.rows[0].visitAt >= history.rows[1].visitAt, 'newest first')

    assert.equal(ok(await app.call(ADMIN, 'visits:list', { staffId: ids.hina })).count, 1)
    assert.equal(ok(await app.call(ADMIN, 'visits:list', { staffId: ids.zara })).count, 3)
    assert.equal(ok(await app.call(ADMIN, 'visits:list', { serviceId: ids.facial })).count, 2)
    assert.equal(ok(await app.call(ADMIN, 'visits:list', { query: 'sara' })).count, 1)
    assert.equal(ok(await app.call(OWNER, 'visits:list', { query: '0300 123' })).count, 3)
    assert.equal(ok(await app.call(ADMIN, 'visits:list', { query: '0300 123' })).count, 3, 'Admin can search visits by phone digits')
    const future = new Date(Date.now() + 86400000).toISOString()
    assert.equal(ok(await app.call(ADMIN, 'visits:list', { from: future })).count, 0)
    assert.equal(ok(await app.call(ADMIN, 'visits:list', { to: future, limit: 2 })).rows.length, 2)
    assert.equal(err(await app.call(ADMIN, 'visits:list', { from: "2026-01-01' OR 1=1 --" })).code, 'VALIDATION')

    const customer = ok(await app.call(ADMIN, 'customers:get', { id: ids.ayesha }))
    assert.equal(customer.visitCount, 2)
    assert.equal(customer.totalBilledMinor, undefined)
    assert.equal(ok(await app.call(OWNER, 'customers:get', { id: ids.ayesha })).totalBilledMinor, 900050 + 300000)
  })

  test('cancelling a visit is Super Admin only and voids its bill', async () => {
    assert.equal(err(await app.call(ADMIN, 'visits:cancel', { id: ids.visit2, reason: 'mistake' })).code, 'FORBIDDEN')
    const v = ok(await app.call(OWNER, 'visits:cancel', { id: ids.visit2, reason: 'Entered for wrong customer' }))
    assert.equal(v.status, 'cancelled')
    assert.equal(v.bill.isVoid, true)
    assert.equal(err(await app.call(OWNER, 'visits:cancel', { id: ids.visit2, reason: 'again' })).code, 'CONFLICT')
    assert.equal(ok(await app.call(ADMIN, 'customers:get', { id: ids.sara })).visitCount, 0, 'cancelled visits are not counted')
  })

  test('deleting a customer (Super Admin) hides them but keeps history', async () => {
    assert.equal(err(await app.call(OWNER, 'customers:delete', { id: ids.sara })).code, 'VALIDATION', 'reason required')
    ok(await app.call(OWNER, 'customers:delete', { id: ids.sara, reason: 'Duplicate of family record' }))
    assert.equal(ok(await app.call(ADMIN, 'customers:search', { query: 'sara' })).count, 0)
    assert.equal(err(await app.call(ADMIN, 'customers:get', { id: ids.sara })).code, 'NOT_FOUND')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { customerId: ids.sara, services: [{ serviceId: ids.cut, staffId: ids.hina }] })).code, 'VALIDATION')
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ?').get(ids.sara).n, 1, 'history kept')
    const audit = app.db.prepare("SELECT details FROM audit_log WHERE action = 'customer.delete'").get()
    assert.equal(JSON.parse(audit.details).reason, 'Duplicate of family record')
  })

  test('important changes are all audited', () => {
    const actions = new Set(app.db.prepare('SELECT action FROM audit_log').all().map((r) => r.action))
    for (const a of ['staff.create', 'staff.deactivate', 'service_category.create', 'service.create', 'service.update', 'customer.create', 'customer.update', 'customer.delete', 'visit.create', 'visit.cancel']) {
      assert.ok(actions.has(a), a)
    }
    const priceChange = JSON.parse(app.db.prepare("SELECT details FROM audit_log WHERE action = 'service.update' ORDER BY id DESC").get().details)
    assert.deepEqual(priceChange, { before: { priceMinor: 150000 }, after: { priceMinor: 200000 } })
  })

  // ------------------------------------------------------------------ the key guarantee
  test('NO response to an Admin ever contains financial fields', async () => {
    const calls = [
      ['app:getInfo'], ['auth:me'],
      ['staff:list', { includeInactive: true }],
      ['catalog:listCategories', { includeInactive: true }],
      ['catalog:listServices', { includeInactive: true }],
      ['customers:search', {}],
      ['customers:get', { id: ids.ayesha }],
      ['customers:checkDuplicates', { fullName: 'Ayesha Khan' }],
      ['visits:list', {}],
      ['visits:list', { customerId: ids.ayesha }],
      ['visits:get', { id: ids.visit1 }],
      ['visits:get', { id: ids.visit2 }],
      ['visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.cut, staffId: ids.hina }] }],
      ['customers:create', { fullName: 'Ayesha Khan' }], // DUPLICATE error with details
      ['visits:correct', { id: ids.visit1, reason: 'Leak check', customerId: ids.ayesha, notes: 'Leak check', services: [{ serviceId: ids.facial, staffId: ids.zara }] }],
      ['dashboard:summary', { dayStart: new Date(Date.now() - 86400000).toISOString(), dayEnd: new Date(Date.now() + 86400000).toISOString() }]
    ]
    for (const [channel, payload] of calls) {
      const res = await app.call(ADMIN, channel, payload)
      if (channel === 'visits:create') {
        // Checkout exception (Phase 6): exactly one field, the amount due for this visit.
        assert.deepEqual(Object.keys(res.data.checkout), ['amountDueMinor'])
        delete res.data.checkout
      }
      assert.deepEqual(moneyKeys(res), [], `${channel} leaked: ${moneyKeys(res).join(', ')}`)
    }
    // Coverage of EVERY Admin-accessible route (including later phases) is enforced in
    // tests/financial-privacy.test.mjs.
  })

  test('Super Admin does receive the financial fields', async () => {
    const v = ok(await app.call(OWNER, 'visits:get', { id: ids.visit1 }))
    assert.ok(v.bill && typeof v.bill.totalMinor === 'number')
    assert.ok(v.services.every((s) => typeof s.priceMinor === 'number'))
  })
})
