/**
 * Bug-fixing phase: dashboard outstanding bills, global barcode scanner routes, employee stock
 * receiving, and thermal receipt page geometry. (Employee discount limits: discounts.test.mjs.)
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee, setupOwnerCall } from './helpers.mjs'
import { receiptPageMicrons, receiptLayoutWidthPx, renderReceiptHtml, sampleReceipt, RECEIPT_DEFAULTS, PRINT_PAGE } from '../src/main/services/receipts.js'

const OWNER = 1
const ADMIN = 2
const NOBODY = 77 // a window where nobody has signed in (the sign-in screen)
const err = (res) => {
  assert.equal(res.ok, false, `expected an error, got ${JSON.stringify(res)}`)
  return res.error
}
const MONEY_KEYS = ['totalMinor', 'paidMinor', 'dueMinor', 'discountMinor', 'totalDueMinor', 'retailPriceMinor', 'defaultCostMinor', 'stockValueMinor', 'avgUnitCostMinor']
/** Fails if any money field appears anywhere in a response. */
function assertNoMoney(value, where) {
  const json = JSON.stringify(value)
  for (const k of MONEY_KEYS) assert.ok(!json.includes(`"${k}"`), `${where}: must not contain ${k}`)
}

describe('bug-fix phase', () => {
  let app
  const ids = {}
  const visit = async (customerId, services, products = []) => {
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId, services: services.map((serviceId) => ({ serviceId, staffId: ids.hira })), products }))
    return app.db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(v.id).id
  }
  const outstanding = async (who) => ok(await app.call(who, 'checkout:outstanding', {}))

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    ids.admin = (await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })).id
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' })).id
    ids.colour = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Coloring', categoryId: hair, price: '6000' })).id
    ids.hira = (await addEmployee(app, OWNER, { fullName: 'Hira' })).id
    const styling = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Styling' })).id
    const disposables = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Disposables' })).id
    ids.gel = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Hair Gel', categoryId: styling, trackingType: 'container', unit: 'bottle', barcode: '8964000123457', isRetail: true, retailPrice: '900' })).id
    ids.gloves = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Gloves', categoryId: disposables, trackingType: 'pieces', unit: 'pair', barcode: '5012345678900' })).id
    ids.wax = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Wax', categoryId: disposables, trackingType: 'measured', unit: 'g', barcode: '4006381333931' })).id
    ids.shampoo = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: styling, trackingType: 'pieces', unit: 'bottle', isRetail: true, retailPrice: '1250', barcode: '7622210449283' })).id
    ok(await app.call(OWNER, 'stock:receive', {
      items: [
        { productId: ids.gel, quantity: '6', lineCost: '3000' },
        { productId: ids.gloves, quantity: '20', lineCost: '2000' },
        { productId: ids.wax, quantity: '1000', lineCost: '1500' },
        { productId: ids.shampoo, quantity: '10', lineCost: '7000' }
      ]
    }))
    ids.sarah = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Sarah Ahmed', phone: '0300-1234567' })).id
    ids.ayesha = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
    ids.maria = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Maria Iqbal' })).id
  })
  after(() => app.cleanup())

  // ------------------------------------------------------------------ 1. outstanding bills
  describe('dashboard outstanding payments', () => {
    test('nothing outstanding at first', async () => {
      const o = await outstanding(OWNER)
      assert.deepEqual(o.entries, [])
      assert.equal(o.totalDueMinor, 0)
      assert.deepEqual(o.counts, { open: 0, customers: 0 })
    })

    test('unpaid and partly paid bills from several customers: one entry per bill, with services, products, amounts (owner)', async () => {
      ids.b1 = await visit(ids.sarah, [ids.cut, ids.colour], [{ productId: ids.shampoo, quantity: '2' }]) // 7,500 services
      ids.b1products = app.db.prepare('SELECT id FROM bills WHERE linked_visit_id = (SELECT visit_id FROM bills WHERE id = ?)').get(ids.b1)?.id ?? null
      ids.b2 = await visit(ids.ayesha, [ids.cut]) // 1,500
      ids.b3 = await visit(ids.maria, [ids.colour]) // 6,000
      // Ayesha pays part of her bill: partial.
      ok(await app.call(ADMIN, 'checkout:collect', { billIds: [ids.b2], tenders: [{ method: 'cash', amount: '500' }] }))

      const o = await outstanding(OWNER)
      const byId = new Map(o.entries.map((b) => [b.id, b]))
      assert.equal(new Set(o.entries.map((b) => b.id)).size, o.entries.length, 'no duplicate entries for a bill')
      const s = byId.get(ids.b1)
      assert.equal(s.customerName, 'Sarah Ahmed')
      assert.equal(s.phone, '0300-1234567')
      assert.deepEqual(s.services, ['Haircut', 'Hair Coloring'])
      assert.equal(s.status, 'unpaid')
      assert.deepEqual([s.totalMinor, s.paidMinor, s.dueMinor], [750000, 0, 750000])
      assert.match(s.at, /^\d{4}-\d{2}-\d{2}T/)
      // Products bought in the visit (their own bill, or on the same bill).
      const productEntry = ids.b1products ? byId.get(ids.b1products) : s
      assert.deepEqual(productEntry.products.map((p) => [p.name, p.quantityMilli]), [['Shampoo', 2000]])
      const a = byId.get(ids.b2)
      assert.equal(a.status, 'partial')
      assert.deepEqual([a.totalMinor, a.paidMinor, a.dueMinor], [150000, 50000, 100000])
      const expectedTotal = [...byId.values()].reduce((t, b) => t + b.dueMinor, 0)
      assert.equal(o.totalDueMinor, expectedTotal)
      assert.equal(o.totalDueMinor, 750000 + (ids.b1products ? 250000 : 0) + 100000 + 600000)
      assert.equal(o.counts.customers, 3)
      assert.equal(o.entries.filter((b) => b.status === 'partial').length, 1)
      // Oldest first.
      assert.deepEqual(o.entries.map((b) => b.at), [...o.entries.map((b) => b.at)].sort())
    })

    test('Admin sees the same bills and statuses, without any amount', async () => {
      const own = await outstanding(OWNER)
      const adm = await outstanding(ADMIN)
      assertNoMoney(adm, 'Admin outstanding list')
      assert.deepEqual(adm.entries.map((b) => [b.id, b.customerName, b.status, b.services.join()]), own.entries.map((b) => [b.id, b.customerName, b.status, b.services.join()]))
      assert.deepEqual(adm.counts, own.counts)
      // Signed-out windows get nothing.
      assert.equal(err(await app.call(NOBODY, 'checkout:outstanding', {})).code, 'UNAUTHENTICATED')
    })

    test('split payment on a partly paid bill keeps it listed until the balance reaches zero; then it disappears', async () => {
      ok(await app.call(ADMIN, 'checkout:collect', { billIds: [ids.b3], tenders: [{ method: 'card', amount: '2000', reference: '1111' }, { method: 'online', amount: '1000' }] }))
      let e = (await outstanding(OWNER)).entries.find((b) => b.id === ids.b3)
      assert.deepEqual([e.status, e.paidMinor, e.dueMinor], ['partial', 300000, 300000])
      // Settle the rest with cash + card + online.
      ok(await app.call(ADMIN, 'checkout:collect', { billIds: [ids.b3], tenders: [{ method: 'cash', amount: '1000' }, { method: 'card', amount: '1000' }, { method: 'online', amount: '1000' }] }))
      const o = await outstanding(OWNER)
      assert.equal(o.entries.find((b) => b.id === ids.b3), undefined, 'fully paid bill removed')
      assert.equal(o.counts.customers, 2)
      // Payment history and reports keep every collection.
      const hist = ok(await app.call(OWNER, 'payments:list', { customerId: ids.maria }))
      assert.equal(hist.count, 2)
      assert.equal(hist.validAmountMinor, 600000)
    })

    test('void bills are never counted; a voided payment brings the balance back', async () => {
      const vb = await visit(ids.maria, [ids.cut])
      assert.ok((await outstanding(OWNER)).entries.some((b) => b.id === vb))
      const visitId = app.db.prepare('SELECT visit_id FROM bills WHERE id = ?').get(vb).visit_id
      ok(await app.call(OWNER, 'visits:cancel', { id: visitId, reason: 'Entered by mistake' }))
      assert.equal((await outstanding(OWNER)).entries.find((b) => b.id === vb), undefined, 'void bill not listed')

      // Voiding Ayesha's payment makes her bill fully unpaid again.
      const rc = app.db.prepare('SELECT receipt_id FROM payments WHERE bill_id = ?').get(ids.b2).receipt_id
      ok(await app.call(OWNER, 'payments:void', { id: rc, reason: 'Wrong customer' }))
      const a = (await outstanding(OWNER)).entries.find((b) => b.id === ids.b2)
      assert.deepEqual([a.status, a.paidMinor, a.dueMinor], ['unpaid', 0, 150000])
    })

    test('walk-in retail sales are listed and open checkout as walk-in', async () => {
      const sale = ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1' }] }))
      const e = (await outstanding(OWNER)).entries.find((b) => b.id === sale.sale.id)
      assert.equal(e.customerId, null)
      assert.equal(e.customerName, null)
      assert.equal(e.kind, 'retail')
      assert.deepEqual(e.products.map((p) => p.name), ['Shampoo'])
      // Fully paying it removes it.
      ok(await app.call(ADMIN, 'checkout:collect', { billIds: [sale.sale.id], tenders: [{ method: 'cash', amount: '1250' }] }))
      assert.equal((await outstanding(ADMIN)).entries.find((b) => b.id === sale.sale.id), undefined)
    })
  })

  // ------------------------------------------------------------------ 3. global barcode scanner
  describe('global barcode scanner routes', () => {
    test('scanner off: status is public; signed-out identification is refused', async () => {
      assert.deepEqual(ok(await app.call(NOBODY, 'scan:status', {})), { enabled: false, signedIn: false, canUse: false })
      assert.equal(err(await app.call(NOBODY, 'scan:identify', { code: '8964000123457' })).code, 'FORBIDDEN')
      // Signed-in staff can still identify a typed code.
      assert.equal(ok(await app.call(ADMIN, 'scan:identify', { code: '8964000123457' })).product.name, 'Hair Gel')
    })

    test('sign-in screen: a scan identifies the product (quantities only) but cannot change stock', async () => {
      ok(await app.call(OWNER, 'settings:update', { barcodeScannerEnabled: true }))
      assert.deepEqual(ok(await app.call(NOBODY, 'scan:status', {})), { enabled: true, signedIn: false, canUse: false })
      const r = ok(await app.call(NOBODY, 'scan:identify', { code: '8964000123457' }))
      assert.equal(r.found, true)
      assert.equal(r.signedIn, false)
      assert.equal(r.canUse, false)
      assert.deepEqual([r.product.name, r.product.barcode, r.product.trackingType, r.product.availableMilli, r.product.inUseMilli], ['Hair Gel', '8964000123457', 'container', 6000, 0])
      assertNoMoney(r, 'signed-out scan')
      const before = app.db.prepare('SELECT stock_qty_milli, in_use_milli FROM products WHERE id = ?').get(ids.gel)
      assert.equal(err(await app.call(NOBODY, 'stock:use', { productId: ids.gel, action: 'open', quantity: '1' })).code, 'UNAUTHENTICATED')
      assert.deepEqual(app.db.prepare('SELECT stock_qty_milli, in_use_milli FROM products WHERE id = ?').get(ids.gel), before, 'nothing changed')
    })

    test('unknown barcode: a clear not-found answer', async () => {
      assert.deepEqual(ok(await app.call(NOBODY, 'scan:identify', { code: '0000000000000' })), { found: false, signedIn: false, canUse: false })
      assert.deepEqual(ok(await app.call(ADMIN, 'scan:identify', { code: '999999' })), { found: false, signedIn: true, canUse: true })
      assert.equal(err(await app.call(ADMIN, 'scan:identify', { code: '' })).code, 'VALIDATION')
    })

    test('container: Move to In Use and Mark as Empty (whole numbers), recorded in history and the Activity Log', async () => {
      const r = ok(await app.call(ADMIN, 'scan:identify', { code: '8964000123457' }))
      assert.equal(r.canUse, true)
      assertNoMoney(r, 'Admin scan')
      const open = ok(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'open', quantity: '2' }))
      assert.deepEqual([open.availableAfterMilli, open.inUseAfterMilli], [4000, 2000])
      const empty = ok(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'empty', quantity: '1' }))
      assert.deepEqual([empty.afterMilli, empty.inUseAfterMilli], [5000, 1000])
      assert.equal(err(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'open', quantity: '1.5' })).code, 'VALIDATION')
      assert.equal(err(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'used', quantity: '1' })).code, 'VALIDATION', 'not an action for containers')
      const after = ok(await app.call(ADMIN, 'scan:identify', { code: '8964000123457' })).product
      assert.deepEqual([after.availableMilli, after.inUseMilli, after.stockMilli], [4000, 1000, 5000], 'stock updated immediately')
      const log = app.db.prepare("SELECT action, username FROM audit_log WHERE action IN ('stock.open', 'stock.empty') ORDER BY id").all()
      assert.deepEqual(log, [{ action: 'stock.open', username: 'frontdesk' }, { action: 'stock.empty', username: 'frontdesk' }])
    })

    test('pieces: Mark as Used with whole numbers only', async () => {
      const r = ok(await app.call(ADMIN, 'scan:identify', { code: '5012345678900' }))
      assert.equal(r.product.trackingType, 'pieces')
      assert.equal(ok(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'used', quantity: '3' })).afterMilli, 17000)
      assert.equal(err(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'used', quantity: '0.5' })).code, 'VALIDATION')
      assert.equal(err(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'open', quantity: '1' })).code, 'VALIDATION')
      assert.equal(err(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'used', quantity: '-1' })).code, 'VALIDATION')
      assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'stock.used'").get().n, 1)
    })

    test('measured: Record Quantity Used with decimals', async () => {
      const r = ok(await app.call(ADMIN, 'scan:identify', { code: '4006381333931' }))
      assert.equal(r.product.trackingType, 'measured')
      assert.equal(ok(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'used', quantity: '12.5' })).afterMilli, 987500)
      assert.equal(err(await app.call(ADMIN, 'stock:use', { productId: r.product.id, action: 'used', quantity: '5000' })).code, 'CONFLICT', 'never below zero')
    })

    test('scanning the same barcode twice identifies twice and changes nothing by itself', async () => {
      const before = app.db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n
      ok(await app.call(ADMIN, 'scan:identify', { code: '5012345678900' }))
      ok(await app.call(ADMIN, 'scan:identify', { code: '5012345678900' }))
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n, before)
    })

    test('the owner (Super Admin) can identify too; prices never appear in scan answers', async () => {
      const r = ok(await app.call(OWNER, 'scan:identify', { code: '7622210449283' }))
      assert.equal(r.product.name, 'Shampoo')
      assertNoMoney(r, 'owner scan')
    })
  })

  // ------------------------------------------------------------------ 5. employee stock receiving
  describe('employees receive stock', () => {
    test('Admin can receive stock into an existing product: quantity, history, who and when', async () => {
      const before = ok(await app.call(OWNER, 'inventory:getProduct', { id: ids.shampoo }))
      const { receiptId } = ok(await app.call(ADMIN, 'stock:receive', { items: [{ productId: ids.shampoo, quantity: '5' }] }))
      assert.ok(receiptId > 0)
      const after = ok(await app.call(ADMIN, 'inventory:getProduct', { id: ids.shampoo }))
      assert.equal(after.stockMilli, before.stockMilli + 5000, 'stock updated immediately')
      const m = ok(await app.call(ADMIN, 'stock:movements', { productId: ids.shampoo, type: 'purchase', limit: 1 })).rows[0]
      assert.deepEqual([m.changeMilli, m.user, m.type], [5000, 'Front Desk', 'purchase'])
      assert.match(m.at, /^\d{4}-\d{2}-\d{2}T/)
      const audit = app.db.prepare("SELECT username, details FROM audit_log WHERE action = 'stock.receive' ORDER BY id DESC").get()
      assert.equal(audit.username, 'frontdesk')
      assert.match(audit.details, /"product":"Shampoo","quantityMilli":5000/)
      // Activity Log (owner) describes it in plain English.
      const entry = ok(await app.call(OWNER, 'activity:list', { group: 'inventory', limit: 200 })).rows.find((r) => r.title === 'Received stock' && r.userName === 'Front Desk')
      assert.ok(entry, 'Activity Log entry for the employee')
      assert.match(entry.summary, /Shampoo \+5/)
    })

    test('average cost and stock value are preserved (the received quantity is valued at the current unit cost)', async () => {
      const p = ok(await app.call(OWNER, 'inventory:getProduct', { id: ids.shampoo }))
      // Owner bought 10 for Rs 7,000 (Rs 700 each); Admin's receipt has no cost and is valued at Rs 700.
      assert.equal(p.avgUnitCostMinor, 70000)
      assert.equal(p.stockValueMinor, (p.stockMilli / 1000) * 70000)
    })

    test('invalid quantities, costs and owner-only settings are refused for Admin', async () => {
      const code = async (items) => err(await app.call(ADMIN, 'stock:receive', { items })).code
      for (const quantity of ['0', '-3', 'abc', '']) assert.equal(await code([{ productId: ids.shampoo, quantity }]), 'VALIDATION', quantity)
      assert.equal(await code([{ productId: ids.shampoo, quantity: '1.5' }]), 'VALIDATION', 'whole bottles only')
      assert.equal(await code([{ productId: ids.shampoo, quantity: '1', lineCost: '500' }]), 'VALIDATION', 'Admin cannot enter costs')
      assert.equal(err(await app.call(ADMIN, 'inventory:updateProduct', { id: ids.shampoo, name: 'X' })).code, 'FORBIDDEN')
      assert.equal(err(await app.call(ADMIN, 'stock:listReceipts', {})).code, 'FORBIDDEN')
      assert.equal(err(await app.call(ADMIN, 'stock:setReceiptCosts', { receiptId: 1, items: [] })).code, 'FORBIDDEN')
      assert.equal(err(await app.call(ADMIN, 'settings:update', { barcodeScannerEnabled: false })).code, 'FORBIDDEN')
    })
  })

  // ------------------------------------------------------------------ 2. thermal receipt page
  describe('thermal receipt page geometry', () => {
    test('the page is exactly the 72 mm printable width — never 80 mm', () => {
      assert.equal(receiptPageMicrons({ contentHeightPx: 600, widthMm: 72 }).width, 72000)
      assert.equal(receiptPageMicrons({ contentHeightPx: 600, widthMm: 64 }).width, 64000)
      assert.equal(receiptLayoutWidthPx(72), 272)
    })

    test('the page is as tall as the receipt, within the driver limits (60–3200 mm)', () => {
      const px = (mm) => (mm * 96) / 25.4
      // 150 mm of content -> 152 mm page (2 mm allowance).
      assert.equal(receiptPageMicrons({ contentHeightPx: px(150) }).height, 152000)
      // Very short -> the driver's 60 mm minimum.
      assert.equal(receiptPageMicrons({ contentHeightPx: px(20) }).height, PRINT_PAGE.minHeightMm * 1000)
      // Very long -> capped at 3200 mm.
      assert.equal(receiptPageMicrons({ contentHeightPx: px(5000) }).height, PRINT_PAGE.maxHeightMm * 1000)
      assert.throws(() => receiptPageMicrons({ contentHeightPx: 0 }), /could not be measured/)
    })

    test('the layout fills the page width without exceeding it (no clipping, no shrinking)', () => {
      const html = renderReceiptHtml(sampleReceipt({ ...RECEIPT_DEFAULTS }), { widthMm: 72 })
      assert.match(html, /body \{ width: 100%; max-width: 72mm;/)
      assert.match(html, /@page \{ margin: 0; \}/)
    })

    test('long test receipt: every service, product, discount, split payment and the END marker', () => {
      const rec = sampleReceipt({ ...RECEIPT_DEFAULTS }, { variant: 'long' })
      assert.equal(rec.services.length, 12)
      assert.equal(rec.products.length, 6)
      assert.equal(rec.totalMinor - rec.paidEarlierMinor - rec.paidNowMinor, rec.balanceMinor)
      const html = renderReceiptHtml(rec, { widthMm: 72 })
      for (const s of rec.services) assert.ok(html.includes(s.name.replace(/&/g, '&amp;')), s.name)
      for (const p of rec.products) assert.ok(html.includes(p.name), p.name)
      for (const t of ['Discount (10%)', 'Paid earlier', 'Card (ref 4417)', 'Online (ref JC-88231)', 'Cash received', 'BALANCE DUE', '72 mm printable width', 'END OF TEST RECEIPT']) {
        assert.ok(html.includes(t), t)
      }
      assert.ok(html.indexOf('END OF TEST RECEIPT') > html.indexOf('BALANCE DUE'), 'END marker is last')
    })

    test('test print routes: short and long variants go to the printer at 72 mm; Admin cannot use them', async () => {
      ok(await app.call(OWNER, 'settings:update', { receiptPrinterName: 'POS-80 Thermal' }))
      ok(await app.call(OWNER, 'receipts:testPrint', {}))
      ok(await app.call(OWNER, 'receipts:testPrint', { variant: 'long' }))
      const [short, long] = app.printed.slice(-2)
      assert.deepEqual([short.printerName, short.widthMm, long.widthMm], ['POS-80 Thermal', 72, 72])
      assert.ok(!short.html.includes('END OF TEST RECEIPT'))
      assert.ok(long.html.includes('END OF TEST RECEIPT'))
      assert.equal(err(await app.call(OWNER, 'receipts:testPrint', { variant: 'huge' })).code, 'VALIDATION')
      assert.equal(err(await app.call(ADMIN, 'receipts:testPrint', { variant: 'long' })).code, 'FORBIDDEN')
    })
  })
})
