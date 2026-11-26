/**
 * Final two fixes (owner decisions, 23 Nov 2026):
 *
 *  1. Customer phone privacy — only the Super Admin (customers.phone) receives customers' full phone
 *     numbers. Every other response carries them masked ("••••••••67"). Admin CAN search by phone digits
 *     (owner decision, 23 Nov 2026: to tell same-name customers apart) — the match runs in the main process
 *     and the results come back masked; an Admin edit never wipes or exposes the stored number. Enforced in the main process
 *     (IPC router), so direct IPC calls get the same masked data as the screens. Every Admin-reachable
 *     route is additionally checked for the number in financial-privacy.test.mjs.
 *  2. Service price list — catalog:priceList, read-only, for Super Admin and Admin, with exactly the
 *     prices a visit is billed at. Admin still cannot edit services or see any other money.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, setupOwnerCall, createAdminAccount, addEmployee } from './helpers.mjs'
import { maskPhone, maskCustomerPhones, filterResponse, canSeeCustomerPhones, isMaskedPhone } from '../src/main/security/customerPrivacy.js'
import { hasPermission, P, ROLES } from '../src/main/security/permissions.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 200)}`), res.error)
const PHONE = '0321-7654321'
const MASKED = '••••••••21'
/** Every form in which the full number could appear. */
const FORMS = ['0321-7654321', '03217654321', '3217654321', '7654321']
const hasNumber = (value) => FORMS.some((f) => JSON.stringify(value).includes(f))

test('masking helpers', () => {
  assert.equal(maskPhone('0321-7654321'), MASKED)
  assert.equal(maskPhone(''), '')
  assert.equal(maskPhone(null), null)
  assert.ok(isMaskedPhone(MASKED) && !isMaskedPhone(PHONE))
  const nested = { rows: [{ fullName: 'A', phone: PHONE, visits: [{ customerPhone: PHONE }] }], customer_phone: PHONE, staffPhone: 'x' }
  const masked = maskCustomerPhones(nested)
  assert.equal(hasNumber(masked), false)
  assert.equal(masked.rows[0].phone, MASKED)
  assert.equal(masked.rows[0].visits[0].customerPhone, MASKED)
  assert.equal(nested.rows[0].phone, PHONE, 'the original object is not modified')
  // Who sees what.
  assert.equal(hasPermission(ROLES.SUPER_ADMIN, P.CUSTOMERS_PHONE), true)
  assert.equal(hasPermission(ROLES.ADMIN, P.CUSTOMERS_PHONE), false)
  assert.equal(canSeeCustomerPhones(null), false)
  const admin = { role: ROLES.ADMIN }
  assert.equal(filterResponse('customers:get', { role: ROLES.SUPER_ADMIN }, { phone: PHONE }).phone, PHONE)
  assert.equal(filterResponse('customers:get', admin, { phone: PHONE }).phone, MASKED)
  assert.equal(filterResponse('scan:identify', null, { phone: PHONE }).phone, MASKED, 'signed-out windows are masked too')
  // Staff mobiles and the salon's own receipt telephone are not customer numbers.
  assert.equal(filterResponse('staff:list', admin, [{ phone: '0300-1112223' }])[0].phone, '0300-1112223')
  assert.equal(filterResponse('settings:get', admin, { receiptPhone: '042-1234567' }).receiptPhone, '042-1234567')
})

