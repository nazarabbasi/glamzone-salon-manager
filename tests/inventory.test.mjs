/**
 * Phase 5: product catalogue, receiving, adjustments, retail sales, voiding, low stock,
 * movement history, costs — and database-level guarantees.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, rawPayment, createAdminAccount } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)

describe('inventory', () => {
  let app
  const ids = {}
  const stock = (id) => app.db.prepare('SELECT stock_qty_milli AS q FROM products WHERE id = ?').get(id).q
  const movements = (id) => app.db.prepare('SELECT * FROM stock_movements WHERE product_id = ? ORDER BY id').all(id)

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    ids.customer = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
  })
  after(() => app.cleanup())

  // ------------------------------------------------------------------ catalogue
  test('Super Admin manages products; Admin cannot create, edit or delete', async () => {
    ids.hairCare = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Hair care' })).id
    ids.colour = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Colour' })).id
    const shampoo = ok(await app.call(OWNER, 'inventory:createProduct', {
      name: 'Keratin Shampoo 250ml', categoryId: ids.hairCare, sku: '8901234567890', unit: 'bottle',
      minStock: '3', isRetail: true, retailPrice: '1,250', defaultCost: '700'
    }))
    ids.shampoo = shampoo.id
    assert.deepEqual([shampoo.stockMilli, shampoo.minStockMilli, shampoo.retailPriceMinor, shampoo.status], [0, 3000, 125000, 'out'])
    ids.dye = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Hair Dye Tube', categoryId: ids.colour, trackingType: 'measured', unit: 'tube', minStock: '5' })).id
    ids.developer = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Developer', categoryId: ids.colour, trackingType: 'measured', unit: 'ml', minStock: '500' })).id

    assert.equal(err(await app.call(OWNER, 'inventory:createProduct', { name: 'keratin shampoo 250ML', categoryId: ids.hairCare, unit: 'bottle' })).code, 'CONFLICT')
    assert.equal(err(await app.call(OWNER, 'inventory:createProduct', { name: 'X', categoryId: ids.hairCare, unit: 'piece', isRetail: true })).code, 'VALIDATION', 'sale price required')
    assert.equal(err(await app.call(OWNER, 'inventory:createProduct', { name: 'Y', categoryId: ids.hairCare, unit: 'piece', minStock: '1.2345' })).code, 'VALIDATION', 'max 3 decimals')

    for (const [ch, p] of [
      ['inventory:createProduct', { name: 'Z', categoryId: ids.hairCare, unit: 'piece' }],
      ['inventory:updateProduct', { id: ids.shampoo, name: 'Z', categoryId: ids.hairCare, unit: 'piece', isActive: true }],
      ['inventory:deleteProduct', { id: ids.dye, reason: 'x' }],
      ['inventory:createCategory', { name: 'Z' }],
      ['stock:listReceipts', {}],
      ['stock:setReceiptCosts', { receiptId: 1, items: [] }],
      ['sales:void', { id: 1, reason: 'x' }]
    ]) {
      assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
    }
  })

  test('the database refuses direct stock edits and non-zero opening stock', () => {
    assert.throws(() => app.db.prepare('UPDATE products SET stock_qty_milli = 99000 WHERE id = ?').run(ids.shampoo), /only change through stock movements/)
    assert.throws(
      () => app.db.prepare("INSERT INTO products (category_id, name, unit, stock_qty_milli) VALUES (?, 'Sneaky', 'piece', 5000)").run(ids.hairCare),
      /start with zero stock/
    )
  })

  // ------------------------------------------------------------------ receiving
  test('Admin receives stock (quantities only); every line is a permanent movement', async () => {
    const { receiptId } = ok(await app.call(ADMIN, 'stock:receive', {
      supplierName: 'Lahore Beauty Supplies', invoiceRef: 'INV-1001',
      items: [{ productId: ids.shampoo, quantity: '10' }, { productId: ids.dye, quantity: '4' }, { productId: ids.developer, quantity: '1000.5' }]
    }))
    ids.receipt1 = receiptId
    assert.deepEqual([stock(ids.shampoo), stock(ids.dye), stock(ids.developer)], [10000, 4000, 1000500])
    const m = movements(ids.developer)[0]
    assert.deepEqual([m.movement_type, m.qty_before_milli, m.qty_after_milli, m.qty_change_milli], ['purchase', 0, 1000500, 1000500])
    assert.match(m.reason, /Lahore Beauty Supplies.*INV-1001/)

    // Admin cannot send costs.
    const e = err(await app.call(ADMIN, 'stock:receive', { items: [{ productId: ids.dye, quantity: '1', lineCost: '500' }] }))
    assert.equal(e.code, 'VALIDATION')
    assert.match(e.message, /Unexpected field: lineCost/)
    assert.equal(stock(ids.dye), 4000, 'nothing received on a rejected request')
  })

  test('receiving validation: positive quantities, 3 decimals, no duplicates, active products only', async () => {
    const code = async (items) => err(await app.call(ADMIN, 'stock:receive', { items })).code
    assert.equal(await code([]), 'VALIDATION')
    assert.equal(await code([{ productId: ids.dye, quantity: '0' }]), 'VALIDATION')
    assert.equal(await code([{ productId: ids.dye, quantity: '-2' }]), 'VALIDATION')
    assert.equal(await code([{ productId: ids.dye, quantity: '1.0001' }]), 'VALIDATION')
    assert.equal(await code([{ productId: ids.dye, quantity: '1' }, { productId: ids.dye, quantity: '2' }]), 'VALIDATION')
    assert.equal(await code([{ productId: 99999, quantity: '1' }]), 'VALIDATION')
  })

  test('supplier names are suggested from previous receipts', async () => {
    ok(await app.call(OWNER, 'stock:receive', { supplierName: 'Karachi Salon Traders', items: [{ productId: ids.dye, quantity: '2', lineCost: '900' }] }))
    assert.deepEqual(ok(await app.call(ADMIN, 'stock:supplierSuggestions', { query: '' })).sort(), ['Karachi Salon Traders', 'Lahore Beauty Supplies'])
    assert.deepEqual(ok(await app.call(ADMIN, 'stock:supplierSuggestions', { query: 'sal' })), ['Karachi Salon Traders'])
    assert.deepEqual(ok(await app.call(ADMIN, 'stock:supplierSuggestions', { query: 'lahore' })), ['Lahore Beauty Supplies'])
  })

  test('Super Admin enters costs later; unit cost and valuation follow; Admin never sees them', async () => {
    let r = ok(await app.call(OWNER, 'stock:listReceipts', { costsPending: true }))
    assert.equal(r.count, 1)
    const items = r.rows[0].items
    ok(await app.call(OWNER, 'stock:setReceiptCosts', {
      receiptId: ids.receipt1,
      items: items.map((i) => ({ itemId: i.id, lineCost: i.productId === ids.shampoo ? '7500' : i.productId === ids.dye ? '1600' : '2001' }))
    }))
    r = ok(await app.call(OWNER, 'stock:listReceipts', { costsPending: true }))
    assert.equal(r.count, 0)
    const shampoo = ok(await app.call(OWNER, 'inventory:getProduct', { id: ids.shampoo }))
    assert.equal(shampoo.defaultCostMinor, 75000, 'Rs 7,500 / 10 = Rs 750 per bottle')
    assert.equal(shampoo.stockValueMinor, 750000)
    const summary = ok(await app.call(OWNER, 'inventory:summary'))
    assert.ok(summary.stockValueMinor > 0)

    const adminProduct = ok(await app.call(ADMIN, 'inventory:getProduct', { id: ids.shampoo }))
    for (const k of ['retailPriceMinor', 'defaultCostMinor', 'stockValueMinor', 'estimatedValueMinor', 'avgUnitCostMinor', 'valueProvisional']) assert.equal(adminProduct[k], undefined, k)
    assert.equal(ok(await app.call(ADMIN, 'inventory:summary')).stockValueMinor, undefined)
    const audit = app.db.prepare("SELECT username FROM audit_log WHERE action = 'stock.receipt_costs'").get()
    assert.equal(audit.username, 'owner')
  })

  // ------------------------------------------------------------------ adjustments
  test('adjustments: add / remove / set-count, mandatory reason, before/after recorded', async () => {
    const code = async (p) => err(await app.call(ADMIN, 'stock:adjust', { productId: ids.dye, ...p })).code
    assert.equal(await code({ mode: 'remove', quantity: '1', reasonCode: 'damaged' }), 'VALIDATION', 'note required')
    assert.equal(await code({ mode: 'remove', quantity: '1', note: 'x' }), 'VALIDATION', 'reason code required')
    assert.equal(await code({ mode: 'remove', quantity: '1', reasonCode: 'because', note: 'x' }), 'VALIDATION')
    assert.equal(await code({ mode: 'remove', quantity: '100', reasonCode: 'damaged', note: 'x' }), 'CONFLICT', 'cannot go negative')
    assert.equal(stock(ids.dye), 6000)

    let r = ok(await app.call(ADMIN, 'stock:adjust', { productId: ids.dye, mode: 'remove', quantity: '1', reasonCode: 'damaged', note: 'Tube split open' }))
    assert.deepEqual([r.beforeMilli, r.afterMilli], [6000, 5000])
    r = ok(await app.call(ADMIN, 'stock:adjust', { productId: ids.dye, mode: 'set', quantity: '4.5', reasonCode: 'count_correction', note: 'Monthly count' }))
    assert.deepEqual([r.beforeMilli, r.afterMilli], [5000, 4500])
    assert.equal(await code({ mode: 'set', quantity: '4.5', reasonCode: 'count_correction', note: 'same' }), 'VALIDATION', 'no-op refused')
    ok(await app.call(ADMIN, 'stock:adjust', { productId: ids.developer, mode: 'remove', quantity: '30', reasonCode: 'salon_use', note: 'Colour service' }))

    const last = movements(ids.dye).at(-1)
    assert.deepEqual([last.movement_type, last.reason_code, last.qty_before_milli, last.qty_after_milli], ['adjustment', 'count_correction', 5000, 4500])
    assert.equal(last.reason, 'Stock count correction: Monthly count')
    const audit = app.db.prepare("SELECT username, details FROM audit_log WHERE action = 'stock.adjust' ORDER BY id DESC").get()
    assert.equal(audit.username, 'frontdesk')
  })

  test('low-stock and out-of-stock statuses', async () => {
    // dye 4.5 <= min 5 -> low; shampoo 10 > 3 -> ok
    const s = ok(await app.call(ADMIN, 'inventory:summary'))
    assert.deepEqual([s.lowCount, s.outCount], [1, 0])
    assert.deepEqual(ok(await app.call(ADMIN, 'inventory:listProducts', { status: 'low' })).map((p) => p.name), ['Hair Dye Tube'])
    ok(await app.call(ADMIN, 'stock:adjust', { productId: ids.dye, mode: 'set', quantity: '0', reasonCode: 'expired', note: 'Batch expired' }))
    const s2 = ok(await app.call(ADMIN, 'inventory:summary'))
    assert.deepEqual([s2.lowCount, s2.outCount], [0, 1])
    assert.deepEqual(ok(await app.call(ADMIN, 'inventory:listProducts', { status: 'attention' })).map((p) => [p.name, p.status]), [['Hair Dye Tube', 'out']])
  })

  // ------------------------------------------------------------------ sales
  test('retail sale: own bill, price snapshot, stock movement — all in one transaction', async () => {
    const res = ok(await app.call(ADMIN, 'sales:create', { customerId: ids.customer, items: [{ productId: ids.shampoo, quantity: '2' }] }))
    ids.sale1 = res.sale.id
    assert.equal(res.checkout.amountDueMinor, 250000, 'checkout exception: amount due for this sale')
    assert.equal(res.sale.items[0].unitPriceMinor, undefined, 'no product price for Admin')
    assert.equal(res.sale.totalMinor, undefined, 'no bill total field for Admin (only checkout.amountDueMinor)')

    const bill = app.db.prepare('SELECT * FROM bills WHERE id = ?').get(ids.sale1)
    assert.deepEqual([bill.visit_id, bill.customer_id, bill.total_minor, bill.payment_status], [null, ids.customer, 250000, 'unpaid'])
    const line = app.db.prepare('SELECT * FROM bill_lines WHERE bill_id = ?').get(ids.sale1)
    assert.deepEqual([line.line_type, line.product_id, line.quantity_milli, line.unit_price_minor], ['product', ids.shampoo, 2000, 125000])
    const m = movements(ids.shampoo).at(-1)
    assert.deepEqual([m.movement_type, m.qty_change_milli, m.bill_line_id], ['sale', -2000, line.id])
    assert.equal(stock(ids.shampoo), 8000)
  })

  test('sales are refused for non-retail, inactive or insufficient stock — and nothing is written', async () => {
    const billsBefore = app.db.prepare('SELECT COUNT(*) n FROM bills').get().n
    const seqBefore = app.db.prepare("SELECT next_value FROM sequences WHERE name = 'bill_no'").get().next_value
    assert.equal(err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.developer, quantity: '1' }] })).code, 'VALIDATION', 'not a retail product')
    assert.equal(err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '9' }] })).code, 'CONFLICT', 'only 8 in stock')
    assert.equal(err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1', price: '1' }] })).code, 'VALIDATION', 'no client prices')
    // Multi-line sale where the SECOND line fails: the first line must not be sold either.
    ids.serum = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Serum', categoryId: ids.hairCare, unit: 'bottle', isRetail: true, retailPrice: '900' })).id
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.serum, quantity: '1' }] }))
    assert.equal(err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1' }, { productId: ids.serum, quantity: '2' }] })).code, 'CONFLICT')
    assert.equal(stock(ids.shampoo), 8000, 'rolled back')
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM bills').get().n, billsBefore)
    assert.equal(app.db.prepare("SELECT next_value FROM sequences WHERE name = 'bill_no'").get().next_value, seqBefore, 'bill numbers stay gap-free')

    // Inactive product: no sales and no receipts (backend and database).
    ok(await app.call(OWNER, 'inventory:updateProduct', { id: ids.serum, name: 'Serum', categoryId: ids.hairCare, unit: 'bottle', isRetail: true, retailPrice: '900', isActive: false }))
    assert.equal(err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.serum, quantity: '1' }] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'stock:receive', { items: [{ productId: ids.serum, quantity: '1' }] })).code, 'VALIDATION')
    const uid = app.db.prepare("SELECT id FROM users WHERE username = 'owner'").get().id
    assert.throws(
      () => app.db.prepare("INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, performed_by) VALUES (?, 'purchase', 1000, 1000, 2000, 'x', ?)").run(ids.serum, uid),
      /inactive or deleted products/
    )
    // ...but it can still be adjusted (e.g. to zero it before deletion).
    ok(await app.call(ADMIN, 'stock:adjust', { productId: ids.serum, mode: 'remove', quantity: '1', reasonCode: 'returned_to_supplier', note: 'Discontinued' }))
  })

  test('Admin cannot re-read amounts after checkout', async () => {
    const again = ok(await app.call(ADMIN, 'sales:get', { id: ids.sale1 }))
    assert.equal(again.totalMinor, undefined)
    assert.equal(again.checkout, undefined)
    const list = ok(await app.call(ADMIN, 'sales:list', {}))
    assert.ok(list.rows.every((s) => s.totalMinor === undefined && s.items.every((i) => i.unitPriceMinor === undefined)))
    const customer = ok(await app.call(ADMIN, 'customers:get', { id: ids.customer }))
    assert.equal(customer.totalBilledMinor, undefined)
    const owner = ok(await app.call(OWNER, 'sales:get', { id: ids.sale1 }))
    assert.equal(owner.totalMinor, 250000)
  })

  test('voiding a sale (Super Admin) restores stock and voids the bill; once only', async () => {
    assert.equal(err(await app.call(ADMIN, 'sales:void', { id: ids.sale1, reason: 'x' })).code, 'FORBIDDEN')
    assert.equal(err(await app.call(OWNER, 'sales:void', { id: ids.sale1 })).code, 'VALIDATION', 'reason required')
    const v = ok(await app.call(OWNER, 'sales:void', { id: ids.sale1, reason: 'Customer returned unopened' }))
    assert.equal(v.status, 'void')
    assert.equal(stock(ids.shampoo), 10000)
    const m = movements(ids.shampoo).at(-1)
    assert.deepEqual([m.movement_type, m.qty_change_milli, m.qty_before_milli, m.qty_after_milli], ['sale_reversal', 2000, 8000, 10000])
    assert.equal(err(await app.call(OWNER, 'sales:void', { id: ids.sale1, reason: 'again' })).code, 'CONFLICT')
    assert.equal(stock(ids.shampoo), 10000)
  })

  test('a sale with payments cannot be voided', async () => {
    const res = ok(await app.call(OWNER, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1' }] }))
    const uid = app.db.prepare("SELECT id FROM users WHERE username = 'owner'").get().id
    rawPayment(app.db, res.sale.id, 125000, uid)
    assert.match(err(await app.call(OWNER, 'sales:void', { id: res.sale.id, reason: 'x' })).message, /recorded payments/)
  })

  // ------------------------------------------------------------------ deletion
  test('deletion requires zero stock, never removes stock automatically, keeps history', async () => {
    const e = err(await app.call(OWNER, 'inventory:deleteProduct', { id: ids.shampoo, reason: 'Discontinued' }))
    assert.equal(e.code, 'CONFLICT')
    assert.match(e.message, /still has stock/)
    assert.equal(stock(ids.shampoo), 9000, 'stock untouched')
    assert.throws(() => app.db.prepare("UPDATE products SET deleted_at = 'now' WHERE id = ?").run(ids.shampoo), /only be deleted when its stock is zero/)

    const historyBefore = movements(ids.dye).length
    ok(await app.call(OWNER, 'inventory:deleteProduct', { id: ids.dye, reason: 'No longer stocked' })) // dye is at 0
    assert.equal(err(await app.call(ADMIN, 'inventory:getProduct', { id: ids.dye })).code, 'NOT_FOUND')
    assert.ok(!ok(await app.call(ADMIN, 'inventory:listProducts', { status: 'all' })).some((p) => p.id === ids.dye))
    assert.equal(movements(ids.dye).length, historyBefore, 'history kept')
    assert.ok(ok(await app.call(ADMIN, 'stock:movements', { productId: ids.dye })).count >= 4)
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'product.delete'").get().n, 1)
  })

  // ------------------------------------------------------------------ history & integrity
  test('movement history filters and the ledger is permanent', async () => {
    const all = ok(await app.call(ADMIN, 'stock:movements', {}))
    assert.ok(all.count >= 10)
    assert.ok(all.rows.every((r) => r.user && r.at && typeof r.beforeMilli === 'number' && typeof r.afterMilli === 'number'))
    const adj = ok(await app.call(ADMIN, 'stock:movements', { type: 'adjustment' }))
    assert.ok(adj.rows.every((r) => r.type === 'adjustment' && r.reasonCode))
    const sales = ok(await app.call(ADMIN, 'stock:movements', { type: 'sale' }))
    assert.ok(sales.rows.every((r) => r.reference?.kind === 'sale'))
    const users = ok(await app.call(ADMIN, 'stock:movementUsers'))
    assert.deepEqual(users.map((u) => u.name).sort(), ['Front Desk', 'Owner'])
    assert.throws(() => app.db.prepare('DELETE FROM stock_movements').run(), /append-only/)
    assert.throws(() => app.db.prepare("UPDATE stock_movements SET reason = 'x'").run(), /append-only/)
    // Every product's stored stock equals its ledger.
    const bad = app.db
      .prepare(`SELECT p.id FROM products p WHERE p.stock_qty_milli <> COALESCE((SELECT SUM(qty_change_milli) FROM stock_movements m WHERE m.product_id = p.id), 0)`)
      .all()
    assert.deepEqual(bad, [])
  })
})
