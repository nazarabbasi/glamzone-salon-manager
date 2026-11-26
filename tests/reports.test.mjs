/**
 * Financial reports against a scenario whose figures are worked out by hand.
 *
 * Today (Pakistan date):
 *   Visit A  Haircut 1500 (Hina) + Facial 3000 (Zara), 10% owner discount -> 4050
 *   Visit B  Haircut 1500 (Hina)                                          -> 1500
 *   Sale     2 x Shampoo @ 1250                                           -> 2500  (COGS 2 x 700 = 1400)
 *   Sale     1 x Shampoo, voided                                          -> excluded
 *   Colour   1 used in salon (supplies 500), 1 damaged (loss 500)
 *   Expenses Rent 20000 + Electricity 5000 (+ a deleted one and an old one, excluded)
 *   Payments A: cash 3000 + card 1050; sale: online 1000; B: cash 500 then voided
 *
 *   Revenue 8050 = services 5550 + retail 2500; discounts 450
 *   Gross profit = 8050 − 1400 − 500 = 6150
 *   Net profit   = 6150 − 25000 − 500 = −19350
 *   Received     = 3000 + 1050 + 1000 = 5050
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee, setupOwnerCall } from './helpers.mjs'
import { localDate, addDays, monthStart } from '../src/main/lib/localTime.js'
import { reportCsv } from '../src/main/services/reports.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => {
  assert.equal(res.ok, false, 'expected an error')
  return res.error
}

describe('financial reports', () => {
  let app
  const ids = {}
  const today = localDate()
  before(async () => {
    app = await createTestApp()
    const call = async (who, ch, p) => ok(await app.call(who, ch, p))
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    await call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' })
    await call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' })
    const scat = (await call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    const cut = (await call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: scat, price: '1500' })).id
    const facial = (await call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: scat, price: '3000' })).id
    const hina = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
    const zara = (await addEmployee(app, OWNER, { fullName: 'Zara' })).id
    const pcat = (await call(OWNER, 'inventory:createCategory', { name: 'Care' })).id
    const shampoo = (await call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: pcat, unit: 'bottle', minStock: '0', isRetail: true, retailPrice: '1250' })).id
    const colour = (await call(OWNER, 'inventory:createProduct', { name: 'Colour', categoryId: pcat, unit: 'tube', minStock: '0' })).id
    await call(OWNER, 'stock:receive', { items: [{ productId: shampoo, quantity: '10', lineCost: '7000' }, { productId: colour, quantity: '5', lineCost: '2500' }] })
    const ayesha = (await call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
    const maria = (await call(ADMIN, 'customers:create', { fullName: 'Maria Siddiqui' })).id

    const vA = await call(ADMIN, 'visits:create', { customerId: ayesha, services: [{ serviceId: cut, staffId: hina }, { serviceId: facial, staffId: zara }] })
    const vB = await call(ADMIN, 'visits:create', { customerId: maria, services: [{ serviceId: cut, staffId: hina }] })
    const billA = app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(vA.id).id
    const billB = app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(vB.id).id
    await call(OWNER, 'discounts:apply', { billId: billA, type: 'percent', value: '10', reason: 'Loyal' })
    const sale = (await call(ADMIN, 'sales:create', { customerId: ayesha, items: [{ productId: shampoo, quantity: '2' }] })).sale.id
    const voided = (await call(ADMIN, 'sales:create', { items: [{ productId: shampoo, quantity: '1' }] })).sale.id
    await call(OWNER, 'sales:void', { id: voided, reason: 'Wrong item' })
    await call(ADMIN, 'stock:adjust', { productId: colour, mode: 'remove', quantity: '1', reasonCode: 'salon_use', note: 'Used for colouring' })
    await call(ADMIN, 'stock:adjust', { productId: colour, mode: 'remove', quantity: '1', reasonCode: 'damaged', note: 'Dropped' })

    const cat = (n) => app.db.prepare('SELECT id FROM expense_categories WHERE name = ?').get(n).id
    await call(OWNER, 'expenses:create', { categoryId: cat('Rent'), amount: '20000', date: today, description: 'Rent' })
    await call(OWNER, 'expenses:create', { categoryId: cat('Electricity'), amount: '5000', date: today, description: 'Bill' })
    const dup = (await call(OWNER, 'expenses:create', { categoryId: cat('Rent'), amount: '999', date: today, description: 'Duplicate' })).id
    await call(OWNER, 'expenses:delete', { id: dup, reason: 'Duplicate' })
    await call(OWNER, 'expenses:create', { categoryId: cat('Rent'), amount: '20000', date: addDays(today, -40), description: 'Old rent' })

    await call(ADMIN, 'checkout:collect', { billIds: [billA], tenders: [{ method: 'cash', amount: '3000' }, { method: 'card', amount: '1050' }] })
    await call(ADMIN, 'checkout:collect', { billIds: [sale], tenders: [{ method: 'online', amount: '1000' }] })
    const wrong = await call(ADMIN, 'checkout:collect', { billIds: [billB], tenders: [{ method: 'cash', amount: '500' }] })
    const wrongId = app.db.prepare('SELECT id FROM payment_receipts WHERE receipt_no = ?').get(wrong.receiptNo).id
    await call(OWNER, 'payments:void', { id: wrongId, reason: 'Not received' })
    Object.assign(ids, { shampoo, colour, billB })
  })
  after(() => app.cleanup())

  test('profit and loss for today matches the hand calculation', async () => {
    const r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    assert.equal(r.provisional, false)
    assert.deepEqual(r.summary, {
      grossSalesMinor: 850000,
      discountsMinor: 45000,
      serviceRevenueMinor: 555000,
      retailRevenueMinor: 250000,
      revenueMinor: 805000,
      taxMinor: 0,
      cogsMinor: 140000,
      suppliesMinor: 50000,
      grossProfitMinor: 615000,
      expensesMinor: 2500000,
      lossesMinor: 50000,
      netProfitMinor: -1935000,
      billCount: 3,
      visitBillCount: 2,
      retailBillCount: 1,
      collectedMinor: 505000
    })
  })

  test('money received by payment method excludes voided collections', async () => {
    const r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    assert.deepEqual(r.collections.byMethod, { cash: 300000, card: 105000, online: 100000 })
    assert.equal(r.collections.receiptCount, 2)
    assert.equal(r.collections.voidedCount, 1)
  })

  test('service, staff, retail, expense and inventory breakdowns', async () => {
    const r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    // Visit A's 10% discount is shared across its lines: 1350 + 2700.
    assert.deepEqual(r.services.map((s) => [s.serviceName, s.count, s.revenueMinor]), [['Haircut', 2, 285000], ['Facial', 1, 270000]])
    assert.deepEqual(r.staff.map((s) => [s.staffName, s.services, s.customers, s.revenueMinor]), [['Hina', 2, 2, 285000], ['Zara', 1, 1, 270000]])
    assert.deepEqual(r.retail.map((x) => [x.productName, x.quantityMilli, x.revenueMinor, x.cogsMinor, x.marginMinor]), [['Shampoo', 2000, 250000, 140000, 110000]])
    assert.deepEqual(r.expenses.byCategory, [{ name: 'Rent', amountMinor: 2000000 }, { name: 'Electricity', amountMinor: 500000 }])
    assert.equal(r.inventory.purchasesMinor, 950000, 'purchases are spending, not a profit item')
    assert.equal(r.inventory.stockValueMinor, 8 * 70000 + 3 * 50000)
    assert.deepEqual(r.inventory.lossesByReason, [{ code: 'damaged', label: 'Damaged', amountMinor: 50000 }])
    assert.deepEqual(r.inventory.suppliesByProduct.map((x) => [x.productName, x.amountMinor]), [['Colour', 50000]])
    // Accounting identity: purchases = stock value + everything that left stock at cost.
    const i = r.inventory
    assert.equal(i.purchasesMinor, i.stockValueMinor + i.retailCogsMinor + i.suppliesMinor + i.lossesMinor + i.supplierReturnsMinor)
  })

  test('a period without activity is all zeros; previous-month expenses are separated', async () => {
    const yesterday = addDays(today, -1)
    const r = ok(await app.call(OWNER, 'reports:financial', { from: addDays(today, -30), to: yesterday }))
    assert.equal(r.summary.revenueMinor, 0)
    assert.equal(r.summary.collectedMinor, 0)
    const wide = ok(await app.call(OWNER, 'reports:financial', { from: addDays(today, -60), to: today }))
    assert.equal(wide.summary.expensesMinor, 2500000 + 2000000)
    assert.equal(wide.period.grain, 'week')
    assert.equal(wide.series.reduce((s, x) => s + x.revenueMinor, 0), 805000)
    assert.equal(wide.series.reduce((s, x) => s + x.expensesMinor, 0), 4500000)
  })

  test('day / week / month buckets add up to the totals', async () => {
    for (const grain of ['day', 'week', 'month']) {
      const r = ok(await app.call(OWNER, 'reports:financial', { from: monthStart(today), to: today, grain }))
      const sum = (k) => r.series.reduce((s, x) => s + x[k], 0)
      assert.equal(sum('revenueMinor'), r.summary.revenueMinor, grain)
      assert.equal(sum('collectedMinor'), r.summary.collectedMinor, grain)
      assert.equal(sum('netProfitMinor'), r.summary.netProfitMinor, grain)
    }
    assert.match(err(await app.call(OWNER, 'reports:financial', { from: today, to: addDays(today, -1) })).message, /before the start/)
    assert.equal(err(await app.call(OWNER, 'reports:financial', { from: today, to: today, grain: 'year' })).code, 'VALIDATION')
  })

  test('missing purchase costs make the report provisional until entered', async () => {
    const rid = ok(await app.call(ADMIN, 'stock:receive', { items: [{ productId: ids.shampoo, quantity: '5' }] })).receiptId
    ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '9' }] }))
    let r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    assert.equal(r.provisional, true)
    assert.equal(r.uncostedReceiptLines, 1)
    const item = ok(await app.call(OWNER, 'stock:listReceipts', { costsPending: true })).rows[0].items[0]
    ok(await app.call(OWNER, 'stock:setReceiptCosts', { receiptId: rid, items: [{ itemId: item.id, lineCost: '4000' }] }))
    r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    assert.equal(r.provisional, false)
    // 8 @ 700 + 5 @ 800 = 9600 for 13; selling 9 -> round(9600 x 9/13) = 6646.15
    assert.equal(r.summary.cogsMinor, 140000 + 664615)
  })

  test('owner dashboard figures', async () => {
    const d = ok(await app.call(OWNER, 'finance:dashboard', {}))
    assert.equal(d.today.date, today)
    assert.ok(d.today.revenueMinor >= 805000)
    assert.equal(d.today.collectedMinor, 505000)
    assert.ok(typeof d.month.netProfitMinor === 'number')
  })

  test('CSV export goes through the save dialog, is audited, and neutralises formulas', async () => {
    const res = ok(await app.call(OWNER, 'reports:exportCsv', { from: today, to: today, section: 'summary' }))
    assert.equal(res.saved, true)
    const file = app.savedFiles.at(-1)
    assert.match(file.defaultName, /^glamzone-summary-\d{4}-\d{2}-\d{2}-to-/)
    assert.match(file.content, /Net profit,-\d+\.\d{2}/)
    assert.match(file.content, /"Revenue \(after discounts, excl\. tax\)",\d+\.00/)
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'report.export'").get().n, 1)
    assert.equal(err(await app.call(OWNER, 'reports:exportCsv', { from: today, to: today, section: 'everything' })).code, 'VALIDATION')

    const fake = { period: { from: today, to: today }, services: [{ serviceName: '=HYPERLINK("x")', categoryName: 'A, B', count: 1, revenueMinor: 100 }] }
    const csv = reportCsv(fake, 'services')
    assert.match(csv, /"'=HYPERLINK\(""x""\)","A, B",1,1\.00/)
  })

  test('Admin cannot reach any report', async () => {
    for (const [ch, p] of [['reports:financial', { from: today, to: today }], ['reports:exportCsv', { from: today, to: today, section: 'summary' }], ['finance:dashboard', {}]]) {
      assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
    }
  })
})