describe('final fixes through the real router', () => {
  let app
  const ids = {}

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Desk2026safe' }))

    ids.hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.skin = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Skin' })).id
    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: ids.hair, price: '1,500', durationMinutes: 45 })).id
    ids.colour = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Colour', categoryId: ids.hair, price: '4500.50' })).id
    ids.facial = ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: ids.skin, price: '3000' })).id
    ids.old = ok(await app.call(OWNER, 'catalog:createService', { name: 'Retired treatment', categoryId: ids.skin, price: '999' })).id
    const old = ok(await app.call(OWNER, 'catalog:listServices', {})).find((s) => s.id === ids.old)
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.old, name: old.name, categoryId: ids.skin, price: '999', isActive: false }))
    ids.zara = (await addEmployee(app, OWNER, { fullName: 'Zara Stylist', serviceIds: [ids.cut, ids.colour, ids.facial] })).id
    ids.ayesha = ok(await app.call(OWNER, 'customers:create', { fullName: 'Ayesha Malik', phone: PHONE })).id
    ids.sana = ok(await app.call(OWNER, 'customers:create', { fullName: 'Sana Iqbal', phone: '0333-1110000' })).id
    ids.visit = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.cut, staffId: ids.zara }, { serviceId: ids.colour, staffId: ids.zara }] })).id
  })
  after(() => app.cleanup())

  // ------------------------------------------------------------------ 1. phone privacy
  test('Super Admin sees full phone numbers everywhere', async () => {
    assert.equal(ok(await app.call(OWNER, 'customers:get', { id: ids.ayesha })).phone, PHONE)
    assert.equal(ok(await app.call(OWNER, 'customers:search', { query: 'ayesha' })).rows[0].phone, PHONE)
    assert.equal(ok(await app.call(OWNER, 'customers:search', { query: '7654321' })).count, 1, 'owner can search by phone')
    assert.equal(ok(await app.call(OWNER, 'visits:list', { customerId: ids.ayesha })).rows[0].customerPhone, PHONE)
    assert.ok(hasNumber(ok(await app.call(OWNER, 'checkout:outstanding', {}))))
  })

  test('Admin gets names, visits and history — phone numbers only masked', async () => {
    const c = ok(await app.call(ADMIN, 'customers:get', { id: ids.ayesha }))
    assert.equal(c.fullName, 'Ayesha Malik')
    assert.equal(c.phone, MASKED)
    const search = ok(await app.call(ADMIN, 'customers:search', { query: 'ayesha' }))
    assert.equal(search.count, 1)
    assert.equal(search.rows[0].phone, MASKED)
    assert.ok(search.rows[0].lastVisitAt, 'last visit date still shown')
    const history = ok(await app.call(ADMIN, 'customers:history', { id: ids.ayesha }))
    assert.ok(JSON.stringify(history).includes('Haircut'), 'visit history still shown')
    const visits = ok(await app.call(ADMIN, 'visits:list', { customerId: ids.ayesha }))
    assert.equal(visits.count, 1)
    assert.equal(visits.rows[0].customerPhone, MASKED)
    for (const [channel, payload] of [
      ['customers:get', { id: ids.ayesha }],
      ['customers:search', { query: 'a' }],
      ['customers:search', {}],
      ['customers:history', { id: ids.ayesha }],
      ['customers:checkDuplicates', { fullName: 'Ayesha Malik' }],
      ['visits:list', {}],
      ['visits:get', { id: ids.visit }],
      ['checkout:outstanding', {}],
      ['checkout:openBills', { customerId: ids.ayesha }],
      ['dashboard:summary', {}]
    ]) {
      const res = await app.call(ADMIN, channel, payload)
      assert.equal(hasNumber(res), false, `${channel} must not carry the full number`)
    }
  })

  test('Admin searches by phone digits — full, partial, any format — and gets the customer with the number masked', async () => {
    // Two customers with the same name, told apart by their numbers.
    const TWIN = '0300-5550142'
    const twinForms = ['0300-5550142', '03005550142', '3005550142', '5550142']
    ids.twin = ok(await app.call(OWNER, 'customers:create', { fullName: 'Sana Iqbal', phone: TWIN, allowDuplicate: true })).id
    const byName = ok(await app.call(ADMIN, 'customers:search', { query: 'Sana Iqbal' }))
    assert.equal(byName.count, 2, 'name search finds both')
    assert.deepEqual(byName.rows.map((r) => r.phone).sort(), ['••••••••00', '••••••••42'], 'only the last two digits tell them apart')
    for (const q of ['0300-5550142', '03005550142', '+92 300 5550142', '0092 300 555 0142', '92-300-5550142', '300 5550142', '(0300) 555 0142', '5550142', '0142', '555-01']) {
      const res = ok(await app.call(ADMIN, 'customers:search', { query: q }))
      assert.deepEqual(res.rows.map((r) => r.id), [ids.twin], `"${q}" finds exactly the right Sana`)
      assert.equal(res.rows[0].fullName, 'Sana Iqbal')
      assert.equal(res.rows[0].phone, '••••••••42')
      const text = JSON.stringify(res)
      for (const f of twinForms) assert.ok(!text.includes(f), `"${q}": the full number never comes back (${f})`)
    }
    // The other customer's number works the same way.
    for (const q of ['0321-7654321', '03217654321', '+92 321 7654321', '7654321', '4321']) {
      const res = ok(await app.call(ADMIN, 'customers:search', { query: q }))
      assert.deepEqual(res.rows.map((r) => r.id), [ids.ayesha], q)
      assert.equal(hasNumber(res), false, q)
    }
    // Visit history search by phone, masked too.
    const visits = ok(await app.call(ADMIN, 'visits:list', { query: '321 7654321' }))
    assert.equal(visits.count, 1)
    assert.equal(visits.rows[0].customerPhone, MASKED)
    assert.equal(hasNumber(visits), false)
    // The owner's same search returns the full number (unchanged).
    assert.equal(ok(await app.call(OWNER, 'customers:search', { query: '+92 300 5550142' })).rows[0].phone, TWIN)
    // Finding a customer by number gives no further access: profile and history stay masked.
    const profile = await app.call(ADMIN, 'customers:get', { id: ids.twin })
    const history = await app.call(ADMIN, 'customers:history', { id: ids.twin })
    for (const r of [profile, history]) for (const f of twinForms) assert.ok(!JSON.stringify(r).includes(f))
    // Fewer than 3 digits is not a phone search (no list of everyone by a digit or two).
    assert.equal(ok(await app.call(ADMIN, 'customers:search', { query: '42' })).count, 0)
  })

  test('direct IPC attempts by Admin cannot retrieve the full number', async () => {
    // Typing a number in the New customer form still warns about the duplicate, but with the name only.
    const dups = ok(await app.call(ADMIN, 'customers:checkDuplicates', { fullName: 'Someone Else', phone: PHONE }))
    assert.equal(dups.length, 1)
    assert.equal(dups[0].fullName, 'Ayesha Malik')
    assert.equal(dups[0].phone, MASKED)
    // A duplicate refusal carries no number either.
    const refused = err(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Malik' }))
    assert.equal(refused.code, 'DUPLICATE')
    assert.equal(hasNumber(refused), false)
    // Owner-only routes stay refused.
    assert.equal(err(await app.call(ADMIN, 'reports:financial', {})).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'reports:exportCsv', {})).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'analytics:overview', {})).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'customers:delete', { id: ids.ayesha, reason: 'x' })).code, 'FORBIDDEN')
  })

  test('Admin edits never wipe or reveal the stored number; a newly typed number replaces it', async () => {
    const stored = () => app.db.prepare('SELECT phone FROM customers WHERE id = ?').get(ids.ayesha).phone
    // The edit form sends the masked value back, or leaves the field empty.
    ok(await app.call(ADMIN, 'customers:update', { id: ids.ayesha, fullName: 'Ayesha Malik', phone: MASKED, notes: 'Prefers mornings' }))
    assert.equal(stored(), PHONE)
    const res = ok(await app.call(ADMIN, 'customers:update', { id: ids.ayesha, fullName: 'Ayesha Malik', phone: '', notes: 'Prefers evenings' }))
    assert.equal(stored(), PHONE)
    assert.equal(res.phone, MASKED, 'the saved record comes back masked')
    // The owner's edit history shows no phone change for these edits.
    const last = JSON.parse(app.db.prepare("SELECT details FROM audit_log WHERE action = 'customer.update' ORDER BY id DESC").get().details)
    assert.equal('phone' in (last.after ?? {}), false)
    // A real new number replaces the stored one (the owner sees it), and comes back masked to Admin.
    const changed = ok(await app.call(ADMIN, 'customers:update', { id: ids.ayesha, fullName: 'Ayesha Malik', phone: '0345-2223334' }))
    assert.equal(changed.phone, '••••••••34')
    assert.equal(ok(await app.call(OWNER, 'customers:get', { id: ids.ayesha })).phone, '0345-2223334')
    // The owner can always edit the number in full.
    ok(await app.call(OWNER, 'customers:update', { id: ids.ayesha, fullName: 'Ayesha Malik', phone: PHONE }))
    assert.equal(stored(), PHONE)
  })

  // ------------------------------------------------------------------ 2. price list
  test('price list: both roles see every active service with its current price; inactive ones are left out', async () => {
    const owner = ok(await app.call(OWNER, 'catalog:priceList', {}))
    const admin = ok(await app.call(ADMIN, 'catalog:priceList', {}))
    assert.deepEqual(admin, owner, 'Admin sees the same list as the owner')
    assert.deepEqual(
      admin.map((s) => [s.categoryName, s.name, s.priceMinor, s.durationMinutes]),
      [
        ['Hair', 'Hair Colour', 450050, null],
        ['Hair', 'Haircut', 150000, 45],
        ['Skin', 'Facial', 300000, null]
      ]
    )
    assert.ok(!admin.some((s) => s.id === ids.old), 'inactive service not listed')
    for (const s of admin) assert.deepEqual(Object.keys(s).sort(), ['categoryId', 'categoryName', 'durationMinutes', 'id', 'name', 'priceMinor'])
  })

  test('price list equals the billing configuration, and a new price shows at once', async () => {
    const list = ok(await app.call(ADMIN, 'catalog:priceList', {}))
    // Same as the owner's service management list...
    const managed = ok(await app.call(OWNER, 'catalog:listServices', {}))
    for (const s of list) assert.equal(s.priceMinor, managed.find((m) => m.id === s.id).priceMinor, s.name)
    // ...and exactly what the visit created by Admin was billed at.
    const billed = app.db
      .prepare(
        `SELECT vs.service_id, bl.unit_price_minor FROM bill_lines bl JOIN visit_services vs ON vs.id = bl.visit_service_id
          WHERE vs.visit_id = ?`
      )
      .all(ids.visit)
    assert.equal(billed.length, 2)
    for (const b of billed) assert.equal(b.unit_price_minor, list.find((s) => s.id === b.service_id).priceMinor)
    // The owner changes a price: the list follows, and the next bill uses it.
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.facial, name: 'Facial', categoryId: ids.skin, price: '3200', isActive: true }))
    assert.equal(ok(await app.call(ADMIN, 'catalog:priceList', {})).find((s) => s.id === ids.facial).priceMinor, 320000)
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.sana, services: [{ serviceId: ids.facial, staffId: ids.zara }] })).id
    const line = app.db.prepare('SELECT bl.unit_price_minor FROM bill_lines bl JOIN visit_services vs ON vs.id = bl.visit_service_id WHERE vs.visit_id = ?').get(v)
    assert.equal(line.unit_price_minor, 320000)
  })

  test('price list is read-only: Admin still cannot change services or see other money', async () => {
    assert.equal(err(await app.call(ADMIN, 'catalog:updateService', { id: ids.cut, name: 'Haircut', categoryId: ids.hair, price: '1' })).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'catalog:createService', { name: 'X', categoryId: ids.hair, price: '1' })).code, 'FORBIDDEN')
    assert.equal(app.db.prepare('SELECT price_minor FROM services WHERE id = ?').get(ids.cut).price_minor, 150000)
    // The service management list and the visits still carry no prices for Admin.
    assert.ok(ok(await app.call(ADMIN, 'catalog:listServices', {})).every((s) => s.priceMinor === undefined))
    const visit = JSON.stringify(ok(await app.call(ADMIN, 'visits:get', { id: ids.visit })))
    assert.doesNotMatch(visit, /priceMinor|totalMinor|subtotalMinor/)
    // Signed-out windows get nothing.
    assert.equal(err(await app.call(99, 'catalog:priceList', {})).code, 'UNAUTHENTICATED')
  })
})
