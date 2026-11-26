/**
 * Customer thermal receipts: contents (services with staff, products, payment summary — no
 * individual prices, no costs, no tax), who may print what, and printing failures that never
 * touch the payment. Printing goes through the stand-in printer in helpers.mjs, which records the
 * exact HTML the main process would send to Windows.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, '\n').replace(/&amp;/g, '&').replace(/\n\s*\n+/g, '\n').trim()

describe('customer receipts', () => {
  let app
  const ids = {}
  const lastPrint = () => app.printed.at(-1)
  const collect = async (who, billIds, tenders, extra = {}) => ok(await app.call(who, 'checkout:collect', { billIds, tenders, ...extra }))
  const billsOf = (visitId) => app.db.prepare('SELECT id FROM bills WHERE (visit_id = ? OR linked_visit_id = ?) ORDER BY id').all(visitId, visitId).map((b) => b.id)

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    const nails = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Nails' })).id
    ids.haircut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' })).id
    ids.colour = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Coloring', categoryId: hair, price: '6000' })).id
    ids.manicure = ok(await app.call(OWNER, 'catalog:createService', { name: 'Manicure', categoryId: nails, price: '1200' })).id
    ids.hira = (await addEmployee(app, OWNER, { fullName: 'Hira' })).id
    ids.sana = (await addEmployee(app, OWNER, { fullName: 'Sana' })).id
    const pcat = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Retail' })).id
    ids.shampoo = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: pcat, trackingType: 'pieces', unit: 'bottle', isRetail: true, retailPrice: '1250' })).id
    ids.oil = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Argan Oil', categoryId: pcat, trackingType: 'measured', unit: 'ml', isRetail: true, retailPrice: '10' })).id
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.shampoo, quantity: '10', lineCost: '7000' }, { productId: ids.oil, quantity: '500', lineCost: '2500' }] }))
    ids.sarah = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Sarah Ahmed' })).id
  })
  after(() => app.cleanup())

  test('no printer chosen yet: payment works, printing explains what to do', async () => {
    const v = ok(await app.call(ADMIN, 'visits:create', {
      customerId: ids.sarah,
      services: [{ serviceId: ids.haircut, staffId: ids.hira }, { serviceId: ids.colour, staffId: ids.sana }, { serviceId: ids.manicure, staffId: ids.hira }],
      products: [{ productId: ids.shampoo, quantity: '2' }]
    }))
    ids.visit1 = v.id
    // Services 1,500 + 6,000 + 1,200 = 8,700; products 2 x 1,250 = 2,500; total 11,200.
    const r = await collect(ADMIN, billsOf(v.id), [{ method: 'cash', amount: '8000' }, { method: 'card', amount: '3200', reference: '4821' }], { cashReceived: '8500' })
    assert.deepEqual(r.printing, { printerSet: false, auto: false })
    ids.r1 = r.receiptId
    const e = err(await app.call(ADMIN, 'receipts:print', { receiptId: r.receiptId }))
    assert.equal(e.code, 'VALIDATION')
    assert.match(e.message, /No receipt printer is set up/)
    assert.equal(app.printed.length, 0)
  })

  test('combined service + product receipt with split payment: exact contents, no prices (when switched off), costs or tax', async () => {
    ok(await app.call(OWNER, 'settings:update', { receiptPrinterName: 'POS-80 Thermal', receiptShowItemPrices: false }))
    const res = ok(await app.call(ADMIN, 'receipts:print', { receiptId: ids.r1 }))
    assert.deepEqual(res, { sent: true, printer: 'POS-80 Thermal' }, 'the Admin window gets no amounts back')
    const p = lastPrint()
    assert.deepEqual([p.printerName, p.copies, p.widthMm], ['POS-80 Thermal', 1, 72])
    const t = text(p.html)
    for (const line of ['GLAMZONE SALON', 'Main Boulevard, Lahore', 'Tel. 042-1234567', 'WhatsApp: 0311-7654321', 'RC-000001', 'Sarah Ahmed',
      'SERVICES', 'PRODUCTS', 'Subtotal\nRs 11,200', 'TOTAL\nRs 11,200', 'PAID\nRs 11,200', 'Cash\nRs 8,000', 'Cash received\nRs 8,500',
      'Change\nRs 500', 'Card (ref 4821)\nRs 3,200', 'Thank you for visiting Glamzone!']) {
      assert.ok(t.includes(line), `missing: ${line}\n---\n${t}`)
    }
    assert.match(t, /Haircut\nStaff: Hira\nHair Coloring\nStaff: Sana\nManicure\nStaff: Hira/, 'staff directly under each service')
    assert.match(t, /Shampoo\nx 2/)
    assert.match(t, /Bills\nGZ-000001, GZ-000002/, 'one combined receipt for both bills')
    for (const absent of ['Rs 1,500', 'Rs 6,000', 'Rs 1,200', 'Rs 1,250', 'Rs 2,500', 'Tax', 'tax', 'BALANCE', 'Paid earlier', 'cost', 'Cost']) {
      assert.ok(!t.includes(absent), `should not print: ${absent}`)
    }
    assert.match(p.html, /width: 72mm/, '80 mm roll, 72 mm printable')
    const a = app.db.prepare("SELECT username, details FROM audit_log WHERE action = 'receipt.print'").all()
    assert.equal(a.length, 1)
    assert.deepEqual([a[0].username, JSON.parse(a[0].details).receiptNo], ['frontdesk', 'RC-000001'])
  })

  test('item prices (default on): each service and product price, unit price, visit date; never costs', async () => {
    ok(await app.call(OWNER, 'settings:update', { receiptShowItemPrices: true }))
    ok(await app.call(OWNER, 'receipts:print', { receiptId: ids.r1 }))
    const t = text(lastPrint().html)
    for (const line of ['Haircut\nRs 1,500', 'Hair Coloring\nRs 6,000', 'Manicure\nRs 1,200', 'Shampoo\nRs 2,500', '2 x Rs 1,250', 'Subtotal\nRs 11,200']) {
      assert.ok(t.includes(line), `missing: ${line}\n---\n${t}`)
    }
    for (const absent of ['cost', 'Cost', 'Tax']) assert.ok(!t.includes(absent), absent)
  })

  test('partial payments: balance due, then "paid earlier" only when needed', async () => {
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.sarah, services: [{ serviceId: ids.haircut, staffId: ids.sana }, { serviceId: ids.manicure, staffId: ids.hira }] }))
    const [bill] = billsOf(v.id)
    ok(await app.call(OWNER, 'discounts:apply', { billId: bill, type: 'percent', value: '10', reason: 'Loyal customer' })) // 2,700 -> 2,430
    const first = await collect(ADMIN, [bill], [{ method: 'cash', amount: '1000' }])
    assert.deepEqual(first.printing, { printerSet: true, auto: true })
    ok(await app.call(ADMIN, 'receipts:print', { receiptId: first.receiptId }))
    let t = text(lastPrint().html)
    for (const line of ['Subtotal\nRs 2,700', 'Discount (10%)\n-Rs 270', 'TOTAL\nRs 2,430', 'PAID NOW\nRs 1,000', 'BALANCE DUE\nRs 1,430']) assert.ok(t.includes(line), `missing: ${line}\n${t}`)
    assert.ok(!t.includes('Paid earlier'), 'nothing was paid before this one')
    assert.ok(!t.includes('PRODUCTS'), 'no product section when nothing was bought')

    const second = await collect(ADMIN, [bill], [{ method: 'online', amount: '1430', reference: 'JazzCash 99' }])
    ok(await app.call(ADMIN, 'receipts:print', { receiptId: second.receiptId }))
    t = text(lastPrint().html)
    for (const line of ['TOTAL\nRs 2,430', 'Paid earlier\nRs 1,000', 'PAID NOW\nRs 1,430', 'Online (ref JazzCash 99)\nRs 1,430']) assert.ok(t.includes(line), `missing: ${line}\n${t}`)
    assert.ok(!t.includes('BALANCE DUE'), 'fully paid')
    ids.firstPartial = first.receiptId
  })

  test('Admin can print only the payment just collected; history is owner-only', async () => {
    const e = err(await app.call(ADMIN, 'receipts:print', { receiptId: ids.firstPartial }))
    assert.equal(e.code, 'FORBIDDEN')
    assert.match(e.message, /only the receipt for the payment you have just collected/)
    assert.equal(err(await app.call(ADMIN, 'receipts:print', { receiptId: ids.r1 })).code, 'FORBIDDEN')
    for (const [ch, p] of [['receipts:preview', { receiptId: ids.r1 }], ['receipts:printers', {}], ['receipts:testPrint', {}], ['receipts:testPreview', {}], ['payments:get', { id: ids.r1 }]]) {
      assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
    }
    // A new sign-in has no "current" payment.
    const last = app.db.prepare('SELECT MAX(id) AS id FROM payment_receipts').get().id
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Salon2026safe' }))
    assert.equal(err(await app.call(ADMIN, 'receipts:print', { receiptId: last })).code, 'FORBIDDEN')
    // The owner can reprint any receipt and preview it.
    const before = app.printed.length
    ok(await app.call(OWNER, 'receipts:print', { receiptId: ids.r1 }))
    assert.equal(app.printed.length, before + 1)
    assert.ok(text(lastPrint().html).includes('RC-000001'))
    ok(await app.call(OWNER, 'receipts:preview', { receiptId: ids.r1 }))
    assert.equal(app.previews.at(-1).title, 'Receipt RC-000001')
    assert.equal(JSON.parse(app.db.prepare("SELECT details FROM audit_log WHERE action = 'receipt.print' ORDER BY id DESC LIMIT 1").get().details).label, 'reprint')
  })

  test('printer failures never change the payment', async () => {
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.sarah, services: [{ serviceId: ids.haircut, staffId: ids.hira }] }))
    ok(await app.call(OWNER, 'settings:update', { receiptPrinterName: 'Jammed Printer' }))
    const r = await collect(ADMIN, billsOf(v.id), [{ method: 'cash', amount: '1500' }])
    const snap = () => JSON.stringify([
      app.db.prepare('SELECT * FROM payment_receipts WHERE id = ?').get(r.receiptId),
      app.db.prepare('SELECT * FROM payments WHERE receipt_id = ?').all(r.receiptId),
      app.db.prepare('SELECT payment_status FROM bills WHERE visit_id = ?').get(v.id)
    ])
    const before = snap()
    const e = err(await app.call(ADMIN, 'receipts:print', { receiptId: r.receiptId }))
    assert.equal(e.code, 'PRINT_FAILED')
    assert.match(e.message, /could not be printed: Windows reported: failed/)
    ok(await app.call(OWNER, 'settings:update', { receiptPrinterName: 'Removed Printer' }))
    assert.match(err(await app.call(ADMIN, 'receipts:print', { receiptId: r.receiptId })).message, /not installed on this computer/)
    assert.equal(snap(), before, 'payment, its lines and the bill status are untouched')
    assert.equal(app.db.prepare("SELECT payment_status FROM bills WHERE visit_id = ?").get(v.id).payment_status, 'paid')
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'receipt.print_failed'").get().n, 2)
    // Retry after fixing the printer works for the same (current) payment.
    ok(await app.call(OWNER, 'settings:update', { receiptPrinterName: 'POS-80 Thermal' }))
    assert.deepEqual(ok(await app.call(ADMIN, 'receipts:print', { receiptId: r.receiptId })), { sent: true, printer: 'POS-80 Thermal' })
    ids.retryReceipt = r.receiptId
  })

  test('void and corrected collections reprint clearly', async () => {
    ok(await app.call(OWNER, 'payments:void', { id: ids.retryReceipt, reason: 'Wrong method' }))
    ok(await app.call(OWNER, 'receipts:print', { receiptId: ids.retryReceipt }))
    assert.ok(text(lastPrint().html).includes('VOID — THIS PAYMENT WAS CANCELLED'))
    const voided = app.db.prepare('SELECT receipt_no FROM payment_receipts WHERE id = ?').get(ids.retryReceipt).receipt_no
    const bill = app.db.prepare('SELECT bill_id FROM payments WHERE receipt_id = ?').get(ids.retryReceipt).bill_id
    const newer = ok(await app.call(OWNER, 'checkout:collect', { billIds: [bill], tenders: [{ method: 'card', amount: '1500', reference: '9911' }] }))
    ok(await app.call(OWNER, 'receipts:print', { receiptId: newer.receiptId }))
    assert.ok(!text(lastPrint().html).includes('VOID'))
    // A correction (void + replacement in one step) names the receipt it replaces.
    const corrected = ok(await app.call(OWNER, 'payments:correct', { id: newer.receiptId, reason: 'Card was online', billIds: [bill], tenders: [{ method: 'online', amount: '1500', reference: 'EP 1' }] }))
    const newId = corrected.id ?? corrected.receiptId ?? app.db.prepare('SELECT MAX(id) AS id FROM payment_receipts').get().id
    ok(await app.call(OWNER, 'receipts:print', { receiptId: newId }))
    const t = text(lastPrint().html)
    assert.match(t, /Replaces\nRC-\d{6}/)
    assert.ok(voided)
  })

  test('walk-in product sale and measured quantities', async () => {
    const sale = ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.oil, quantity: '12.5' }, { productId: ids.shampoo, quantity: '1' }] })).sale.id
    const r = await collect(ADMIN, [sale], [{ method: 'cash', amount: '1375' }])
    ok(await app.call(ADMIN, 'receipts:print', { receiptId: r.receiptId }))
    const t = text(lastPrint().html)
    assert.ok(t.includes('Customer\nWalk-in customer'))
    // Item prices are on (default; switched on again by the previous test).
    assert.ok(t.includes('Argan Oil\nRs 125'))
    assert.ok(t.includes('12.5 ml x Rs 10'))
    assert.ok(t.includes('Shampoo\nRs 1,250'))
    assert.ok(t.includes('1 x Rs 1,250'))
    assert.ok(!t.includes('SERVICES'))
    assert.ok(t.includes('TOTAL\nRs 1,375'))
  })

  test('owner settings: header, footer, copies, width, automatic printing; test print and preview', async () => {
    for (const bad of [{ receiptSalonName: '' }, { receiptSalonName: 'x'.repeat(61) }, { receiptCopies: 3 }, { receiptWidthMm: 80 }, { receiptAutoPrint: 'yes' }, { receiptFooter: 5 }]) {
      assert.equal(err(await app.call(OWNER, 'settings:update', bad)).code, 'VALIDATION', JSON.stringify(bad))
    }
    assert.equal(err(await app.call(ADMIN, 'settings:update', { receiptFooter: 'x' })).code, 'FORBIDDEN')
    ok(await app.call(OWNER, 'settings:update', {
      receiptSalonName: 'Glamzone Salon & Spa', receiptAddress: 'Main Road, Block B', receiptPhone: '051-0000000', receiptWhatsapp: '', receiptFooter: 'See you again!', receiptCopies: 2, receiptWidthMm: 64
    }))
    const printers = ok(await app.call(OWNER, 'receipts:printers'))
    assert.deepEqual(printers.map((p) => p.name), ['POS-80 Thermal', 'Jammed Printer'])
    ok(await app.call(OWNER, 'receipts:testPrint'))
    const p = lastPrint()
    const t = text(p.html)
    assert.deepEqual([p.copies, p.widthMm], [2, 64])
    for (const line of ['Glamzone Salon & Spa', 'Main Road, Block B', 'Tel. 051-0000000', 'See you again!', 'TEST RECEIPT — NOT A PAYMENT']) assert.ok(t.includes(line), line)
    assert.ok(!t.includes('WhatsApp'), 'empty lines are left out')
    ok(await app.call(OWNER, 'receipts:testPreview'))
    assert.match(app.previews.at(-1).html, /width: 64mm/)
    ok(await app.call(OWNER, 'settings:update', { receiptAutoPrint: false }))
    const v = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.sarah, services: [{ serviceId: ids.haircut, staffId: ids.hira }] }))
    const r = await collect(ADMIN, billsOf(v.id), [{ method: 'cash', amount: '1500' }])
    assert.deepEqual(r.printing, { printerSet: true, auto: false }, 'manual printing still available')
    const stored = Object.fromEntries(app.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'receipt_%'").all().map((x) => [x.key, JSON.parse(x.value)]))
    assert.equal(stored.receipt_footer, 'See you again!', 'kept in the settings table')
  })
})
