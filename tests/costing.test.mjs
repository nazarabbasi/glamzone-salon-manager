/**
 * Weighted average cost engine: COGS, service supplies, losses, valuation, and how late
 * cost entry recalculates history. All movements go through the real routes.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { replayLedger, periodCosts, stockValuation, uncostedReceiptLines } from '../src/main/services/costing.js'
import { localDayStartIso, localDate, addDays, weekStart, bucketsBetween, periodBounds } from '../src/main/lib/localTime.js'

const OWNER = 1
const ALL_TIME = { startIso: '2000-01-01T00:00:00.000Z', endIso: '2999-01-01T00:00:00.000Z' }

describe('weighted average costing', () => {
  let app
  let cat
  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    cat = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Care' })).id
  })
  after(() => app.cleanup())

  const product = async (name, extra = {}) =>
    ok(await app.call(OWNER, 'inventory:createProduct', { name, categoryId: cat, unit: 'pc', minStock: '0', isRetail: true, retailPrice: '1000', ...extra })).id
  const receive = async (productId, quantity, lineCost) =>
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId, quantity, ...(lineCost !== undefined ? { lineCost } : {}) }] })).receiptId
  const sell = async (productId, quantity) => ok(await app.call(OWNER, 'sales:create', { items: [{ productId, quantity }] })).sale.id
  const adjust = async (productId, mode, quantity, reasonCode) =>
    ok(await app.call(OWNER, 'stock:adjust', { productId, mode, quantity, reasonCode, note: 'test' }))
  const value = (productId) => stockValuation(app.db).byProduct.get(productId)
  const costsFor = (productId) => {
    const r = replayLedger(app.db)
    const mine = { movements: r.movements.filter((m) => m.productId === productId), products: r.products }
    return periodCosts(app.db, ALL_TIME, mine)
  }

  test('purchases at different costs are averaged; sales take the average', async () => {
    const p = await product('Serum')
    await receive(p, '10', '1000') // Rs 100 each
    await receive(p, '10', '3000') // Rs 300 each -> average Rs 200
    await sell(p, '5')
    const c = costsFor(p)
    assert.equal(c.cogsMinor, 100000, '5 x Rs 200')
    assert.deepEqual(value(p), { qty: 15000, value: 300000, provisional: false })
    // Buying stock is not a profit-and-loss item.
    assert.equal(c.suppliesMinor + c.lossesMinor, 0)
  })

  test('rounding never accumulates: selling everything removes exactly the full value', async () => {
    const p = await product('Clips')
    await receive(p, '3', '100') // Rs 33.333... each
    await sell(p, '1')
    await sell(p, '1')
    await sell(p, '1')
    assert.equal(costsFor(p).cogsMinor, 10000)
    assert.deepEqual(value(p), { qty: 0, value: 0, provisional: false })
  })

  test('salon use is a service supply; damage/expiry/loss are losses; supplier returns have no profit effect', async () => {
    const p = await product('Hair colour', { isRetail: false, retailPrice: undefined })
    await receive(p, '10', '5000') // Rs 500 each
    await adjust(p, 'remove', '2', 'salon_use')
    await adjust(p, 'remove', '1', 'damaged')
    await adjust(p, 'remove', '1', 'expired')
    await adjust(p, 'remove', '1', 'returned_to_supplier')
    await adjust(p, 'set', '6', 'count_correction') // counted 6, system had 5: gain of 1 at average
    const c = costsFor(p)
    assert.equal(c.suppliesMinor, 100000)
    assert.equal(c.lossesByReason.damaged, 50000)
    assert.equal(c.lossesByReason.expired, 50000)
    assert.equal(c.lossesByReason.count_correction, -50000, 'a count gain reduces losses')
    assert.equal(c.lossesMinor, 50000)
    assert.equal(c.supplierReturnsMinor, 50000)
    assert.equal(c.cogsMinor, 0)
    assert.deepEqual(value(p), { qty: 6000, value: 300000, provisional: false })
  })

  test('a voided sale is excluded from COGS and restores exactly the cost it removed', async () => {
    const p = await product('Mask')
    await receive(p, '4', '1000')
    const sale = await sell(p, '1')
    ok(await app.call(OWNER, 'sales:void', { id: sale, reason: 'Wrong item' }))
    assert.equal(costsFor(p).cogsMinor, 0)
    assert.deepEqual(value(p), { qty: 4000, value: 100000, provisional: false })
  })

  test('missing costs are provisional; entering them later recalculates history from that receipt on', async () => {
    const p = await product('Oil')
    await receive(p, '10', '2000') // costed: Rs 200 each
    await sell(p, '2') // before the uncosted receipt: Rs 400
    const pendingReceipt = await receive(p, '10') // NO cost yet
    await sell(p, '4')

    let c = costsFor(p)
    assert.equal(c.provisional, true, 'figures depending on an uncosted receipt are provisional')
    assert.ok(uncostedReceiptLines(app.db) >= 1)
    const cogsBefore = c.cogsMinor

    // Owner enters the real cost later: Rs 500 each.
    const rc = ok(await app.call(OWNER, 'stock:listReceipts', { costsPending: true })).rows.find((r) => r.id === pendingReceipt)
    ok(await app.call(OWNER, 'stock:setReceiptCosts', { receiptId: pendingReceipt, items: [{ itemId: rc.items[0].id, lineCost: '5000' }] }))

    c = costsFor(p)
    assert.equal(c.provisional, false, 'final once every cost is entered')
    // First sale unchanged (before the receipt): 2 x 200 = 400.
    // Then 8 @ 200 + 10 @ 500 = 6600 for 18 -> sale of 4 = round(6600 x 4/18) = 1466.67
    assert.equal(c.cogsMinor, 40000 + 146667)
    assert.notEqual(c.cogsMinor, cogsBefore)
    assert.deepEqual(value(p), { qty: 14000, value: 660000 - 146667, provisional: false })
    // Replaying again gives identical figures (deterministic).
    assert.equal(costsFor(p).cogsMinor, c.cogsMinor)
  })

  test('stock added by adjustment is valued at the average, or the default cost when none on hand', async () => {
    const p = await product('Gel', { defaultCost: '150' })
    await adjust(p, 'add', '2', 'other') // opening stock, no receipt: default Rs 150
    assert.deepEqual(value(p), { qty: 2000, value: 30000, provisional: false })
    await receive(p, '2', '500') // Rs 250 each -> avg 200
    await sell(p, '1')
    assert.equal(costsFor(p).cogsMinor, 20000)
  })

  test('valuation on the inventory screens uses weighted average; latest-cost estimate is separate', async () => {
    const p = await product('Spray')
    await receive(p, '1', '100')
    await receive(p, '1', '300')
    const prod = ok(await app.call(OWNER, 'inventory:getProduct', { id: p }))
    assert.equal(prod.stockValueMinor, 40000, 'average: 2 x Rs 200')
    assert.equal(prod.avgUnitCostMinor, 20000)
    assert.equal(prod.estimatedValueMinor, 60000, 'estimate: 2 x latest Rs 300')
  })
})

test('Pakistan local calendar helpers', () => {
  // Pakistan is UTC+5: local midnight is 19:00 UTC the previous day.
  assert.equal(localDayStartIso('2026-11-15'), '2026-11-14T19:00:00.000Z')
  assert.equal(localDate('2026-11-14T19:00:00.000Z'), '2026-11-15')
  assert.equal(localDate('2026-11-14T18:59:59.999Z'), '2026-11-14')
  assert.equal(addDays('2026-02-28', 1), '2026-03-01')
  assert.equal(weekStart('2026-11-15'), '2026-11-09', 'Sunday belongs to the week starting Monday 9th')
  assert.equal(weekStart('2026-11-16'), '2026-11-16')
  assert.deepEqual(bucketsBetween('2026-01-15', '2026-03-02', 'month'), ['2026-01-01', '2026-02-01', '2026-03-01'])
  const b = periodBounds('2026-11-01', '2026-11-30')
  assert.equal(b.startIso, '2026-10-31T19:00:00.000Z')
  assert.equal(b.endIso, '2026-11-30T19:00:00.000Z')
  assert.throws(() => periodBounds('2026-11-30', '2026-11-01'), /before the start/)
  assert.throws(() => periodBounds('2026-02-30', '2026-03-01'), /not valid/)
})
