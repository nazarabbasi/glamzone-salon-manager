/**
 * Payments & checkout: split payments, partial payments across several bills, no
 * overpayment, owner-only void/correct, and the Admin's limited view.
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'

const OWNER = 1
const ADMIN = 2
const err = (res) => {
  assert.equal(res.ok, false, 'expected an error')
  return res.error
}

describe('payments and checkout', () => {
  let app
  const ids = {}
  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    const scat = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ids.cut = ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: scat, price: '1500' })).id
    ids.facial = ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: scat, price: '3000' })).id
    ids.staff = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
    const pcat = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Care' })).id
    ids.shampoo = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: pcat, unit: 'bottle', minStock: '0', isRetail: true, retailPrice: '1250' })).id
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.shampoo, quantity: '20', lineCost: '14000' }] }))
    ids.ayesha = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan', phone: '0300-1234567' })).id
    ids.maria = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Maria Siddiqui' })).id
  })
  after(() => app.cleanup())

  const visit = async (customerId, services = [ids.cut]) =>
    ok(await app.call(ADMIN, 'visits:create', { customerId, services: services.map((serviceId) => ({ serviceId, staffId: ids.staff })) }))
  const billOfVisit = (visitId) => app.db.prepare('SELECT * FROM bills WHERE visit_id = ?').get(visitId)
  const bill = (id) => app.db.prepare('SELECT * FROM bills WHERE id = ?').get(id)

  test('new visit returns only its own amount due; open bills list carries no amounts for Admin', async () => {
    const v = await visit(ids.ayesha, [ids.cut, ids.facial])
    assert.deepEqual(v.checkout, { amountDueMinor: 450000 })
    assert.equal(v.bill, undefined)
    const open = ok(await app.call(ADMIN, 'checkout:openBills', { customerId: ids.ayesha }))
    assert.equal(open.length, 1)
    assert.deepEqual(Object.keys(open[0]).sort(), ['at', 'customerId', 'customerName', 'docNo', 'id', 'items', 'kind', 'linkedVisitId', 'status', 'visitId'])
    assert.deepEqual(open[0].items, ['Haircut', 'Facial'])
    const ownerOpen = ok(await app.call(OWNER, 'checkout:openBills', { customerId: ids.ayesha }))
    assert.equal(ownerOpen[0].dueMinor, 450000)
    ids.v1 = v.id
  })

  test('split payment (cash + card) in one collection, with change for cash', async () => {
    const b = billOfVisit(ids.v1)
    const q = ok(await app.call(ADMIN, 'checkout:quote', { billIds: [b.id] }))
    assert.deepEqual(q, { amountDueMinor: 450000 })
    // The quote is recorded in the audit log.
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'checkout.amount_viewed' AND username = 'frontdesk'").get().n, 1)

    const r = ok(await app.call(ADMIN, 'checkout:collect', {
      billIds: [b.id],
      tenders: [{ method: 'cash', amount: '2500' }, { method: 'card', amount: '2000', reference: 'VISA 4242' }],
      cashReceived: '3000'
    }))
    assert.deepEqual(
      { ...r, documents: undefined, receiptId: undefined },
      { receiptNo: 'RC-000001', collectedMinor: 450000, remainingMinor: 0, changeMinor: 50000, printing: { printerSet: false, auto: false }, documents: undefined, receiptId: undefined }
    )
    assert.ok(Number.isInteger(r.receiptId))
    assert.deepEqual(r.documents, [{ docNo: b.bill_no, status: 'paid' }])
    assert.equal(bill(b.id).payment_status, 'paid')
    const rows = app.db.prepare('SELECT method, amount_minor, reference FROM payments WHERE bill_id = ? ORDER BY id').all(b.id)
    assert.deepEqual(rows.map((x) => ({ ...x })), [
      { method: 'cash', amount_minor: 250000, reference: null },
      { method: 'card', amount_minor: 200000, reference: 'VISA 4242' }
    ])
    // A fully paid bill disappears from the open list and cannot be quoted again (no history for Admin).
    assert.equal(ok(await app.call(ADMIN, 'checkout:openBills', { customerId: ids.ayesha })).length, 0)
    assert.match(err(await app.call(ADMIN, 'checkout:quote', { billIds: [b.id] })).message, /already fully paid/)
  })

  test('partial payment across several bills of one customer is applied oldest first', async () => {
    const v1 = await visit(ids.maria, [ids.cut]) // 1500
    const sale = ok(await app.call(ADMIN, 'sales:create', { customerId: ids.maria, items: [{ productId: ids.shampoo, quantity: '2' }] })) // 2500
    const v2 = await visit(ids.maria, [ids.facial]) // 3000
    const open = ok(await app.call(ADMIN, 'checkout:openBills', { customerId: ids.maria }))
    assert.deepEqual(open.map((o) => o.kind), ['visit', 'retail', 'visit'])
    const billIds = open.map((o) => o.id).reverse() // order sent does not matter
    assert.equal(ok(await app.call(ADMIN, 'checkout:quote', { billIds })).amountDueMinor, 700000)

    const r = ok(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'online', amount: '3000', reference: 'JazzCash 123' }] }))
    assert.equal(r.collectedMinor, 300000)
    assert.equal(r.remainingMinor, 400000)
    assert.equal(r.changeMinor, 0)
    assert.equal(billOfVisit(v1.id).payment_status, 'paid') // 1500 of 3000
    assert.equal(bill(sale.sale.id).payment_status, 'partial') // 1500 of 2500
    assert.equal(billOfVisit(v2.id).payment_status, 'unpaid')

    // Still listed as open (paid one gone), statuses but no amounts.
    const still = ok(await app.call(ADMIN, 'checkout:openBills', { customerId: ids.maria }))
    assert.deepEqual(still.map((o) => o.status), ['partial', 'unpaid'])
    assert.equal(ok(await app.call(ADMIN, 'checkout:quote', { billIds: still.map((o) => o.id) })).amountDueMinor, 400000)
    ids.mariaReceipt = app.db.prepare("SELECT id FROM payment_receipts WHERE receipt_no = ?").get(r.receiptNo).id
    ids.mariaOpen = still.map((o) => o.id)
  })

  test('overpayment, advances and invalid tenders are refused', async () => {
    const billIds = ids.mariaOpen
    const over = err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cash', amount: '4000.01' }] }))
    assert.equal(over.code, 'CONFLICT')
    assert.match(over.message, /more than the amount due/)
    assert.match(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cash', amount: '0' }] })).message, /more than zero/)
    assert.match(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cash', amount: '10' }, { method: 'cash', amount: '10' }] })).message, /once per collection/)
    assert.match(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cheque', amount: '10' }] })).message, /Payment method/)
    assert.match(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'card', amount: '10' }], cashReceived: '20' })).message, /only be entered with a cash payment/)
    assert.match(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cash', amount: '100' }], cashReceived: '50' })).message, /less than the cash amount/)
    assert.match(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cash', amount: '10', reference: 'x' }] })).message, /reference/)
    assert.equal(err(await app.call(ADMIN, 'checkout:collect', { billIds, tenders: [{ method: 'cash', amount: '10' }], amount: '5' })).code, 'VALIDATION')
    // Nothing was recorded by any refused attempt.
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM payment_receipts').get().n, 2)
  })

  test('bills of different customers cannot be combined; walk-in sales are paid one at a time', async () => {
    const a = ok(await app.call(ADMIN, 'checkout:openBills', { customerId: ids.maria }))[0].id
    const v = await visit(ids.ayesha)
    const b = billOfVisit(v.id).id
    assert.match(err(await app.call(ADMIN, 'checkout:quote', { billIds: [a, b] })).message, /same customer/)
    const w1 = ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1' }] })).sale.id
    const w2 = ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1' }] })).sale.id
    assert.match(err(await app.call(ADMIN, 'checkout:quote', { billIds: [w1, w2] })).message, /one at a time/)
    const walkIns = ok(await app.call(ADMIN, 'checkout:openBills', { walkIn: true }))
    assert.deepEqual(walkIns.map((x) => x.id), [w1, w2])
    ok(await app.call(ADMIN, 'checkout:collect', { billIds: [w1], tenders: [{ method: 'cash', amount: '1250' }] }))
    assert.equal(bill(w1).payment_status, 'paid')
    assert.match(err(await app.call(ADMIN, 'checkout:quote', { billIds: [a, a] })).message, /twice/)
    assert.equal(err(await app.call(ADMIN, 'checkout:openBills', {})).code, 'VALIDATION')
  })

  test('void and cancelled bills cannot be paid', async () => {
    const sale = ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.shampoo, quantity: '1' }] })).sale.id
    ok(await app.call(OWNER, 'sales:void', { id: sale, reason: 'Mistake' }))
    assert.match(err(await app.call(ADMIN, 'checkout:quote', { billIds: [sale] })).message, /cancelled/)
  })

  test('Admin cannot see, void or correct collections; cannot correct a paid visit', async () => {
    for (const [ch, p] of [
      ['payments:list', {}],
      ['payments:get', { id: 1 }],
      ['payments:void', { id: 1, reason: 'x' }],
      ['payments:correct', { id: 1, reason: 'x', billIds: [1], tenders: [{ method: 'cash', amount: '1' }] }],
      ['bills:get', { id: 1 }],
      ['finance:outstanding', {}]
    ]) {
      assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
    }
    const v = ok(await app.call(ADMIN, 'visits:get', { id: ids.v1 }))
    assert.equal(v.canCorrect, false)
  })

  test('Super Admin voids a collection: bills become unpaid again, history kept', async () => {
    const before = ok(await app.call(OWNER, 'payments:get', { id: ids.mariaReceipt }))
    assert.equal(before.allocations.length, 2)
    const r = ok(await app.call(OWNER, 'payments:void', { id: ids.mariaReceipt, reason: 'Entered on wrong day' }))
    assert.equal(r.isVoid, true)
    assert.equal(r.voidReason, 'Entered on wrong day')
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM payments WHERE receipt_id = ? AND is_void = 1').get(ids.mariaReceipt).n, 2)
    const open = ok(await app.call(OWNER, 'checkout:openBills', { customerId: ids.maria }))
    assert.deepEqual(open.map((o) => o.status), ['unpaid', 'unpaid', 'unpaid'])
    assert.match(err(await app.call(OWNER, 'payments:void', { id: ids.mariaReceipt, reason: 'again' })).message, /already void/)
    assert.equal(err(await app.call(OWNER, 'payments:void', { id: ids.mariaReceipt })).code, 'VALIDATION', 'reason required')
    const a = app.db.prepare("SELECT details FROM audit_log WHERE action = 'payment.void'").get()
    assert.match(a.details, /wrong day/)
  })

  test('Super Admin corrects a collection: original voided, new linked collection entered', async () => {
    const v = await visit(ids.ayesha, [ids.facial]) // 3000
    const b = billOfVisit(v.id).id
    const first = ok(await app.call(ADMIN, 'checkout:collect', { billIds: [b], tenders: [{ method: 'card', amount: '3000' }] }))
    const firstId = app.db.prepare('SELECT id FROM payment_receipts WHERE receipt_no = ?').get(first.receiptNo).id
    // It was actually cash.
    const corrected = ok(await app.call(OWNER, 'payments:correct', {
      id: firstId,
      reason: 'Customer paid cash, not card',
      billIds: [b],
      tenders: [{ method: 'cash', amount: '3000' }],
      cashReceived: '5000'
    }))
    assert.equal(corrected.replacesReceiptNo, first.receiptNo)
    assert.equal(corrected.changeMinor, 200000)
    assert.deepEqual(corrected.methods, [{ method: 'cash', amountMinor: 300000 }])
    const orig = ok(await app.call(OWNER, 'payments:get', { id: firstId }))
    assert.equal(orig.isVoid, true)
    assert.equal(orig.replacedByReceiptNo, corrected.receiptNo)
    assert.equal(bill(b).payment_status, 'paid')
    // Only one correction per voided collection; a correction must stay with the same customer.
    assert.equal(err(await app.call(OWNER, 'payments:correct', { id: firstId, reason: 'x', billIds: [b], tenders: [{ method: 'cash', amount: '1' }] })).code, 'CONFLICT')
    const other = ok(await app.call(OWNER, 'checkout:openBills', { customerId: ids.maria }))[0].id
    const correctedId = app.db.prepare('SELECT id FROM payment_receipts WHERE receipt_no = ?').get(corrected.receiptNo).id
    assert.match(
      err(await app.call(OWNER, 'payments:correct', { id: correctedId, reason: 'x', billIds: [other], tenders: [{ method: 'cash', amount: '1' }] })).message,
      /same customer/
    )
    // The failed correction rolled back entirely: the corrected collection is still valid.
    assert.equal(ok(await app.call(OWNER, 'payments:get', { id: correctedId })).isVoid, false)
  })

  test('a failed correction leaves the original collection intact', async () => {
    const v = await visit(ids.ayesha, [ids.cut])
    const b = billOfVisit(v.id).id
    const r = ok(await app.call(ADMIN, 'checkout:collect', { billIds: [b], tenders: [{ method: 'cash', amount: '1500' }] }))
    const id = app.db.prepare('SELECT id FROM payment_receipts WHERE receipt_no = ?').get(r.receiptNo).id
    assert.match(err(await app.call(OWNER, 'payments:correct', { id, reason: 'x', billIds: [b], tenders: [{ method: 'cash', amount: '1500.01' }] })).message, /more than the amount due/)
    assert.equal(ok(await app.call(OWNER, 'payments:get', { id })).isVoid, false)
    assert.equal(bill(b).payment_status, 'paid')
  })

  test('payments block voiding a sale and cancelling a visit until they are voided', async () => {
    const s = ok(await app.call(ADMIN, 'sales:create', { customerId: ids.ayesha, items: [{ productId: ids.shampoo, quantity: '1' }] })).sale.id
    const r = ok(await app.call(ADMIN, 'checkout:collect', { billIds: [s], tenders: [{ method: 'cash', amount: '500' }] }))
    assert.match(err(await app.call(OWNER, 'sales:void', { id: s, reason: 'x' })).message, /payments/)
    const id = app.db.prepare('SELECT id FROM payment_receipts WHERE receipt_no = ?').get(r.receiptNo).id
    ok(await app.call(OWNER, 'payments:void', { id, reason: 'Refunded' }))
    ok(await app.call(OWNER, 'sales:void', { id: s, reason: 'Returned' }))
  })

  test('the owner cannot move a paid visit to another customer', async () => {
    const v = await visit(ids.ayesha, [ids.cut])
    const b = billOfVisit(v.id).id
    ok(await app.call(ADMIN, 'checkout:collect', { billIds: [b], tenders: [{ method: 'cash', amount: '100' }] }))
    const full = ok(await app.call(OWNER, 'visits:get', { id: v.id }))
    const res = err(await app.call(OWNER, 'visits:correct', {
      id: v.id, reason: 'x', customerId: ids.maria, notes: null,
      services: full.services.map((s) => ({ lineId: s.id, serviceId: s.serviceId, staffId: s.staffId }))
    }))
    assert.match(res.message, /customer cannot be changed/)
  })

  test('payment list, bill detail and outstanding report for the owner', async () => {
    const list = ok(await app.call(OWNER, 'payments:list', {}))
    assert.ok(list.count >= 6)
    assert.ok(list.rows.some((r) => r.isVoid))
    const voidOnly = ok(await app.call(OWNER, 'payments:list', { status: 'void' }))
    assert.ok(voidOnly.rows.every((r) => r.isVoid))
    const cash = ok(await app.call(OWNER, 'payments:list', { method: 'online' }))
    assert.ok(cash.rows.every((r) => r.allocations.some((a) => a.method === 'online')))
    const search = ok(await app.call(OWNER, 'payments:list', { query: 'maria' }))
    assert.ok(search.rows.length >= 1 && search.rows.every((r) => r.customerName === 'Maria Siddiqui'))

    const b = billOfVisit(ids.v1).id
    const detail = ok(await app.call(OWNER, 'bills:get', { id: b }))
    assert.equal(detail.paidMinor, 450000)
    assert.equal(detail.dueMinor, 0)
    assert.equal(detail.payments.length, 2)
    assert.equal(detail.lines.length, 2)

    const o = ok(await app.call(OWNER, 'finance:outstanding', {}))
    const maria = o.customers.find((c) => c.customerName === 'Maria Siddiqui')
    assert.equal(maria.dueMinor, 700000)
    assert.equal(maria.billCount, 3)
    assert.equal(maria.aging.d0_7, 700000)
    assert.ok(o.customers.some((c) => c.customerName === 'Walk-in sales'))
    assert.equal(o.totals.dueMinor, o.customers.reduce((s, c) => s + c.dueMinor, 0))
  })

  test('Admin dashboard counter is a count only', async () => {
    const d = ok(await app.call(ADMIN, 'dashboard:summary', { dayStart: new Date(Date.now() - 864e5).toISOString(), dayEnd: new Date(Date.now() + 864e5).toISOString() }))
    assert.equal(typeof d.openCheckoutCount, 'number')
    assert.ok(d.openCheckoutCount >= 3)
  })
})
