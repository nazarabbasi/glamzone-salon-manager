/**
 * The central financial-privacy guarantee.
 *
 * With realistic data in every module, call EVERY route an Admin can access and scan the
 * full response for any money-like field. The only permitted exception is the checkout
 * amount of a retail sale being created (Phase 5 decision), at exactly one path.
 * A new Admin-accessible route that is not exercised here makes this test fail.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { hasPermission, ROLES } from '../src/main/security/permissions.js'
import { PUBLIC, AUTHENTICATED } from '../src/main/ipc/router.js'
import { simSample } from './fingerprintSim.mjs'

const OWNER = 1
const ADMIN = 2
const MONEY_KEY = /price|amount|total|cost|subtotal|tax|discount|paid|payment|balance|minor|bill|revenue|profit|valu/i

/**
 * The ONLY money fields an Admin may ever receive: route -> allowed JSON paths.
 * All of them describe the checkout in progress, never history:
 *   sales:create / visits:create  amount due for the sale / visit just created
 *   checkout:quote                amount due for the open bills selected right now (audited)
 *   checkout:collect              outcome of the collection just made
 *   dashboard:myDay               the Admin's OWN collections today, by method (owner decision
 *                                 2026-11-26) — never anyone else's, never bills or revenue
 */
const ALLOWED = {
  'sales:create': ['$.data.checkout', '$.data.checkout.amountDueMinor'],
  'visits:create': ['$.data.checkout', '$.data.checkout.amountDueMinor'],
  'checkout:quote': ['$.data.amountDueMinor'],
  'checkout:collect': ['$.data.collectedMinor', '$.data.remainingMinor', '$.data.changeMinor'],
  'dashboard:myDay': ['$.data.collections.totalMinor', '$.data.collections.cashMinor', '$.data.collections.cardMinor', '$.data.collections.onlineMinor']
}

function moneyPaths(value, path = '$', out = []) {
  if (Array.isArray(value)) value.forEach((v, i) => moneyPaths(v, `${path}[${i}]`, out))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const p = `${path}.${k}`
      if (MONEY_KEY.test(k)) out.push(p)
      moneyPaths(v, p, out)
    }
  }
  return out
}

