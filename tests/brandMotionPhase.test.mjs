/**
 * Brand, motion & Visualise iteration (2026-11). PREPARED for the final testing phase — not yet run.
 *
 *  - Visualise is Super Admin only: analytics.view is not an Admin permission, it is a financial
 *    permission, and every analytics route refuses an Admin.
 *  - Visualise figures match the records (revenue = Finance & Reports revenue for the same period;
 *    money received = sum of valid payments); a payment-method filter narrows money received.
 *  - Drill-down returns the records behind a segment (cash payments only for "cash").
 *  - Live updates: changing requests map to data domains; reads do not.
 *  - Receipts: text header without artwork (tests), fixed-size logo with it, owner can switch it off.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasPermission, FINANCIAL_PERMISSIONS, permissionsFor, P } from '../src/main/security/permissions.js'
import { changedDomains } from '../src/main/ipc/dataEvents.js'
import { setBrandAssets } from '../src/main/services/branding.js'
import { renderReceiptHtml, sampleReceipt, receiptHeader } from '../src/main/services/receipts.js'
import { analyticsOverview, analyticsRecords, parseFilters } from '../src/main/services/analytics.js'
import { financialReport } from '../src/main/services/reports.js'
import { localDate } from '../src/main/lib/localTime.js'
import { createTestApp, ok, createAdminAccount, addEmployee, setupOwnerCall } from './helpers.mjs'

const OWNER = 1
const ADMIN = 2

async function salon() {
  const app = await createTestApp()
  ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
  await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
  ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
  ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
  const scat = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
  const svc = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: scat, price: '1500' })).id
  const staff = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
  const c1 = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan', phone: '0300-1234567' })).id
  const c2 = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Sarah Ahmed', phone: '0300-7654321' })).id
  for (const [c, method] of [[c1, 'cash'], [c2, 'card']]) {
    ok(await app.call(ADMIN, 'visits:create', { customerId: c, services: [{ serviceId: svc, staffId: staff }] }))
    const bills = ok(await app.call(ADMIN, 'checkout:openBills', { customerId: c }))
    ok(await app.call(ADMIN, 'checkout:collect', { billIds: bills.map((b) => b.id), tenders: [{ method, amount: '1500', ...(method === 'card' ? { reference: '1234' } : {}) }] }))
  }
  const today = localDate()
  return { app, today, staff, svc }
}

test('analytics.view: Super Admin only, and counted as a financial permission', () => {
  assert.equal(hasPermission('super_admin', P.ANALYTICS_VIEW), true)
  assert.equal(hasPermission('admin', P.ANALYTICS_VIEW), false)
  assert.ok(FINANCIAL_PERMISSIONS.includes(P.ANALYTICS_VIEW))
  assert.ok(!permissionsFor('admin').includes('analytics.view'))
})

test('every analytics route refuses an Admin', async () => {
  const { app, today } = await salon()
  for (const ch of ['analytics:overview', 'analytics:overviewQuiet', 'analytics:records', 'analytics:options']) {
    const r = await app.call(ADMIN, ch, { from: today, to: today, kind: 'payments' })
    assert.equal(r.ok, false, ch)
    assert.equal(r.error.code, 'FORBIDDEN', ch)
  }
  assert.equal((await app.call(OWNER, 'analytics:overview', { from: today, to: today })).ok, true)
})

test('Visualise revenue and money received match Finance & Reports for the same period', async () => {
  const { app, today } = await salon()
  const v = analyticsOverview(app.db, { from: today, to: today })
  const f = financialReport(app.db, { from: today, to: today })
  assert.equal(v.kpis.revenueMinor, f.summary.serviceRevenueMinor + f.summary.retailRevenueMinor)
  assert.equal(v.kpis.revenueMinor, 300000)
  assert.equal(v.kpis.receivedMinor, 300000)
  assert.equal(v.kpis.visits, 2)
  assert.equal(v.kpis.newCustomers, 2)
  assert.deepEqual(v.revenue.byMethod.map((m) => [m.key, m.amountMinor]), [['cash', 150000], ['card', 150000], ['online', 0]])
  const cash = analyticsOverview(app.db, { from: today, to: today, filters: { method: 'cash' } })
  assert.equal(cash.kpis.receivedMinor, 150000)
  assert.equal(v.compare, null) // no comparison chosen: none invented
  assert.equal(v.compareSeries, null)
})

test('drill-down: cash payments only', async () => {
  const { app, today } = await salon()
  const r = analyticsRecords(app.db, { kind: 'payments', key: 'cash', from: today, to: today })
  assert.equal(r.rows.length, 1)
  assert.ok(r.rows.every((x) => x.method === 'cash'))
})

test('filters are validated', () => {
  assert.throws(() => parseFilters({ method: 'cheque' }))
  assert.throws(() => parseFilters({ staffId: 'x' }))
  assert.throws(() => parseFilters({ somethingElse: 1 }))
  assert.deepEqual(parseFilters({}), { staffId: null, serviceId: null, productId: null, productCategoryId: null, customerId: null, method: null })
})

test('live-update domains: changes only, never reads', () => {
  assert.deepEqual(changedDomains('checkout:collect'), ['payments', 'bills'])
  assert.deepEqual(changedDomains('attendance:punch'), ['attendance'])
  assert.deepEqual(changedDomains('stock:receive'), ['stock'])
  for (const read of ['analytics:overview', 'payments:list', 'visits:list', 'attendance:status', 'inventory:listProducts']) assert.deepEqual(changedDomains(read), [])
})

test('receipt logo: text header without artwork; fixed-size logo with it; owner can switch it off', async () => {
  const { app } = await salon()
  setBrandAssets({ receiptLogo: null })
  let html = renderReceiptHtml(sampleReceipt(receiptHeader(app.db)))
  assert.ok(!html.includes('<img'))
  assert.ok(html.includes('GLAMZONE SALON'))
  setBrandAssets({ receiptLogo: 'data:image/png;base64,iVBORw0KGgo=' })
  html = renderReceiptHtml(sampleReceipt(receiptHeader(app.db)))
  assert.match(html, /<img class="logo" src="data:image\/png;base64,/)
  assert.match(html, /\.logo \{ display: block; width: 44mm; height: 16\.19mm;/)
  assert.ok(html.includes('img-src data:'))
  ok(await app.call(OWNER, 'settings:update', { receiptShowLogo: false }))
  html = renderReceiptHtml(sampleReceipt(receiptHeader(app.db)))
  assert.ok(!html.includes('<img'))
  setBrandAssets({ receiptLogo: null })
})
