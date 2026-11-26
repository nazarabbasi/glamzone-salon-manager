/**
 * Container-based inventory (Available / In Use / Empty), Pieces and Measured products,
 * optional barcodes, owner settings — and how all of it feeds weighted-average costing.
 *
 * Every figure below is calculated by hand. All operations go through the real routes,
 * with the Admin doing the everyday work and the owner doing set-up and costs.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { replayLedger, periodCosts, stockValuation } from '../src/main/services/costing.js'
import { localDate } from '../src/main/lib/localTime.js'
import { MIGRATIONS } from '../src/main/db/migrations/index.js'

const OWNER = 1
const ADMIN = 2
const ALL_TIME = { startIso: '2000-01-01T00:00:00.000Z', endIso: '2999-01-01T00:00:00.000Z' }
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const moneyKeys = (obj) => JSON.stringify(obj).match(/"[A-Za-z]*(Minor|Cost|Price|Value)[A-Za-z]*"\s*:/g) ?? []

describe('container inventory', () => {
  let app
  const ids = {}
  const state = (id) => {
    const r = app.db.prepare('SELECT stock_qty_milli AS total, in_use_milli AS inUse FROM products WHERE id = ?').get(id)
    return { available: r.total - r.inUse, inUse: r.inUse, total: r.total }
  }
  const costsFor = (productId) => {
    const r = replayLedger(app.db)
    return periodCosts(app.db, ALL_TIME, { movements: r.movements.filter((m) => m.productId === productId), products: r.products })
  }
  const value = (id) => stockValuation(app.db).byProduct.get(id)
  const use = (who, productId, action, quantity) => app.call(who, 'stock:use', { productId, action, quantity })

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    ids.styling = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Hair Styling' })).id
    ids.disposables = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Disposables' })).id
    ids.waxing = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Waxing' })).id
  })
  after(() => app.cleanup())

  test('owner sets up the three tracking types; suggestions follow the category', async () => {
    assert.deepEqual(ok(await app.call(OWNER, 'inventory:suggestTracking', { categoryId: ids.styling })), { trackingType: 'container', unit: 'bottle', source: 'name' })
    assert.deepEqual(ok(await app.call(OWNER, 'inventory:suggestTracking', { categoryId: ids.disposables })), { trackingType: 'pieces', unit: 'piece', source: 'name' })
    ids.gel = ok(await app.call(OWNER, 'inventory:createProduct', {
      name: 'Hair Gel', categoryId: ids.styling, trackingType: 'container', unit: 'bottle', barcode: '8964000123457',
      minStock: '2', isRetail: true, retailPrice: '900'
    })).id
    ids.gloves = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Gloves', categoryId: ids.disposables, trackingType: 'pieces', unit: 'pair', sku: 'GLV-01' })).id
    ids.wax = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Wax', categoryId: ids.waxing, trackingType: 'measured', unit: 'g', minStock: '250.5' })).id
    // The last product in a category becomes the suggestion.
    assert.deepEqual(ok(await app.call(OWNER, 'inventory:suggestTracking', { categoryId: ids.waxing })), { trackingType: 'measured', unit: 'g', source: 'category' })

    const e = (payload) => app.call(OWNER, 'inventory:createProduct', { categoryId: ids.styling, unit: 'bottle', ...payload })
    assert.equal(err(await e({ name: 'A', trackingType: 'container', minStock: '2.5' })).code, 'VALIDATION', 'whole minimum for containers')
    assert.equal(err(await e({ name: 'B', trackingType: 'bottles' })).code, 'VALIDATION', 'unknown tracking type')
    assert.equal(err(await e({ name: 'C', trackingType: 'container', barcode: '8964000123457' })).code, 'CONFLICT', 'duplicate barcode')
    assert.equal(err(await e({ name: 'D', trackingType: 'container', sku: '8964000123457' })).code, 'CONFLICT', 'SKU equal to another barcode')
    assert.equal(err(await e({ name: 'E', trackingType: 'container', barcode: 'GLV-01' })).code, 'CONFLICT', 'barcode equal to another SKU')
    assert.equal(err(await e({ name: 'F', trackingType: 'container', barcode: '89 64' })).code, 'VALIDATION', 'no spaces')
    assert.equal(err(await e({ name: 'G', trackingType: 'container', barcode: 'X1', sku: 'x1' })).code, 'VALIDATION', 'SKU and barcode differ')

    // Admin cannot define products, barcodes or tracking types, or see suggestions.
    for (const [ch, p] of [
      ['inventory:createProduct', { name: 'Z', categoryId: ids.styling, trackingType: 'container', unit: 'bottle' }],
      ['inventory:updateProduct', { id: ids.gel, name: 'Hair Gel', categoryId: ids.styling, trackingType: 'pieces', unit: 'bottle', barcode: '1', isActive: true }],
      ['inventory:suggestTracking', { categoryId: ids.styling }],
      ['inventory:createCategory', { name: 'New' }]
    ]) assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
  })

  test('receive, move to In Use, mark Empty — quantities and costs (worked example)', async () => {
    // Receive 10 bottles at Rs 500 (owner enters the cost).
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.gel, quantity: '10', lineCost: '5000' }] }))
    assert.deepEqual(state(ids.gel), { available: 10000, inUse: 0, total: 10000 })
    assert.equal(value(ids.gel).value, 500000)
    assert.equal(err(await app.call(ADMIN, 'stock:receive', { items: [{ productId: ids.gel, quantity: '1.5' }] })).code, 'VALIDATION', 'whole bottles only')

    // Open 2: a transfer. Total, value and profit unchanged.
    const opened = ok(await use(ADMIN, ids.gel, 'open', '2'))
    assert.deepEqual(
      [opened.availableBeforeMilli, opened.availableAfterMilli, opened.inUseBeforeMilli, opened.inUseAfterMilli, opened.beforeMilli, opened.afterMilli],
      [10000, 8000, 0, 2000, 10000, 10000]
    )
    assert.deepEqual(moneyKeys(opened), [], 'no money in the Admin response')
    assert.equal(value(ids.gel).value, 500000, 'opening does not change stock value')
    let c = costsFor(ids.gel)
    assert.equal(c.suppliesMinor + c.cogsMinor + c.lossesMinor, 0, 'opening is not an expense')

    // Empty 1: Rs 500 becomes cost of service supplies.
    const emptied = ok(await use(ADMIN, ids.gel, 'empty', '1'))
    assert.deepEqual([emptied.availableAfterMilli, emptied.inUseAfterMilli, emptied.afterMilli], [8000, 1000, 9000])
    assert.equal(costsFor(ids.gel).suppliesMinor, 50000)
    assert.equal(value(ids.gel).value, 450000, 'the empty bottle leaves stock value')

    // Receive 5 at Rs 560 -> 14 bottles worth Rs 7,300; empty 1 at the new average Rs 521.43.
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.gel, quantity: '5', lineCost: '2800' }] }))
    ok(await use(ADMIN, ids.gel, 'empty', '1'))
    assert.equal(costsFor(ids.gel).suppliesMinor, 50000 + 52143)
    assert.deepEqual(state(ids.gel), { available: 13000, inUse: 0, total: 13000 })
    assert.equal(value(ids.gel).value, 730000 - 52143)
  })

  test('refusals: more than Available / In Use, wrong product type, part bottles', async () => {
    assert.equal(err(await use(ADMIN, ids.gel, 'empty', '1')).code, 'CONFLICT', 'nothing is In Use')
    assert.match(err(await use(ADMIN, ids.gel, 'open', '14')).message, /only 13 bottles available/)
    assert.equal(err(await use(ADMIN, ids.gel, 'open', '0.5')).code, 'VALIDATION')
    assert.equal(err(await use(ADMIN, ids.gel, 'used', '1')).code, 'VALIDATION', 'containers use Mark as Empty')
    assert.equal(err(await use(ADMIN, ids.gloves, 'open', '1')).code, 'VALIDATION', 'pieces have no In Use')
    assert.equal(err(await use(ADMIN, ids.gel, 'open', '0')).code, 'VALIDATION')
    assert.deepEqual(state(ids.gel), { available: 13000, inUse: 0, total: 13000 }, 'nothing changed')
  })

  test('retail sales take Available stock only; costs follow the average', async () => {
    ok(await use(ADMIN, ids.gel, 'open', '3')) // 10 available, 3 in use
    const e = err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.gel, quantity: '11' }] }))
    assert.equal(e.code, 'CONFLICT')
    assert.match(e.message, /Available/)
    assert.equal(err(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.gel, quantity: '1.5' }] })).code, 'VALIDATION')
    ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.gel, quantity: '2' }] }))
    assert.deepEqual(state(ids.gel), { available: 8000, inUse: 3000, total: 11000 })
    assert.equal(costsFor(ids.gel).cogsMinor, 104286, '2 x 677,857 / 13')
  })

  test('adjusting Available or In Use: reasons required, losses below gross profit, no salon-use bypass', async () => {
    const adj = (payload) => app.call(ADMIN, 'stock:adjust', { productId: ids.gel, note: 'Checked shelf', ...payload })
    assert.equal(err(await adj({ mode: 'remove', quantity: '1', reasonCode: 'damaged' })).code, 'VALIDATION', 'must say Available or In Use')
    assert.equal(err(await adj({ state: 'in_use', mode: 'remove', quantity: '1', reasonCode: 'salon_use' })).code, 'VALIDATION', 'no salon-use bypass')
    assert.equal(err(await adj({ state: 'available', mode: 'remove', quantity: '1', reasonCode: 'salon_use' })).code, 'VALIDATION')
    assert.equal(err(await adj({ state: 'in_use', mode: 'remove', quantity: '1', reasonCode: 'returned_to_supplier' })).code, 'VALIDATION')
    assert.equal(err(await adj({ state: 'in_use', mode: 'remove', quantity: '4', reasonCode: 'damaged' })).code, 'CONFLICT', 'only 3 in use')
    assert.equal(err(await adj({ state: 'in_use', mode: 'remove', quantity: '1', reasonCode: 'damaged', note: '' })).code, 'VALIDATION', 'note required')

    // An opened bottle is dropped: In Use and total fall together; Available untouched.
    const r1 = ok(await adj({ state: 'in_use', mode: 'remove', quantity: '1', reasonCode: 'damaged' }))
    assert.deepEqual([r1.availableAfterMilli, r1.inUseBeforeMilli, r1.inUseAfterMilli, r1.afterMilli], [8000, 3000, 2000, 10000])
    // Shelf count finds 7 sealed bottles, not 8.
    const r2 = ok(await adj({ state: 'available', mode: 'set', quantity: '7', reasonCode: 'count_correction' }))
    assert.deepEqual([r2.availableBeforeMilli, r2.availableAfterMilli, r2.inUseAfterMilli, r2.afterMilli], [8000, 7000, 2000, 9000])
    assert.equal(err(await adj({ state: 'in_use', mode: 'set', quantity: '2', reasonCode: 'count_correction' })).code, 'VALIDATION', 'no-op refused')

    const c = costsFor(ids.gel)
    assert.equal(c.lossesMinor, 52143 + 52143)
    assert.deepEqual(c.lossesByReason, { damaged: 52143, count_correction: 52143 })
    assert.equal(c.suppliesMinor, 102143, 'losses are not supplies')

    // Empty the last 2 opened bottles.
    assert.equal(err(await use(ADMIN, ids.gel, 'empty', '3')).code, 'CONFLICT')
    ok(await use(ADMIN, ids.gel, 'empty', '2'))
    assert.deepEqual(state(ids.gel), { available: 7000, inUse: 0, total: 7000 })
  })

  test('every rupee is counted exactly once: purchases = COGS + supplies + losses + stock value', async () => {
    const c = costsFor(ids.gel)
    assert.equal(c.cogsMinor, 104286)
    assert.equal(c.suppliesMinor, 50000 + 52143 + 104286)
    assert.equal(c.lossesMinor, 104286)
    assert.deepEqual(value(ids.gel), { qty: 7000, value: 364999, provisional: false })
    assert.equal(c.cogsMinor + c.suppliesMinor + c.lossesMinor + value(ids.gel).value, 500000 + 280000)
  })

  test('pieces and measured products: Mark as Used / Record quantity used', async () => {
    ok(await app.call(OWNER, 'stock:receive', { items: [{ productId: ids.gloves, quantity: '20', lineCost: '2000' }, { productId: ids.wax, quantity: '1000', lineCost: '1500' }] }))
    assert.equal(err(await use(ADMIN, ids.gloves, 'used', '1.5')).code, 'VALIDATION', 'whole pairs')
    const g = ok(await use(ADMIN, ids.gloves, 'used', '3'))
    assert.deepEqual([g.beforeMilli, g.afterMilli, g.inUseAfterMilli], [20000, 17000, 0])
    ok(await use(ADMIN, ids.wax, 'used', '12.5'))
    assert.equal(costsFor(ids.gloves).suppliesMinor, 30000)
    assert.equal(costsFor(ids.wax).suppliesMinor, 1875, '12.5 g at Rs 1.50')
    // Pieces may still use the salon-use adjustment reason (it is also a service supply).
    ok(await app.call(ADMIN, 'stock:adjust', { productId: ids.gloves, mode: 'remove', quantity: '1', reasonCode: 'salon_use', note: 'Facial' }))
    assert.equal(costsFor(ids.gloves).suppliesMinor, 40000)
    assert.equal(err(await app.call(ADMIN, 'stock:adjust', { productId: ids.gloves, state: 'in_use', mode: 'remove', quantity: '1', reasonCode: 'lost', note: 'x' })).code, 'VALIDATION')
  })

  test('the P&L includes empties as supplies and in-use losses below gross profit', async () => {
    const today = localDate()
    const r = ok(await app.call(OWNER, 'reports:financial', { from: today, to: today }))
    assert.equal(r.summary.cogsMinor, 104286)
    assert.equal(r.summary.suppliesMinor, 206429 + 40000 + 1875)
    assert.equal(r.summary.lossesMinor, 104286)
    assert.equal(r.summary.grossProfitMinor, r.summary.revenueMinor - 104286 - 248304)
    assert.equal(r.summary.netProfitMinor, r.summary.grossProfitMinor - r.summary.expensesMinor - 104286)
    assert.equal(r.summary.expensesMinor, 0, 'stock purchases are never expenses')
    assert.equal(r.inventory.stockValueMinor, 364999 + 160000 + 148125)
    assert.equal(err(await app.call(ADMIN, 'reports:financial', { from: today, to: today })).code, 'FORBIDDEN')
  })

  test('Admin sees Available / In Use / total and empty counts — never costs or values', async () => {
    ok(await use(ADMIN, ids.gel, 'open', '1'))
    const p = ok(await app.call(ADMIN, 'inventory:getProduct', { id: ids.gel }))
    assert.deepEqual(
      { t: p.trackingType, a: p.availableMilli, u: p.inUseMilli, s: p.stockMilli, m: p.usedMonthMilli, all: p.usedAllTimeMilli },
      { t: 'container', a: 6000, u: 1000, s: 7000, m: 4000, all: 4000 }
    )
    assert.deepEqual(moneyKeys(p), [])
    const list = ok(await app.call(ADMIN, 'inventory:listProducts', {}))
    assert.deepEqual(list.flatMap(moneyKeys), [])
    assert.equal(list.find((x) => x.id === ids.gloves).usedMonthMilli, 4000, '3 used + 1 salon-use adjustment')
    assert.equal(list.find((x) => x.id === ids.wax).usedMonthMilli, 12500)
    // Low stock is judged on total usable stock (min 2).
    ok(await use(ADMIN, ids.gel, 'open', '5'))
    ok(await use(ADMIN, ids.gel, 'empty', '5'))
    assert.equal(ok(await app.call(ADMIN, 'inventory:getProduct', { id: ids.gel })).status, 'low')
    // History shows Available and In Use before/after, user and time.
    const h = ok(await app.call(ADMIN, 'stock:movements', { productId: ids.gel, type: 'open' }))
    assert.deepEqual([h.rows[0].availableBeforeMilli, h.rows[0].availableAfterMilli], [6000, 1000])
    assert.deepEqual([h.rows[0].inUseBeforeMilli, h.rows[0].inUseAfterMilli, h.rows[0].changeMilli, h.rows[0].user], [1000, 6000, 0, 'Front Desk'])
    assert.ok(h.rows[0].at)
    assert.deepEqual(h.rows.flatMap(moneyKeys), [])
    const audits = app.db.prepare("SELECT action, COUNT(*) n FROM audit_log WHERE action IN ('stock.open', 'stock.empty', 'stock.used') GROUP BY action").all()
    assert.deepEqual(Object.fromEntries(audits.map((a) => [a.action, a.n])), { 'stock.empty': 4, 'stock.open': 4, 'stock.used': 2 })
  })

  test('tracking type changes are guarded', async () => {
    const upd = (id, extra) => app.call(OWNER, 'inventory:updateProduct', { id, categoryId: ids.styling, isActive: true, ...extra })
    assert.equal(err(await upd(ids.gel, { name: 'Hair Gel', trackingType: 'pieces', unit: 'bottle', barcode: '8964000123457', minStock: '2', isRetail: true, retailPrice: '900' })).code, 'CONFLICT', 'bottles are In Use')
    assert.equal(err(await upd(ids.wax, { name: 'Wax', trackingType: 'pieces', unit: 'g' })).code, 'CONFLICT', '987.5 g is not whole')
    // Editing without a tracking type keeps the current one.
    const kept = ok(await upd(ids.gel, { name: 'Hair Gel', unit: 'bottle', barcode: '8964000123457', minStock: '2', isRetail: true, retailPrice: '900' }))
    assert.equal(kept.trackingType, 'container')
    // A product with nothing open and whole stock may switch.
    const p = ok(await upd(ids.gloves, { name: 'Gloves', trackingType: 'container', unit: 'box', sku: 'GLV-01' }))
    assert.equal(p.trackingType, 'container')
    ok(await upd(ids.gloves, { name: 'Gloves', trackingType: 'pieces', unit: 'pair', sku: 'GLV-01' }))
  })

  test('barcode lookup works whether automatic scanning is on or off; settings are owner-only', async () => {
    assert.equal(ok(await app.call(ADMIN, 'inventory:meta')).barcodeScannerEnabled, false, 'off by default')
    const byBarcode = ok(await app.call(ADMIN, 'inventory:lookupCode', { code: ' 8964000123457 ' }))
    assert.equal(byBarcode.id, ids.gel, 'manual entry works with scanning off')
    assert.deepEqual(moneyKeys(byBarcode), [])
    assert.equal(ok(await app.call(ADMIN, 'inventory:lookupCode', { code: 'glv-01' })).id, ids.gloves, 'SKU, any case')
    assert.equal(ok(await app.call(ADMIN, 'inventory:lookupCode', { code: '0000' })), null)
    assert.equal(err(await app.call(ADMIN, 'inventory:lookupCode', { code: '' })).code, 'VALIDATION')

    // Admin can neither read nor change owner settings.
    assert.equal(err(await app.call(ADMIN, 'settings:get')).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'settings:update', { barcodeScannerEnabled: true })).code, 'FORBIDDEN')
    assert.equal(ok(await app.call(OWNER, 'settings:get')).barcodeScannerEnabled, false)
    assert.equal(err(await app.call(OWNER, 'settings:update', { barcodeScannerEnabled: 'yes' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'settings:update', { taxEnabled: true })).code, 'VALIDATION', 'unknown settings refused')
    const saved = ok(await app.call(OWNER, 'settings:update', { barcodeScannerEnabled: true }))
    assert.deepEqual([saved.barcodeScannerEnabled, saved.idleTimeoutMinutes], [true, 30])
    assert.equal(ok(await app.call(ADMIN, 'inventory:meta')).barcodeScannerEnabled, true)
    assert.equal(ok(await app.call(ADMIN, 'inventory:lookupCode', { code: '8964000123457' })).id, ids.gel, 'and with scanning on')
    const a = app.db.prepare("SELECT details FROM audit_log WHERE action = 'settings.update'").all()
    assert.equal(a.length, 1)
    assert.deepEqual(JSON.parse(a[0].details), { barcodeScannerEnabled: { from: false, to: true } })
    const denied = app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'security.access_denied' AND details LIKE '%settings:%'").get().n
    assert.equal(denied, 2, 'refused Admin attempts are audited')
  })

  test('database refuses invalid states even without the application', async () => {
    const uid = 1
    const ins = (pid, type, qc, qb, qa, uc, ub, ua, code = null) =>
      app.db
        .prepare(
          `INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli,
             in_use_change_milli, in_use_before_milli, in_use_after_milli, reason, reason_code, performed_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'raw', ?, ?)`
        )
        .run(pid, type, qc, qb, qa, uc, ub, ua, code, uid)
    const g = state(ids.gel)
    assert.deepEqual(g, { available: 1000, inUse: 1000, total: 2000 })
    const T = g.total
    const U = g.inUse
    assert.throws(() => ins(ids.gel, 'open', 0, T, T, 2000, U, U + 2000), /CHECK/, 'cannot open more than available')
    assert.throws(() => ins(ids.gel, 'empty', -2000, T, 0, -2000, U, U - 2000), /CHECK/, 'cannot empty more than in use')
    assert.throws(() => ins(ids.gel, 'sale', -1000, T, T - 1000, -1000, U, U - 1000), /CHECK/, 'a sale never touches In Use')
    assert.throws(() => ins(ids.gel, 'open', 0, T, T, 500, U, U + 500), /whole units/)
    assert.throws(() => ins(ids.gloves, 'open', 0, 16000, 16000, 1000, 0, 1000), /only container/)
    assert.throws(() => ins(ids.gel, 'adjustment', -1000, T, T - 1000, 0, U, U, 'salon_use'), /Mark as Empty/)
    assert.throws(() => ins(ids.gel, 'open', 0, T, T, 1000, 0, 1000), /does not match/, 'stale In Use')
    assert.throws(() => app.db.prepare('UPDATE products SET in_use_milli = 0 WHERE id = ?').run(ids.gel), /only change through stock movements/)
    assert.throws(() => app.db.prepare("UPDATE products SET tracking_type = 'pieces' WHERE id = ?").run(ids.wax), /whole units/)
    assert.throws(() => app.db.prepare('UPDATE products SET sku = ? WHERE id = ?').run('8964000123457', ids.wax), /already used/)
    assert.throws(() => app.db.prepare('UPDATE stock_movements SET in_use_after_milli = 0').run(), /append-only/)
    assert.throws(() => app.db.prepare("DELETE FROM stock_movements WHERE movement_type = 'empty'").run(), /append-only/)
    assert.deepEqual(state(ids.gel), g)
  })
})

test('migration 006 keeps every stock movement, its id and every weighted-average figure', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { runMigrations } = await import('../src/main/db/migrate.js')
  const Database = (await import('better-sqlite3')).default
  const dir = mkdtempSync(join(tmpdir(), 'glamzone-m6-'))
  const db = new Database(join(dir, 'x.db'))
  db.pragma('foreign_keys = ON')
  runMigrations(db, MIGRATIONS.slice(0, 5)) // a Phase 6 database
  const uid = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', 'x', 'super_admin')").run().lastInsertRowid
  const cat = db.prepare("INSERT INTO product_categories (name) VALUES ('C')").run().lastInsertRowid
  const prod = (name, cost) => db.prepare("INSERT INTO products (category_id, name, unit, sku, default_cost_minor) VALUES (?, ?, 'pc', ?, ?)").run(cat, name, `SKU-${name}`, cost).lastInsertRowid
  const whole = prod('Whole', 10000)
  const frac = prod('Fraction', 300)
  const empty = prod('Untouched', null)
  const receipt = db.prepare("INSERT INTO stock_purchases (purchased_at, created_by) VALUES ('2026-01-01T00:00:00.000Z', ?)").run(uid).lastInsertRowid
  const qty = new Map()
  const move = (pid, type, change, reasonCode, purchaseItemId = null, fallback = null) => {
    const before = qty.get(pid) ?? 0
    qty.set(pid, before + change)
    db.prepare(
      `INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, reason_code, purchase_item_id, performed_by, fallback_unit_cost_minor)
       VALUES (?, ?, ?, ?, ?, 'r', ?, ?, ?, ?)`
    ).run(pid, type, change, before, before + change, reasonCode, purchaseItemId, uid, fallback)
  }
  const item = (pid, q, cost) => db.prepare('INSERT INTO stock_purchase_items (purchase_id, product_id, quantity_milli, line_cost_minor) VALUES (?, ?, ?, ?)').run(receipt, pid, q, cost).lastInsertRowid
  move(whole, 'purchase', 3000, null, item(whole, 3000, 100))
  move(frac, 'adjustment', 2500, 'other', null, 300)
  move(whole, 'purchase', 2000, null, item(whole, 2000, null)) // uncosted -> provisional
  move(whole, 'adjustment', -1000, 'salon_use')
  move(frac, 'adjustment', -750, 'damaged')
  move(whole, 'adjustment', -1000, 'expired')
  move(frac, 'purchase', 1250, null, item(frac, 1250, 999))

  const columns = 'id, product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, reason_code, purchase_item_id, bill_line_id, performed_by, created_at, fallback_unit_cost_minor'
  const rowsBefore = db.prepare(`SELECT ${columns} FROM stock_movements ORDER BY id`).all()
  const replayBefore = replayLedger(db)
  const productsBefore = db.prepare('SELECT id, stock_qty_milli, min_stock_milli FROM products ORDER BY id').all()

  runMigrations(db, MIGRATIONS)
  assert.deepEqual(db.prepare(`SELECT ${columns} FROM stock_movements ORDER BY id`).all(), rowsBefore, 'every row and id preserved')
  assert.deepEqual(replayLedger(db), replayBefore, 'weighted-average results identical')
  assert.deepEqual(db.prepare('SELECT id, stock_qty_milli, min_stock_milli FROM products ORDER BY id').all(), productsBefore, 'quantities unchanged')
  assert.deepEqual(
    db.prepare('SELECT name, tracking_type, in_use_milli, barcode FROM products ORDER BY id').all().map((r) => ({ ...r })),
    [
      { name: 'Whole', tracking_type: 'pieces', in_use_milli: 0, barcode: null },
      { name: 'Fraction', tracking_type: 'measured', in_use_milli: 0, barcode: null },
      { name: 'Untouched', tracking_type: 'pieces', in_use_milli: 0, barcode: null }
    ],
    'whole -> pieces, fractional -> measured, never container'
  )
  assert.equal(db.prepare('SELECT SUM(in_use_change_milli) + SUM(in_use_after_milli) AS n FROM stock_movements').get().n, 0)
  // Protections are back on the rebuilt table.
  assert.throws(() => db.prepare('UPDATE stock_movements SET reason = ?').run('x'), /append-only/)
  assert.throws(() => db.prepare('DELETE FROM stock_movements').run(), /append-only/)
  assert.throws(() => db.prepare('UPDATE products SET stock_qty_milli = 1 WHERE id = ?').run(empty), /only change through stock movements/)
  // The ledger continues seamlessly from the old rows.
  db.prepare(
    `INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli, reason, reason_code, performed_by)
     VALUES (?, 'adjustment', -1000, 3000, 2000, 'after upgrade', 'lost', ?)`
  ).run(whole, uid)
  assert.equal(db.prepare('SELECT MAX(id) AS id FROM stock_movements').get().id, rowsBefore.length + 1)
  assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'barcode_scanner_enabled'").get().value), false)
  assert.equal(db.pragma('foreign_key_check').length, 0)
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
