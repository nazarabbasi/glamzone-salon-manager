/**
 * Final testing phase (Nov 2026): every Visualise figure checked against the records.
 *
 * A salon is built through the app's own routes in a temporary test database, then its records are
 * spread over ~11 weeks (the immutability triggers of this throwaway database are lifted for the
 * update and restored exactly, as in the synthetic screenshot data). The data deliberately includes:
 * a cancelled visit, a voided receipt, payment days after the bill, partly paid and unpaid bills of
 * different ages, discounts, products sold on visits, retail sales, stock used in the salon,
 * deliveries, visits at 23:30 and 00:30 Pakistan time (day boundary) and attendance with late
 * arrivals and overtime.
 *
 * The figures are then compared with tests/analyticsOracle.mjs, which recomputes them from the tables
 * independently, for several periods, groupings and every filter; drill-downs must add up to the
 * chart segments; comparison periods must equal the period's own figures; attendance must equal the
 * Attendance module's history. All 28 widgets and 13 KPI tiles read from the checked data.
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee, setupOwnerCall } from './helpers.mjs'
import { localDate } from '../src/main/lib/localTime.js'
import { verifyOverview, verifyDrillDowns, verifyAttendance, verifyComparison, addDays, dayStartIso } from './analyticsOracle.mjs'

const OWNER = 1
const ADMIN = 2
const PKT = 5 * 3600e3
const at = (date, hhmm, plusMin = 0) => new Date(Date.parse(`${date}T${hhmm}:00Z`) - PKT + plusMin * 60e3).toISOString()

let seed = 7
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const pick = (a) => a[Math.floor(rnd() * a.length)]

describe('Visualise figures match the records (independent cross-check)', () => {
  let app
  let today
  const ids = { svc: {}, staff: {}, prod: {}, cust: [] }
  const plan = { visits: [], sales: [], purchases: [], uses: [] }

  before(async () => {
    app = await createTestApp()
    today = localDate()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))

    // Catalogue, employees, products.
    const cats = {}
    for (const c of ['Hair', 'Skin', 'Nails']) cats[c] = ok(await app.call(OWNER, 'catalog:createCategory', { name: c })).id
    for (const [name, cat, price] of [['Haircut', 'Hair', '1500'], ['Hair Colour', 'Hair', '6000'], ['Facial', 'Skin', '3000'], ['Threading', 'Skin', '300'], ['Manicure', 'Nails', '1000'], ['Pedicure', 'Nails', '1800']]) {
      ids.svc[name] = ok(await app.call(OWNER, 'catalog:createService', { name, categoryId: cats[cat], price })).id
    }
    for (const n of ['Hina', 'Sana', 'Zara']) ids.staff[n] = (await addEmployee(app, OWNER, { fullName: n })).id
    const retail = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Retail' })).id
    const supplies = ok(await app.call(OWNER, 'inventory:createCategory', { name: 'Supplies' })).id
    ids.prod.Shampoo = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Shampoo', categoryId: retail, trackingType: 'pieces', unit: 'bottle', isRetail: true, retailPrice: '1250', minStock: '3' })).id
    ids.prod.Serum = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Serum', categoryId: retail, trackingType: 'pieces', unit: 'bottle', isRetail: true, retailPrice: '1800', minStock: '2' })).id
    ids.prod.Gloves = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Gloves', categoryId: supplies, trackingType: 'pieces', unit: 'pair' })).id
    ids.prod.Foil = ok(await app.call(OWNER, 'inventory:createProduct', { name: 'Foil', categoryId: supplies, trackingType: 'pieces', unit: 'roll', minStock: '1' })).id
    ids.cats = { retail, supplies }

    // Deliveries (one without a cost, entered by the Admin).
    const lastPurchase = () => app.db.prepare('SELECT MAX(id) AS id FROM stock_purchases').get().id
    for (const [daysAgo, items, who] of [
      [75, [{ productId: ids.prod.Shampoo, quantity: '20', lineCost: '14000' }, { productId: ids.prod.Serum, quantity: '8', lineCost: '9600' }, { productId: ids.prod.Gloves, quantity: '50', lineCost: '2500' }], OWNER],
      [40, [{ productId: ids.prod.Shampoo, quantity: '6', lineCost: '4500' }], OWNER],
      [12, [{ productId: ids.prod.Gloves, quantity: '20' }], ADMIN]
    ]) {
      ok(await app.call(who, 'stock:receive', { supplierName: 'Karachi Salon Traders', items }))
      plan.purchases.push({ id: lastPurchase(), daysAgo })
    }

    // Customers.
    for (const [n, ph] of [['Ayesha Khan', '0300-1110001'], ['Sarah Ahmed', '0300-1110002'], ['Maria Iqbal', '0300-1110003'], ['Noor Fatima', '0300-1110004'], ['Iqra Aziz', '0300-1110005'], ['Rida Khan', '0300-1110006'], ['Komal Shah', '0300-1110007'], ['Dua Zahra', '0300-1110008']]) {
      ids.cust.push(ok(await app.call(ADMIN, 'customers:create', { fullName: n, phone: ph })).id)
    }

    const staffFor = { Haircut: ['Hina', 'Sana'], 'Hair Colour': ['Hina'], Facial: ['Zara'], Threading: ['Zara', 'Sana'], Manicure: ['Sana'], Pedicure: ['Sana', 'Zara'] }
    const svcNames = Object.keys(ids.svc)
    // [daysAgo, time, payment: 'full' | 'half' | 'none' | 'later', discount %, with product]
    const special = [
      [5, '23:30', 'full', 0, false], // late evening: still day -5
      [4, '00:30', 'full', 0, false], // after midnight: day -4 (UTC: the previous date)
      [40, '15:00', 'none', 0, false], // unpaid, 31–60 days old
      [70, '12:00', 'none', 10, false], // unpaid with discount, over 60 days old
      [20, '13:00', 'half', 0, true], // partly paid, 8–30 days old
      [2, '18:00', 'later', 5, true], // paid two days later (today), with discount and a product
      [9, '16:00', 'later', 0, false] // paid three days later
    ]
    const rows = [...special.map((s) => ({ s })), ...Array.from({ length: 34 }, () => ({}))]
    for (let i = 0; i < rows.length; i++) {
      const sp = rows[i].s
      const daysAgo = sp ? sp[0] : Math.floor(rnd() * 72)
      const time = sp ? sp[1] : `${11 + Math.floor(rnd() * 9)}:${String(Math.floor(rnd() * 60)).padStart(2, '0')}`
      const pay = sp ? sp[2] : rnd() < 0.9 ? 'full' : 'half'
      const pct = sp ? sp[3] : rnd() < 0.2 ? pick([5, 10]) : 0
      const withProduct = sp ? sp[4] : rnd() < 0.2
      const customerId = i < ids.cust.length ? ids.cust[i] : rnd() < 0.6 ? pick(ids.cust.slice(0, 4)) : pick(ids.cust)
      const chosen = [...new Set(Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(svcNames)))]
      const services = chosen.map((s) => ({ serviceId: ids.svc[s], staffId: ids.staff[pick(staffFor[s])] }))
      const products = withProduct ? [{ productId: ids.prod[pick(['Shampoo', 'Serum'])], quantity: '1' }] : []
      const v = ok(await app.call(ADMIN, 'visits:create', { customerId, services, products }))
      const bills = ok(await app.call(ADMIN, 'checkout:openBills', { customerId })).filter((b) => b.visitId === v.id || b.linkedVisitId === v.id)
      if (pct) for (const b of bills) ok(await app.call(OWNER, 'discounts:apply', { billId: b.id, type: 'percent', value: String(pct), reason: 'Loyal customer' }))
      const due = ok(await app.call(OWNER, 'checkout:quote', { billIds: bills.map((b) => b.id) })).amountDueMinor / 100
      const receipts = []
      if (pay !== 'none') {
        const method = pick(['cash', 'cash', 'card', 'online'])
        const amount = pay === 'half' ? Math.round(due / 2) : due
        const tender = { method, amount: String(amount), ...(method === 'card' ? { reference: String(4000 + i) } : method === 'online' ? { reference: `JC-${i}` } : {}) }
        receipts.push(ok(await app.call(ADMIN, 'checkout:collect', { billIds: bills.map((b) => b.id), tenders: [tender] })).receiptId)
      }
      plan.visits.push({ visitId: v.id, billIds: bills.map((b) => b.id), receiptIds: receipts, daysAgo, time, payLaterDays: pay === 'later' ? (daysAgo === 2 ? 2 : 3) : 0 })
    }

    // A cancelled visit (never counted) and a voided receipt (money not counted).
    const cancelled = ok(await app.call(ADMIN, 'visits:create', { customerId: ids.cust[0], services: [{ serviceId: ids.svc.Facial, staffId: ids.staff.Zara }] }))
    ok(await app.call(OWNER, 'visits:cancel', { id: cancelled.id, reason: 'Customer left' }))
    plan.visits.push({ visitId: cancelled.id, billIds: [], receiptIds: [], daysAgo: 3, time: '14:00', payLaterDays: 0 })
    const voidMe = plan.visits.find((v) => v.receiptIds.length && v.daysAgo > 10 && v.daysAgo < 25)
    ok(await app.call(OWNER, 'payments:void', { id: voidMe.receiptIds[0], reason: 'Entered twice' }))

    // Retail sales.
    for (const [daysAgo, prod, method] of [[1, 'Shampoo', 'cash'], [15, 'Serum', 'card'], [33, 'Shampoo', 'online'], [60, 'Serum', 'cash']]) {
      const s = ok(await app.call(ADMIN, 'sales:create', { items: [{ productId: ids.prod[prod], quantity: '1' }] }))
      const q = ok(await app.call(OWNER, 'checkout:quote', { billIds: [s.sale.id] })).amountDueMinor / 100
      const r = ok(await app.call(ADMIN, 'checkout:collect', { billIds: [s.sale.id], tenders: [{ method, amount: String(q), ...(method === 'card' ? { reference: '9911' } : method === 'online' ? { reference: 'JC-77' } : {}) }] }))
      plan.sales.push({ billId: s.sale.id, receiptIds: [r.receiptId], daysAgo })
    }
    // Used in the salon (supplies), and the last Foil… none received: stays an "out of stock" alert.
    for (const [daysAgo, qty] of [[50, '5'], [30, '6'], [6, '4'], [1, '2']]) {
      plan.uses.push({ id: ok(await app.call(ADMIN, 'stock:use', { productId: ids.prod.Gloves, action: 'used', quantity: qty })).movementId, daysAgo })
    }

    // Attendance: schedule Mon–Sat 11:00–20:00, corrections for Hina and Sana (on time, late, overtime).
    ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
    const days = [0, 1, 2, 3, 4, 5, 6].map((weekday) => (weekday === 0 ? { weekday, isWorking: false } : { weekday, isWorking: true, start: '11:00', end: '20:00' }))
    ok(await app.call(OWNER, 'attendance:addSchedule', { staffId: null, effectiveFrom: addDays(today, -80), days }))
    for (let d = 1; d <= 25; d++) {
      const day = addDays(today, -d)
      if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) continue
      if (d % 6 !== 0) ok(await app.call(OWNER, 'attendance:correct', { staffId: ids.staff.Hina, workDate: day, checkIn: d % 4 === 0 ? '11:40' : '10:55', checkOut: d % 5 === 0 ? '22:30' : '20:05', reason: 'Test data' }))
      if (d % 3 !== 0) ok(await app.call(OWNER, 'attendance:correct', { staffId: ids.staff.Sana, workDate: day, checkIn: '11:00', checkOut: d % 7 === 0 ? '21:45' : '19:30', reason: 'Test data' }))
    }

    backdate(app.db, today, plan)
  })
  after(() => app?.cleanup())

  const periods = () => [
    { from: today, to: today, grain: 'day' },
    { from: addDays(today, -6), to: today, grain: 'day' },
    { from: addDays(today, -29), to: today, grain: 'day' },
    { from: addDays(today, -89), to: today, grain: 'week' },
    { from: addDays(today, -179), to: today, grain: 'month' },
    { from: addDays(today, -59), to: addDays(today, -30), grain: 'day' }
  ]
  const filterSets = () => [
    {},
    { method: 'cash' },
    { method: 'card' },
    { method: 'online' },
    ...Object.values(ids.staff).map((staffId) => ({ staffId })),
    ...Object.values(ids.svc).map((serviceId) => ({ serviceId })),
    ...Object.values(ids.prod).map((productId) => ({ productId })),
    { productCategoryId: ids.cats.retail },
    { productCategoryId: ids.cats.supplies },
    ...ids.cust.slice(0, 4).map((customerId) => ({ customerId })),
    { staffId: ids.staff.Hina, customerId: ids.cust[0] },
    { method: 'cash', serviceId: ids.svc.Haircut }
  ]
  const overview = async (p) => ok(await app.call(OWNER, 'analytics:overview', p))
  const records = async (p) => ok(await app.call(OWNER, 'analytics:records', p))

  test('the test data really contains the edge cases', () => {
    const one = (sql, ...a) => app.db.prepare(sql).get(...a)
    assert.equal(one("SELECT COUNT(*) n FROM visits WHERE status = 'cancelled'").n, 1)
    assert.equal(one('SELECT COUNT(*) n FROM payment_receipts WHERE is_void = 1').n, 1)
    assert.ok(one('SELECT COUNT(*) n FROM bills WHERE discount_minor > 0').n >= 3)
    assert.ok(one("SELECT COUNT(*) n FROM bills WHERE payment_status <> 'paid' AND is_void = 0").n >= 3)
    assert.ok(one('SELECT COUNT(*) n FROM bills WHERE visit_id IS NULL AND linked_visit_id IS NULL').n >= 4)
    assert.ok(one("SELECT COUNT(*) n FROM stock_movements WHERE movement_type = 'service_usage'").n === 4)
    assert.ok(one('SELECT COUNT(*) n FROM attendance_corrections').n >= 30)
    // A payment dated after its bill.
    assert.ok(one('SELECT COUNT(*) n FROM payments p JOIN bills b ON b.id = p.bill_id WHERE substr(p.received_at, 1, 10) > substr(b.bill_at, 1, 10)').n >= 2)
    // The 00:30 visit is stored on the previous UTC date but belongs to the Pakistan date.
    const late = one('SELECT visit_at FROM visits WHERE visit_at = ?', at(addDays(today, -4), '00:30'))
    assert.ok(late && late.visit_at < dayStartIso(addDays(today, -4)).slice(0, 10) + 'T23:59:59Z')
  })

  test('KPIs and every widget equal the records: 6 periods × all filters', async () => {
    const failures = []
    let runs = 0
    for (const p of periods()) {
      for (const filters of filterSets()) {
        const ov = await overview({ ...p, filters })
        const bad = verifyOverview(app.db, ov, { ...p, filters })
        runs++
        if (bad.length) failures.push(`${p.from}..${p.to} ${p.grain} ${JSON.stringify(filters)}:\n    ${bad.slice(0, 6).join('\n    ')}`)
      }
    }
    assert.ok(runs >= 6 * 25, `ran ${runs}`)
    assert.deepEqual(failures, [])
  })

  test('drill-down: the records behind each segment add up to it (with and without filters)', async () => {
    // Drill checks call the route many times; run them synchronously against the service results.
    const failures = []
    for (const p of periods()) {
      for (const filters of [{}, { method: 'cash' }, { staffId: ids.staff.Hina }, { serviceId: ids.svc.Haircut }, { productId: ids.prod.Shampoo }, { productCategoryId: ids.cats.supplies }, { customerId: ids.cust[0] }]) {
        const ov = await overview({ ...p, filters })
        const cache = []
        // Collect the drill payloads, resolve them through the route, then verify.
        verifyDrillDowns(ov, (q) => (cache.push(q), { rows: [], truncated: false }), { ...p, filters })
        const results = new Map()
        for (const q of cache) results.set(JSON.stringify(q), await records(q))
        const bad = verifyDrillDowns(ov, (q) => results.get(JSON.stringify(q)), { ...p, filters })
        if (bad.length) failures.push(`${p.from}..${p.to} ${JSON.stringify(filters)}:\n    ${bad.slice(0, 6).join('\n    ')}`)
      }
    }
    assert.deepEqual(failures, [])
  })

  test('attendance, overtime and attendance rate equal the Attendance module', async () => {
    const failures = []
    for (const p of periods().filter((x) => x.from >= addDays(today, -179))) {
      for (const filters of [{}, { staffId: ids.staff.Hina }, { staffId: ids.staff.Sana }]) {
        const ov = await overview({ ...p, filters })
        assert.equal(ov.employees.attendanceInUse, true)
        const hist = new Map()
        for (const e of ov.employees.rows) hist.set(e.staffId, ok(await app.call(OWNER, 'attendance:history', { staffId: e.staffId, from: p.from, to: p.to })))
        const bad = verifyAttendance(ov, (id) => hist.get(id), { ...p, today })
        if (bad.length) failures.push(`${p.from}..${p.to} ${JSON.stringify(filters)}:\n    ${bad.join('\n    ')}`)
      }
    }
    assert.deepEqual(failures, [])
    const month = await overview({ from: addDays(today, -29), to: today })
    const hina = month.employees.rows.find((e) => e.staffId === ids.staff.Hina)
    assert.ok(hina.overtimeMinutes > 0 && hina.lateArrivals > 0, 'the data has overtime and late arrivals')
  })

  test('comparison periods: the figures are that period’s own, never invented', async () => {
    const pairs = [
      [addDays(today, -29), today, addDays(today, -59), addDays(today, -30)],
      [addDays(today, -6), today, addDays(today, -13), addDays(today, -7)],
      [addDays(today, -29), today, addDays(today, -394), addDays(today, -365)] // a year earlier: no records → zeros
    ]
    for (const [from, to, compareFrom, compareTo] of pairs) {
      const ov = await overview({ from, to, compareFrom, compareTo })
      const alone = await overview({ from: compareFrom, to: compareTo, grain: ov.grain })
      assert.deepEqual(verifyComparison(ov, alone), [])
    }
    const empty = await overview({ from: addDays(today, -29), to: today, compareFrom: addDays(today, -394), compareTo: addDays(today, -365) })
    assert.equal(empty.compare.kpis.revenueMinor, 0)
    assert.equal(empty.compare.kpis.visits, 0)
  })

  test('Finance & Reports and Visualise agree on revenue, money received and stock value', async () => {
    for (const p of periods()) {
      const ov = await overview(p)
      const fin = ok(await app.call(OWNER, 'reports:financial', { from: p.from, to: p.to }))
      assert.equal(ov.kpis.revenueMinor, fin.summary.revenueMinor, `revenue ${p.from}`)
      assert.equal(ov.kpis.receivedMinor, fin.summary.collectedMinor, `received ${p.from}`)
      assert.equal(ov.series.reduce((s, x) => s + x.consumedMinor, 0), fin.summary.cogsMinor + fin.summary.suppliesMinor, `stock used ${p.from}`)
      assert.equal(ov.inventory.purchases.costMinor, fin.inventory.purchasesMinor, `deliveries ${p.from}`)
      if (p.to === today) assert.equal(ov.kpis.inventoryValueMinor, fin.inventory.stockValueMinor, 'stock value now')
    }
  })

  test('cancelled visits and voided receipts are never counted', async () => {
    const all = await overview({ from: addDays(today, -89), to: today, grain: 'week' })
    const completed = app.db.prepare("SELECT COUNT(*) n FROM visits WHERE status = 'completed'").get().n
    assert.equal(all.kpis.visits, completed)
    const voided = app.db.prepare('SELECT amount_minor AS a FROM payment_receipts WHERE is_void = 1').get().a
    const valid = app.db.prepare('SELECT COALESCE(SUM(amount_minor), 0) s FROM payments WHERE is_void = 0').get().s
    assert.equal(all.kpis.receivedMinor, valid)
    assert.ok(voided > 0)
  })

  test('Admin cannot read any of it', async () => {
    for (const ch of ['analytics:overview', 'analytics:overviewQuiet', 'analytics:records', 'analytics:options']) {
      const r = await app.call(ADMIN, ch, { from: today, to: today, kind: 'payments' })
      assert.equal(r.ok, false)
      assert.equal(r.error.code, 'FORBIDDEN')
    }
  })
})

/** Spreads the records over the past weeks (throwaway test database only). */
function backdate(db, today, plan) {
  const TABLES = ['payments', 'payment_receipts', 'stock_movements', 'bills', 'visits', 'bill_lines', 'stock_purchases']
  const saved = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (${TABLES.map(() => '?').join(',')})`).all(...TABLES)
  db.transaction(() => {
    for (const t of saved) db.exec(`DROP TRIGGER ${t.name}`)
    const setReceipt = (rid, iso) => {
      db.prepare('UPDATE payment_receipts SET received_at = ?, created_at = ? WHERE id = ?').run(iso, iso, rid)
      db.prepare('UPDATE payments SET received_at = ?, created_at = ? WHERE receipt_id = ?').run(iso, iso, rid)
    }
    const setBill = (bid, iso) => {
      db.prepare('UPDATE bills SET bill_at = ?, created_at = ? WHERE id = ?').run(iso, iso, bid)
      db.prepare('UPDATE stock_movements SET created_at = ? WHERE bill_line_id IN (SELECT id FROM bill_lines WHERE bill_id = ?)').run(iso, bid)
    }
    for (const v of plan.visits) {
      const d = addDays(today, -v.daysAgo)
      db.prepare('UPDATE visits SET visit_at = ?, created_at = ? WHERE id = ?').run(at(d, v.time), at(d, v.time), v.visitId)
      for (const b of v.billIds) setBill(b, at(d, v.time))
      for (const r of v.receiptIds) setReceipt(r, v.payLaterDays ? at(addDays(d, v.payLaterDays), '12:00') : at(d, v.time, 50))
    }
    for (const s of plan.sales) {
      const d = addDays(today, -s.daysAgo)
      setBill(s.billId, at(d, '17:30'))
      for (const r of s.receiptIds) setReceipt(r, at(d, '17:33'))
    }
    for (const p of plan.purchases) {
      const iso = at(addDays(today, -p.daysAgo), '10:00')
      db.prepare('UPDATE stock_purchases SET purchased_at = ?, created_at = ? WHERE id = ?').run(iso, iso, p.id)
      db.prepare('UPDATE stock_movements SET created_at = ? WHERE purchase_item_id IN (SELECT id FROM stock_purchase_items WHERE purchase_id = ?)').run(iso, p.id)
    }
    for (const u of plan.uses) db.prepare('UPDATE stock_movements SET created_at = ? WHERE id = ?').run(at(addDays(today, -u.daysAgo), '13:00'), u.id)
    for (const t of saved) db.exec(t.sql)
  })()
  const n = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (${TABLES.map(() => '?').join(',')})`).get(...TABLES).n
  if (n !== saved.length) throw new Error('triggers were not restored')
}
