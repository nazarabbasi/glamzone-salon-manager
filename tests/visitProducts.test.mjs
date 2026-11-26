/**
 * Dynamic services and retail products bought during a visit.
 *
 * A visit with products writes, in ONE transaction: the visit + its service bill (as before)
 * and a separate retail bill linked to the visit (bills.linked_visit_id), produced by the same
 * code as Retail Sales. Every figure below is calculated by hand.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, rawPayment, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { createVisit } from '../src/main/services/visits.js'
import { localDate } from '../src/main/lib/localTime.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const moneyKeys = (obj) => JSON.stringify(obj).match(/"[A-Za-z]*(Minor|Price|Cost|Value|Total|billNo|saleNo)[A-Za-z]*"\s*:/g) ?? []

describe('visit products', () => {
  let app
  const ids = {}
  const count = (sql, ...a) => app.db.prepare(sql).get(...a).n
  const stock = (id) => app.db.prepare('SELECT stock_qty_milli AS t, in_use_milli AS u FROM products WHERE id = ?').get(id)
  const snapshot = () => ({
    visits: count('SELECT COUNT(*) n FROM visits'),
    bills: count('SELECT COUNT(*) n FROM bills'),
    moves: count('SELECT COUNT(*) n FROM stock_movements'),
    shampoo: stock(ids.shampoo).t,
    serum: stock(ids.serum).t
  })

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    ids.sarah = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Sarah Ahmed' })).id
    ids.ayesha = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
    const pcat = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Hair Care' })).id
    ids.shampoo = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: pcat, trackingType: 'container', unit: 'bottle', isRetail: true, retailPrice: '1250' })).id
    ids.serum = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Hair Serum', categoryId: pcat, trackingType: 'pieces', unit: 'piece', isRetail: true, retailPrice: '900' })).id
    ids.towel = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Towel', categoryId: pcat, trackingType: 'pieces', unit: 'piece' })).id
    ok(await app.call(OWNER, 'stock:receive', { items: [
      { productId: ids.shampoo, quantity: '5', lineCost: '3500' }, // Rs 700 each
      { productId: ids.serum, quantity: '3', lineCost: '1500' }, // Rs 500 each
      { productId: ids.towel, quantity: '10', lineCost: '1000' }
    ] }))
  })
  after(() => app.cleanup())

  test('owner manages the service catalogue; Admin sees only active services, never prices', async () => {
    const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    const nails = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Nails' })).id
    const skin = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Skincare' })).id
    const svc = async (name, categoryId, price, description) =>
      ok(await app.call(OWNER, 'catalog:createService', { name, categoryId, price, description })).id
    ids.haircut = await svc('Haircut', hair, '1500')
    ids.colour = await svc('Hair Coloring', hair, '6000', 'Full head')
    ids.manicure = await svc('Manicure', nails, '1200')
    ids.facial = await svc('Facial', skin, '3000')
    ids.retired = await svc('Old Treatment', skin, '999')
    ids.hina = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
    ids.zara = (await addEmployee(app, OWNER, { fullName: 'Zara' })).id
    // Edit name, category, price and description.
    const edited = ok(await app.call(OWNER, 'catalog:updateService', { id: ids.colour, name: 'Hair Colouring', categoryId: hair, price: '6500', description: 'Full head colour', isActive: true }))
    assert.deepEqual([edited.name, edited.priceMinor, edited.description], ['Hair Colouring', 650000, 'Full head colour'])
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.retired, name: 'Old Treatment', categoryId: skin, price: '999', isActive: false }))

    const list = ok(await app.call(ADMIN, 'catalog:listServices', {}))
    assert.deepEqual(list.map((s) => s.name).sort(), ['Facial', 'Hair Colouring', 'Haircut', 'Manicure'], 'deactivated service hidden')
    assert.deepEqual(list.flatMap(moneyKeys), [], 'no prices for Admin')
    assert.equal(ok(await app.call(ADMIN, 'catalog:listServices', { includeInactive: true })).length, 4, 'Admin cannot list inactive')
    for (const [ch, p] of [['catalog:createService', { name: 'X', categoryId: hair, price: '1' }], ['catalog:updateService', { id: ids.haircut, name: 'Haircut', categoryId: hair, price: '1', isActive: true }], ['catalog:createCategory', { name: 'Y' }]]) {
      assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
    }
    // A deactivated service cannot be booked.
    assert.equal(err(await app.call(ADMIN, 'visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.retired, staffId: ids.hina }] })).code, 'VALIDATION')
  })

  test('one visit: four services with different stylists plus two products — one transaction, two linked bills', async () => {
    const before = snapshot()
    const v = ok(await app.call(ADMIN, 'visits:create', {
      customerId: ids.sarah,
      services: [
        { serviceId: ids.haircut, staffId: ids.hina },
        { serviceId: ids.colour, staffId: ids.zara },
        { serviceId: ids.manicure, staffId: ids.zara },
        { serviceId: ids.facial, staffId: ids.hina }
      ],
      products: [{ productId: ids.shampoo, quantity: '2' }, { productId: ids.serum, quantity: '1' }]
    }))
    ids.visit = v.id
    // Services 1,500 + 6,500 + 1,200 + 3,000 = 12,200; products 2 x 1,250 + 900 = 3,400.
    assert.deepEqual(v.checkout, { amountDueMinor: 1560000 }, 'one amount covering both bills')
    assert.deepEqual(moneyKeys({ ...v, checkout: undefined }), [], 'nothing else in money for Admin')
    assert.deepEqual(v.services.map((s) => [s.serviceName, s.staffName]), [['Haircut', 'Hina'], ['Hair Colouring', 'Zara'], ['Manicure', 'Zara'], ['Facial', 'Hina']])
    assert.deepEqual(v.productSale.items.map((i) => [i.productName, i.quantityMilli]), [['Shampoo', 2000], ['Hair Serum', 1000]])

    const after = snapshot()
    assert.deepEqual(
      [after.visits - before.visits, after.bills - before.bills, after.moves - before.moves, before.shampoo - after.shampoo, before.serum - after.serum],
      [1, 2, 2, 2000, 1000],
      'one visit, two bills, exactly one stock movement per product'
    )
    const bills = app.db.prepare('SELECT visit_id, linked_visit_id, customer_id, total_minor FROM bills WHERE visit_id = ? OR linked_visit_id = ? ORDER BY id').all(v.id, v.id)
    assert.deepEqual(bills.map((b) => ({ ...b })), [
      { visit_id: v.id, linked_visit_id: null, customer_id: ids.sarah, total_minor: 1220000 },
      { visit_id: null, linked_visit_id: v.id, customer_id: ids.sarah, total_minor: 340000 }
    ])
    const owner = ok(await app.call(OWNER, 'visits:get', { id: v.id }))
    assert.deepEqual([owner.bill.totalMinor, owner.productSale.totalMinor, owner.productSale.items[0].unitPriceMinor], [1220000, 340000, 125000])
    const sale = ok(await app.call(OWNER, 'sales:get', { id: owner.productSale.id }))
    assert.equal(sale.linkedVisitId, v.id)
  })

  test('Admin never receives the product sale total, service prices or product prices for a visit', async () => {
    const v = ok(await app.call(ADMIN, 'visits:get', { id: ids.visit }))
    assert.deepEqual(Object.keys(v.productSale).sort(), ['id', 'items', 'status'], 'no total, sale number or payment status')
    assert.deepEqual(Object.keys(v.productSale.items[0]).sort(), ['productId', 'productName', 'quantityMilli', 'unit'])
    assert.deepEqual(Object.keys(v.services[0]).sort(), ['id', 'serviceId', 'serviceName', 'staffId', 'staffName'])
    assert.equal(v.bill, undefined)
    const list = ok(await app.call(ADMIN, 'visits:list', {}))
    assert.deepEqual(list.rows.flatMap(moneyKeys), [])
    const sale = ok(await app.call(ADMIN, 'sales:get', { id: v.productSale.id }))
    // Read directly, the linked sale carries quantities and its sale number (shown to Admins since Phase 5), never amounts.
    assert.deepEqual(moneyKeys(sale).filter((k) => !k.includes('saleNo')), [], 'no amounts on the linked sale either')
    assert.deepEqual(Object.keys(sale.items[0]).sort(), ['productId', 'productName', 'quantityMilli', 'unit'])
    const cust = ok(await app.call(ADMIN, 'customers:get', { id: ids.sarah }))
    assert.deepEqual(moneyKeys(cust), [])
    // The owner sees everything.
    const o = ok(await app.call(OWNER, 'visits:get', { id: ids.visit }))
    assert.deepEqual([o.productSale.totalMinor, o.productSale.items[1].unitPriceMinor, o.services[1].priceMinor], [340000, 90000, 650000])
  })

  test('product problems roll back the whole visit — nothing is written', async () => {
    ok(await app.call(ADMIN, 'stock:use', { productId: ids.shampoo, action: 'open', quantity: '2' })) // 1 Available, 2 In Use
    const s0 = snapshot()
    const base = { customerId: ids.ayesha, services: [{ serviceId: ids.haircut, staffId: ids.hina }] }
    const e = err(await app.call(ADMIN, 'visits:create', { ...base, products: [{ productId: ids.shampoo, quantity: '2' }] }))
    assert.equal(e.code, 'CONFLICT')
    assert.match(e.message, /Available stock of Shampoo: only 1 bottle available/, 'In Use bottles are never sold')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, products: [{ productId: ids.towel, quantity: '1' }] })).code, 'VALIDATION', 'not a retail product')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, products: [{ productId: ids.serum, quantity: '1.5' }] })).code, 'VALIDATION', 'whole pieces')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, products: [{ productId: ids.serum, quantity: '1' }, { productId: ids.serum, quantity: '1' }] })).code, 'VALIDATION', 'duplicate product')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, products: [{ productId: ids.serum, quantity: '0' }] })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, products: 'shampoo' })).code, 'VALIDATION')
    assert.equal(err(await app.call(ADMIN, 'visits:create', { ...base, products: [{ productId: ids.serum, quantity: '1', price: '1' }] })).code, 'VALIDATION', 'no price field accepted')
    assert.deepEqual(snapshot(), s0, 'no visit, bill or stock change')
    // Without permission to sell, products are refused (Admin holds it today; enforced in the service).
    assert.throws(() => createVisit(app.db, { id: 2, role: 'admin' }, { ...base, products: [{ productId: ids.serum, quantity: '1' }] }, { canSell: false }), /permission to sell/)
    // A visit without products has no linked sale, as before.
    const plain = ok(await app.call(ADMIN, 'visits:create', base))
    assert.equal(plain.productSale, null)
    assert.deepEqual(plain.checkout, { amountDueMinor: 150000 })
    ids.plainVisit = plain.id
  })

  test('combined checkout: both bills are offered and paid together in one receipt', async () => {
    const open = ok(await app.call(ADMIN, 'checkout:openBills', { customerId: ids.sarah }))
    const mine = open.filter((b) => b.visitId === ids.visit || b.linkedVisitId === ids.visit)
    assert.equal(mine.length, 2, 'the checkout link selects the visit bill and its products')
    assert.deepEqual(open.flatMap(moneyKeys), [])
    const q = ok(await app.call(ADMIN, 'checkout:quote', { billIds: mine.map((b) => b.id) }))
    assert.equal(q.amountDueMinor, 1560000)
    const r = ok(await app.call(ADMIN, 'checkout:collect', { billIds: mine.map((b) => b.id), tenders: [{ method: 'cash', amount: '15600' }], cashReceived: '16000' }))
    assert.deepEqual([r.collectedMinor, r.remainingMinor, r.changeMinor], [1560000, 0, 40000])
    const statuses = app.db.prepare('SELECT payment_status FROM bills WHERE visit_id = ? OR linked_visit_id = ?').all(ids.visit, ids.visit).map((b) => b.payment_status)
    assert.deepEqual(statuses, ['paid', 'paid'])
    assert.equal(count('SELECT COUNT(*) n FROM payment_receipts'), 1, 'one receipt')
  })

  test('reports count services and products exactly once', async () => {
    const today = localDate()
    const r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    assert.equal(r.summary.serviceRevenueMinor, 1220000 + 150000)
    assert.equal(r.summary.retailRevenueMinor, 340000)
    assert.equal(r.summary.revenueMinor, 1220000 + 150000 + 340000)
    assert.equal(r.summary.cogsMinor, 2 * 70000 + 50000, 'weighted average cost of the products sold')
    assert.equal(r.summary.visitBillCount, 2)
    assert.equal(r.summary.retailBillCount, 1)
    assert.equal(r.collections.totalMinor, 1560000)
    assert.equal(r.staff.reduce((s, x) => s + x.revenueMinor, 0), 1220000 + 150000, 'staff performance covers services only')
  })

  test('later price changes never change past bills', async () => {
    const hair = app.db.prepare('SELECT category_id FROM services WHERE id = ?').get(ids.haircut).category_id
    ok(await app.call(OWNER, 'catalog:updateService', { id: ids.haircut, name: 'Haircut', categoryId: hair, price: '2000', isActive: true }))
    const p = ok(await app.call(OWNER, 'inventory:getProduct', { id: ids.shampoo }))
    ok(await app.call(OWNER, 'inventory:updateProduct', { id: ids.shampoo, name: 'Shampoo', categoryId: p.categoryId, unit: 'bottle', isRetail: true, retailPrice: '1500', isActive: true }))
    const v = ok(await app.call(OWNER, 'visits:get', { id: ids.visit }))
    assert.equal(v.services[0].priceMinor, 150000)
    assert.equal(v.bill.totalMinor, 1220000)
    assert.deepEqual([v.productSale.items[0].unitPriceMinor, v.productSale.totalMinor], [125000, 340000])
    const fresh = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.haircut, staffId: ids.hina }], products: [{ productId: ids.serum, quantity: '1' }] }))
    assert.deepEqual(fresh.checkout, { amountDueMinor: 200000 + 90000 }, 'new visits use the new price')
    ids.freshVisit = fresh.id
  })

  test('Admin visit corrections cannot change products or move a visit with products to another customer', async () => {
    const v = ok(await app.call(ADMIN, 'visits:get', { id: ids.freshVisit }))
    const payload = (extra) => ({ id: v.id, reason: 'Fix', customerId: ids.ayesha, notes: null, services: v.services.map((s) => ({ lineId: s.id, serviceId: s.serviceId, staffId: s.staffId })), ...extra })
    const e = err(await app.call(ADMIN, 'visits:correct', payload({ customerId: ids.sarah })))
    assert.equal(e.code, 'CONFLICT')
    assert.match(e.message, /includes a product sale/)
    assert.equal(err(await app.call(ADMIN, 'visits:correct', payload({ products: [] }))).code, 'VALIDATION', 'products are not part of a correction')
    // Services can still be corrected; the product sale is untouched.
    ok(await app.call(ADMIN, 'visits:correct', payload({ services: [{ lineId: v.services[0].id, serviceId: ids.haircut, staffId: ids.zara }] })))
    const after = ok(await app.call(OWNER, 'visits:get', { id: v.id }))
    assert.equal(after.services[0].staffName, 'Zara')
    assert.equal(after.productSale.totalMinor, 90000)
  })

  test('cancelling a visit voids its unpaid product sale and restores stock — together', async () => {
    const serumBefore = stock(ids.serum).t
    assert.equal(err(await app.call(ADMIN, 'visits:cancel', { id: ids.freshVisit, reason: 'x' })).code, 'FORBIDDEN', 'owner only')
    const v = ok(await app.call(OWNER, 'visits:cancel', { id: ids.freshVisit, reason: 'Customer left' }))
    assert.equal(v.status, 'cancelled')
    assert.equal(v.productSale.status, 'void')
    assert.equal(stock(ids.serum).t, serumBefore + 1000, 'stock restored')
    const rev = app.db.prepare("SELECT reason FROM stock_movements WHERE movement_type = 'sale_reversal' ORDER BY id DESC LIMIT 1").get()
    assert.match(rev.reason, /Visit cancelled: Customer left/)
    const audits = app.db.prepare("SELECT action, details FROM audit_log WHERE action IN ('visit.cancel', 'sale.void') ORDER BY id DESC LIMIT 2").all()
    assert.deepEqual(audits.map((a) => a.action).sort(), ['sale.void', 'visit.cancel'])
    assert.ok(JSON.parse(audits.find((a) => a.action === 'visit.cancel').details).productSaleNo)

    // With a payment on the product sale, cancellation is refused and nothing changes.
    const paid = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.ayesha, services: [{ serviceId: ids.manicure, staffId: ids.zara }], products: [{ productId: ids.serum, quantity: '1' }] }))
    const saleId = app.db.prepare('SELECT id FROM bills WHERE linked_visit_id = ?').get(paid.id).id
    rawPayment(app.db, saleId, 10000, OWNER)
    const before = snapshot()
    assert.match(err(await app.call(OWNER, 'visits:cancel', { id: paid.id, reason: 'x' })).message, /products bought in this visit have recorded payments/)
    assert.deepEqual(snapshot(), before)
    assert.equal(ok(await app.call(OWNER, 'visits:get', { id: paid.id })).status, 'completed')
  })

  test('database rules for visit-linked sales', async () => {
    const visit = app.db.prepare('SELECT id, customer_id FROM visits WHERE id = ?').get(ids.plainVisit) // Ayesha, no products
    const ins = (visitId, linked, customer) =>
      app.db
        .prepare("INSERT INTO bills (bill_no, visit_id, linked_visit_id, customer_id, bill_at, created_by) VALUES (?, ?, ?, ?, 'now', 1)")
        .run(`T-${Math.random()}`, visitId, linked, customer)
    assert.throws(() => ins(null, visit.id, ids.sarah), /same customer/, 'other customer')
    assert.throws(() => ins(null, visit.id, null), /same customer/, 'no customer')
    assert.throws(() => ins(ids.visit, visit.id, visit.customer_id), /same customer|UNIQUE/, 'a service bill cannot be linked')
    assert.throws(() => ins(null, ids.visit, ids.sarah), /UNIQUE/, 'one product sale per visit')
    const linked = app.db.prepare('SELECT id FROM bills WHERE linked_visit_id = ?').get(ids.visit).id
    assert.throws(() => app.db.prepare('UPDATE bills SET linked_visit_id = NULL WHERE id = ?').run(linked), /cannot be changed/)
    assert.throws(() => app.db.prepare('UPDATE bills SET customer_id = ? WHERE id = ?').run(ids.ayesha, linked), /cannot be changed/)
    assert.throws(() => app.db.prepare('UPDATE visits SET customer_id = ? WHERE id = ?').run(ids.ayesha, ids.visit), /includes a product sale/)
  })
})