test('Admin never receives financial data from any route (except the checkout amount)', async () => {
  const app = await createTestApp()
  try {
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))

    // Realistic data everywhere (created by the owner so prices and costs exist).
    const scat = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    const svc = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: scat, price: '1500' })).id
    const staff = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
    const pcat = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Care' })).id
    const prod = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: pcat, unit: 'bottle', minStock: '2', isRetail: true, retailPrice: '1250', defaultCost: '700' })).id
    ok(await app.call(OWNER, 'stock:receive', { supplierName: 'Supplier A', items: [{ productId: prod, quantity: '10', lineCost: '7000' }] }))
    const gel = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Hair Gel', categoryId: pcat, trackingType: 'container', unit: 'bottle', barcode: '8964000123457', minStock: '2', isRetail: true, retailPrice: '900', defaultCost: '500' })).id
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: gel, quantity: '6', lineCost: '3000' }] }))
    const customer = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan', phone: '0300-1234567' })).id
    const visit = ok(await app.call(ADMIN, 'visits:create', { customerId: customer, services: [{ serviceId: svc, staffId: staff }], products: [{ productId: prod, quantity: '1' }] })).id
    const ownerSale = ok(await app.call(OWNER, 'sales:create', { customerId: customer, items: [{ productId: prod, quantity: '1' }] })).sale.id
    // Give the Admin a discount limit so the discount routes are exercised on the success path too.
    const adminId = app.db.prepare("SELECT id FROM users WHERE username = 'frontdesk'").get().id
    ok(await app.call(OWNER, 'users:update', { id: adminId, displayName: 'Front Desk', staffId: null, discountLimit: '10' }))
    const visitBill = app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(visit).id
    const day = { dayStart: new Date(Date.now() - 864e5).toISOString(), dayEnd: new Date(Date.now() + 864e5).toISOString() }

    ok(await app.call(OWNER, 'settings:update', { receiptPrinterName: 'POS-80 Thermal' }))
    // Fingerprint attendance on, with one enrolled finger, so the punch route is exercised on its success path.
    ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
    ok(await app.call(OWNER, 'fingerprints:recordConsent', { staffId: staff }))
    ok(await app.call(OWNER, 'fingerprints:enrolStart', { staffId: staff, finger: 'right_index' }))
    for (let i = 0; i < 4; i++) ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('privacy-staff-ri') }))
    const calls = [
      // Attendance: punching (public), status, reader events, and the Admin's "today" list.
      ['attendance:status', {}],
      ['attendance:punch', { sample: simSample('privacy-staff-ri') }],
      ['attendance:punch', { sample: simSample('not-enrolled-finger') }],
      ['attendance:readerEvent', { event: 'connected' }],
      ['attendance:today', {}],
      ['app:getInfo'], ['auth:me'], ['auth:getSetupState'], ['auth:activity'], ['auth:sessionStatus'],
      ['staff:list', { includeInactive: true }],
      ['catalog:listCategories', { includeInactive: true }],
      ['catalog:listServices', { includeInactive: true }],
      ['customers:search', {}],
      ['customers:get', { id: customer }],
      ['customers:checkDuplicates', { fullName: 'Ayesha Khan' }],
      ['customers:create', { fullName: 'Ayesha Khan' }], // DUPLICATE error with details
      ['customers:update', { id: customer, fullName: 'Ayesha Khan', phone: '0300-1234567', notes: 'VIP' }],
      ['visits:list', {}],
      ['visits:get', { id: visit }],
      ['visits:create', { customerId: customer, services: [{ serviceId: svc, staffId: staff }], products: [{ productId: prod, quantity: '1' }] }],
      ['visits:correct', { id: visit, reason: 'Leak check', customerId: customer, notes: 'n', services: [{ serviceId: svc, staffId: staff }] }],
      ['dashboard:summary', day],
      ['inventory:meta'],
      ['inventory:listCategories', { includeInactive: true }],
      ['inventory:listProducts', { status: 'all' }],
      ['inventory:getProduct', { id: prod }],
      ['inventory:summary'],
      ['stock:receive', { supplierName: 'Supplier A', items: [{ productId: prod, quantity: '1' }] }],
      ['stock:adjust', { productId: prod, mode: 'remove', quantity: '1', reasonCode: 'damaged', note: 'Leak check' }],
      ['stock:use', { productId: gel, action: 'open', quantity: '2' }],
      ['stock:use', { productId: gel, action: 'empty', quantity: '1' }],
      ['stock:use', { productId: prod, action: 'used', quantity: '1' }],
      ['stock:adjust', { productId: gel, state: 'in_use', mode: 'remove', quantity: '1', reasonCode: 'lost', note: 'Leak check' }],
      ['inventory:lookupCode', { code: '8964000123457' }],
      ['inventory:lookupCode', { code: 'no-such-code' }],
      ['inventory:getProduct', { id: gel }],
      ['stock:movements', {}],
      ['stock:movementUsers'],
      ['stock:supplierSuggestions', { query: '' }],
      ['sales:create', { customerId: customer, items: [{ productId: prod, quantity: '1' }] }],
      ['sales:list', {}],
      ['sales:get', { id: ownerSale }],
      // Checkout: open bills carry no amounts; quote/collect only the current checkout.
      ['checkout:openBills', { customerId: customer }],
      ['checkout:openBills', { walkIn: true }],
      // Customer history: services, staff, products and statuses — no prices, amounts or receipts.
      ['customers:history', { id: customer }],
      // Dashboard outstanding list: customers, dates, items and statuses — never amounts for Admin.
      ['checkout:outstanding', {}],
      // Global barcode scanner: name, codes and quantities only.
      ['scan:status', {}],
      // Service price list (owner decision 2026-11-23): the current service prices, nothing else.
      ['catalog:priceList', {}],
      ['scan:identify', { code: '8964000123457' }],
      ['scan:identify', { code: 'no-such-code' }],
      ['checkout:quote', { billIds: [ownerSale] }],
      ['checkout:collect', { billIds: [ownerSale], tenders: [{ method: 'cash', amount: '100' }], cashReceived: '500' }],
      ['dashboard:myDay', {}], // after the Admin's own collection above
      ['receipts:print', { receiptId: 1 }], // the collection just made (printer set below) — response carries no amounts
      ['checkout:openBills', { customerId: customer }], // after a partial payment
      ['checkout:quote', { billIds: [ownerSale] }],
      ['discounts:allowance', {}],
      ['discounts:apply', { billId: visitBill, type: 'percent', value: '5', reason: 'Leak check' }],
      ['discounts:apply', { billId: visitBill, type: 'percent', value: '50', reason: 'Over limit' }], // refused
      ['discounts:apply', { billId: visitBill, type: 'fixed', value: '100', reason: 'Fixed' }] // refused
    ]
    for (const [channel, payload] of calls) {
      const res = await app.call(ADMIN, channel, payload)
      const allowed = new Set(ALLOWED[channel] ?? [])
      // The price list may carry each service's catalogue price (priceMinor) and no other money field.
      const priceListPrice = (p) => channel === 'catalog:priceList' && /^\$\.data\[\d+\]\.priceMinor$/.test(p)
      // "My day" visits carry the bill's payment status as a word (paid / partial / unpaid), never an amount.
      const visitPayStatus = (p) => channel === 'dashboard:myDay' && /^\$\.data\.visits\[\d+\]\.paymentStatus$/.test(p)
      const leaked = moneyPaths(res).filter((p) => !allowed.has(p) && !priceListPrice(p) && !visitPayStatus(p))
      assert.deepEqual(leaked, [], `${channel} leaked: ${leaked.join(', ')}`)
      // Customer phone privacy (2026-11-23): the customer's number never reaches Admin from any route,
      // in any format (the stored "0300-1234567", digits only, or the national form).
      const text = JSON.stringify(res)
      for (const form of ['0300-1234567', '03001234567', '3001234567', '1234567']) assert.ok(!text.includes(form), `${channel} leaked the customer phone (${form})`)
    }

    // The exception is present exactly where intended...
    const sale = await app.call(ADMIN, 'sales:create', { items: [{ productId: prod, quantity: '1' }] })
    assert.equal(sale.ok, true)
    assert.deepEqual(Object.keys(sale.data.checkout), ['amountDueMinor'])
    assert.equal(sale.data.checkout.amountDueMinor, 125000)
    assert.deepEqual(moneyPaths(sale.data.sale), [], 'the sale itself carries no prices')

    // Every Admin-accessible route must be exercised above; plumbing routes are listed explicitly.
    const plumbing = new Set([
      'auth:setupOwner', 'auth:login', 'auth:logout', 'auth:changePassword', 'auth:recoverOwner',
      // first-run setup and email password reset (no financial data; tested in emailRecovery.test.mjs)
      'auth:mailStatus', 'auth:setupMailAccount', 'auth:setupStart', 'auth:requestPasswordReset', 'auth:resetPassword', 'auth:takeResetLink'
    ])
    const covered = new Set(calls.map((c) => c[0]))
    const adminRoutes = app.router
      .describe()
      .filter((r) => r.access === PUBLIC || r.access === AUTHENTICATED || hasPermission(ROLES.ADMIN, r.access))
    const uncovered = adminRoutes.filter((r) => !covered.has(r.channel) && !plumbing.has(r.channel)).map((r) => r.channel)
    assert.deepEqual(uncovered, [], 'new Admin-accessible routes must be added to this test')
  } finally {
    app.cleanup()
  }
})
