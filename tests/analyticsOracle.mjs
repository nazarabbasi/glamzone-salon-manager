/**
 * Independent cross-check ("oracle") for the Visualise figures (final testing phase, Nov 2026).
 *
 * Every figure is recomputed here straight from the tables with deliberately simple SQL. Nothing
 * from services/analytics.js is reused; only the shared definitions are (the same as Finance &
 * Reports):
 *   - a period is whole Pakistan days, midnight to midnight (UTC+5, no daylight saving);
 *   - revenue = bill subtotal − discount (tax excluded), by bill date, void bills excluded;
 *   - money received = valid payments on valid bills, by payment date;
 *   - outstanding = bills dated before the end of the period minus payments received before it;
 *   - visits = completed visits; a "new" customer is one whose first completed visit is in the period.
 *
 * verifyOverview(db, overview, opts) returns a list of human-readable mismatches (empty = all good),
 * so the same check runs in the test suite and against a copy of the synthetic Visualise dataset.
 */
const PKT_MS = 5 * 3600e3

export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
export const dayStartIso = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - PKT_MS).toISOString()
export const pkDate = (iso) => new Date(Date.parse(iso) + PKT_MS).toISOString().slice(0, 10)
export const mondayOf = (d) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7))
export const bucket = (d, grain) => (grain === 'week' ? mondayOf(d) : grain === 'month' ? `${d.slice(0, 7)}-01` : d)
const sum = (rows, f) => rows.reduce((s, r) => s + f(r), 0)

/** Recomputes the period's figures from the tables. filters: same shape as the Visualise filters. */
export function oracle(db, { from, to, grain = 'day', filters = {} }) {
  const start = dayStartIso(from)
  const end = dayStartIso(addDays(to, 1))
  const f = { staffId: null, serviceId: null, productId: null, productCategoryId: null, customerId: null, method: null, ...filters }
  const lineFilter = !!(f.staffId || f.serviceId || f.productId || f.productCategoryId)

  // ---- bill lines with their exact (unrounded) share of the bill's net amount
  const allBills = db.prepare('SELECT * FROM bills WHERE is_void = 0').all()
  const linesOf = new Map()
  for (const l of db
    .prepare(
      `SELECT bl.*, vs.service_id, sv.category_id AS svc_cat, sc.name AS svc_cat_name, p.category_id AS prod_cat, p.tracking_type
         FROM bill_lines bl LEFT JOIN visit_services vs ON vs.id = bl.visit_service_id LEFT JOIN services sv ON sv.id = vs.service_id
         LEFT JOIN service_categories sc ON sc.id = sv.category_id LEFT JOIN products p ON p.id = bl.product_id`
    )
    .all()) {
    if (!linesOf.has(l.bill_id)) linesOf.set(l.bill_id, [])
    linesOf.get(l.bill_id).push(l)
  }
  const lineOk = (l) =>
    (!f.staffId || l.staff_id === f.staffId) &&
    (!f.serviceId || l.service_id === f.serviceId) &&
    (!f.productId || l.product_id === f.productId) &&
    (!f.productCategoryId || l.prod_cat === f.productCategoryId)
  const billOk = (b) => (!f.customerId || b.customer_id === f.customerId) && (!lineFilter || (linesOf.get(b.id) ?? []).some(lineOk))
  const inPeriod = (iso) => iso >= start && iso < end

  const bills = allBills.filter((b) => inPeriod(b.bill_at) && billOk(b))
  const lines = []
  let discountedLines = 0
  for (const b of bills) {
    const ls = linesOf.get(b.id) ?? []
    const gross = sum(ls, (l) => l.line_total_minor)
    for (const l of ls) {
      const exact = gross ? ((b.subtotal_minor - b.discount_minor) * l.line_total_minor) / gross : 0
      if (b.discount_minor > 0) discountedLines++
      if (lineOk(l)) lines.push({ ...l, exactNet: exact, discounted: b.discount_minor > 0, bill_at: b.bill_at, customer_id: b.customer_id })
    }
  }
  const billNet = (b) => (lineFilter ? sum(lines.filter((l) => l.bill_id === b.id), (l) => l.exactNet) : b.subtotal_minor - b.discount_minor)
  const revenue = sum(bills, billNet)

  // ---- payments
  const payments = db
    .prepare('SELECT p.*, b.customer_id FROM payments p JOIN bills b ON b.id = p.bill_id WHERE p.is_void = 0 AND b.is_void = 0 AND p.received_at >= ? AND p.received_at < ?')
    .all(start, end)
    .filter((p) => (!f.method || p.method === f.method) && billOk(allBills.find((b) => b.id === p.bill_id)))
  const byMethod = { cash: 0, card: 0, online: 0 }
  for (const p of payments) byMethod[p.method] += p.amount_minor

  // ---- outstanding at the end of the period
  const paidBefore = db.prepare('SELECT COALESCE(SUM(amount_minor), 0) AS s FROM payments WHERE bill_id = ? AND is_void = 0 AND received_at < ?')
  const open = allBills
    .filter((b) => b.bill_at < end && billOk(b))
    .map((b) => ({ id: b.id, bill_at: b.bill_at, due: b.total_minor - paidBefore.get(b.id, end).s }))
    .filter((b) => b.due > 0)
  const aging = { '0-7': 0, '8-30': 0, '31-60': 0, '61+': 0 }
  const agingBills = { '0-7': 0, '8-30': 0, '31-60': 0, '61+': 0 }
  for (const b of open) {
    const days = Math.floor((Date.parse(end) - Date.parse(b.bill_at)) / 864e5)
    const k = days <= 7 ? '0-7' : days <= 30 ? '8-30' : days <= 60 ? '31-60' : '61+'
    aging[k] += b.due
    agingBills[k]++
  }

  // ---- visits and customers
  const firstVisit = new Map(db.prepare("SELECT customer_id, MIN(visit_at) AS first FROM visits WHERE status = 'completed' GROUP BY customer_id").all().map((r) => [r.customer_id, r.first]))
  const visitBills = (vid) => allBills.filter((b) => b.visit_id === vid || b.linked_visit_id === vid)
  const visits = db
    .prepare("SELECT * FROM visits WHERE status = 'completed' AND visit_at >= ? AND visit_at < ?")
    .all(start, end)
    .filter((v) => (!f.customerId || v.customer_id === f.customerId) && (!lineFilter || visitBills(v.id).some((b) => (linesOf.get(b.id) ?? []).some(lineOk))))
  const customers = new Set(visits.map((v) => v.customer_id))
  const newCustomers = [...customers].filter((c) => firstVisit.get(c) >= start).length
  const visitsPer = new Map()
  for (const v of visits) visitsPer.set(v.customer_id, (visitsPer.get(v.customer_id) ?? 0) + 1)
  const frequency = { 1: 0, 2: 0, 3: 0, '4+': 0 }
  for (const n of visitsPer.values()) frequency[n >= 4 ? '4+' : n]++
  const weekdays = [0, 0, 0, 0, 0, 0, 0]
  for (const v of visits) weekdays[(new Date(`${pkDate(v.visit_at)}T00:00:00Z`).getUTCDay() + 6) % 7]++
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 + 1
  const prevStart = dayStartIso(addDays(from, -days))
  const prevCustomers = new Set(
    db
      .prepare("SELECT DISTINCT customer_id AS c FROM visits WHERE status = 'completed' AND visit_at >= ? AND visit_at < ?")
      .all(prevStart, start)
      .map((r) => r.c)
      .filter((c) => !f.customerId || c === f.customerId)
  )
  const returned = [...prevCustomers].filter((c) => customers.has(c)).length

  // ---- services performed
  const servicesDone = db
    .prepare(
      `SELECT vs.*, v.visit_at, v.customer_id, sc.name AS category FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
         LEFT JOIN services s ON s.id = vs.service_id LEFT JOIN service_categories sc ON sc.id = s.category_id
        WHERE v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?`
    )
    .all(start, end)
    .filter((s) => (!f.staffId || s.staff_id === f.staffId) && (!f.serviceId || s.service_id === f.serviceId) && (!f.customerId || s.customer_id === f.customerId))
  const serviceCounts = new Map()
  for (const s of servicesDone) serviceCounts.set(s.service_id, (serviceCounts.get(s.service_id) ?? 0) + 1)
  const staffCategory = new Map() // staffId -> { total, [category]: n }
  for (const s of servicesDone) {
    const r = staffCategory.get(s.staff_id ?? 0) ?? { total: 0 }
    r.total++
    r[s.category ?? 'Other'] = (r[s.category ?? 'Other'] ?? 0) + 1
    staffCategory.set(s.staff_id ?? 0, r)
  }
  const serviceRevenue = new Map()
  const staffRevenue = new Map()
  for (const l of lines.filter((x) => x.line_type === 'service')) {
    serviceRevenue.set(l.service_id, (serviceRevenue.get(l.service_id) ?? 0) + l.exactNet)
    staffRevenue.set(l.staff_id ?? 0, (staffRevenue.get(l.staff_id ?? 0) ?? 0) + l.exactNet)
  }

  // ---- products
  const productLines = lines.filter((l) => l.line_type === 'product')
  const productsSold = Math.round(sum(productLines, (l) => (l.tracking_type === 'measured' ? 1000 : l.quantity_milli)) / 1000)
  const sold = new Map()
  for (const l of productLines) {
    const r = sold.get(l.product_id) ?? { quantityMilli: 0, revenue: 0 }
    r.quantityMilli += l.quantity_milli
    r.revenue += l.exactNet
    sold.set(l.product_id, r)
  }
  const prodCat = new Map(db.prepare('SELECT id, category_id FROM products').all().map((p) => [p.id, p.category_id]))
  const productOk = (pid) => (!f.productId || pid === f.productId) && (!f.productCategoryId || prodCat.get(pid) === f.productCategoryId)
  const moveEvents = new Map()
  for (const m of db.prepare("SELECT * FROM stock_movements WHERE movement_type IN ('sale', 'service_usage', 'empty') AND created_at >= ? AND created_at < ?").all(start, end)) {
    if (!productOk(m.product_id)) continue
    const r = moveEvents.get(m.product_id) ?? { events: 0, outMilli: 0 }
    r.events++
    r.outMilli += -m.qty_change_milli
    moveEvents.set(m.product_id, r)
  }
  const alerts = db
    .prepare(
      `SELECT p.id FROM products p JOIN product_categories c ON c.id = p.category_id
        WHERE p.deleted_at IS NULL AND p.is_active = 1 AND c.is_active = 1 AND (p.stock_qty_milli = 0 OR (p.min_stock_milli > 0 AND p.stock_qty_milli <= p.min_stock_milli))`
    )
    .all()
    .map((r) => r.id)
    .filter(productOk)
  const purchases = db
    .prepare(
      `SELECT sp.id, sp.purchased_at, SUM(COALESCE(i.line_cost_minor, 0)) AS cost FROM stock_purchases sp JOIN stock_purchase_items i ON i.purchase_id = sp.id
        WHERE sp.purchased_at >= ? AND sp.purchased_at < ? ${f.productId || f.productCategoryId ? `AND i.product_id IN (${[...prodCat.keys()].filter(productOk).join(',') || 0})` : ''} GROUP BY sp.id`
    )
    .all(start, end)

  // ---- series (per bucket)
  const series = new Map()
  const at = (iso) => {
    const k = bucket(pkDate(iso), grain)
    if (!series.has(k)) series.set(k, { revenue: 0, received: 0, cash: 0, card: 0, online: 0, bills: 0, visits: 0, newVisits: 0, services: 0, purchases: 0, deliveries: 0, discount: 0 })
    return series.get(k)
  }
  for (const b of bills) (at(b.bill_at).revenue += billNet(b)), at(b.bill_at).bills++, (at(b.bill_at).discount += lineFilter ? 0 : b.discount_minor)
  for (const p of payments) (at(p.received_at).received += p.amount_minor), (at(p.received_at)[p.method] += p.amount_minor)
  // "New" visit: a new customer's earliest visit among the (filtered) visits.
  const earliest = new Map()
  for (const v of visits) if (!earliest.has(v.customer_id) || v.visit_at < earliest.get(v.customer_id).visit_at) earliest.set(v.customer_id, v)
  for (const v of visits) (at(v.visit_at).visits++, firstVisit.get(v.customer_id) >= start && earliest.get(v.customer_id) === v && at(v.visit_at).newVisits++)
  for (const s of servicesDone) at(s.visit_at).services++
  for (const p of purchases) (at(p.purchased_at).purchases += p.cost), at(p.purchased_at).deliveries++

  return {
    start,
    end,
    discountedLines,
    kpis: {
      revenueMinor: Math.round(revenue),
      receivedMinor: sum(payments, (p) => p.amount_minor),
      outstandingMinor: sum(open, (b) => b.due),
      visits: visits.length,
      newCustomers,
      returningCustomers: customers.size - newCustomers,
      billCount: bills.length,
      averageBillMinor: bills.length ? Math.round(revenue / bills.length) : 0,
      servicesPerformed: servicesDone.length,
      retailSalesMinor: Math.round(sum(bills.filter((b) => !b.visit_id), billNet)),
      productsSold
    },
    byMethod,
    paymentCounts: { cash: payments.filter((p) => p.method === 'cash').length, card: payments.filter((p) => p.method === 'card').length, online: payments.filter((p) => p.method === 'online').length },
    aging,
    agingBills,
    openBills: open.length,
    discountedBills: lineFilter ? null : bills.filter((b) => b.discount_minor > 0).length,
    discountMinor: lineFilter ? null : sum(bills, (b) => b.discount_minor),
    distinctCustomers: customers.size,
    visitsPer,
    frequency,
    weekdays,
    retention: { previousCustomers: prevCustomers.size, returned },
    serviceCounts,
    serviceRevenue,
    staffCategory,
    staffRevenue,
    sold,
    moveEvents,
    alerts,
    purchases: { count: purchases.length, cost: sum(purchases, (p) => p.cost) },
    series
  }
}

/**
 * Compares a Visualise overview (analytics:overview) with the oracle. Returns mismatches.
 * Allocated line revenue (filters by employee/service/product, per-service and per-product revenue)
 * may differ from the exact share by rounding: at most 1 paisa per discounted line.
 */
export function verifyOverview(db, ov, { from, to, grain, filters = {} }) {
  const o = oracle(db, { from, to, grain, filters })
  const bad = []
  const eq = (label, got, want) => {
    if (got !== want) bad.push(`${label}: Visualise ${JSON.stringify(got)} ≠ records ${JSON.stringify(want)}`)
  }
  const near = (label, got, want, tol) => {
    if (Math.abs(got - want) > tol + 1e-9) bad.push(`${label}: Visualise ${got} ≠ records ${want.toFixed(2)} (allowed ±${tol})`)
  }
  const lineFilter = !!(filters.staffId || filters.serviceId || filters.productId || filters.productCategoryId)
  const tol = o.discountedLines

  // KPI tiles
  for (const [k, v] of Object.entries(o.kpis)) {
    if (lineFilter && ['revenueMinor', 'averageBillMinor', 'retailSalesMinor'].includes(k)) near(`KPI ${k}`, ov.kpis[k], v, tol)
    else eq(`KPI ${k}`, ov.kpis[k], v)
  }

  // rev-trend, rev-methods-trend, rev-avgbill, rev-discounts, cus-visits, cus-new-returning, inv-purchases (series)
  for (const s of ov.series) {
    const want = o.series.get(s.key) ?? { revenue: 0, received: 0, cash: 0, card: 0, online: 0, bills: 0, visits: 0, newVisits: 0, services: 0, purchases: 0, deliveries: 0, discount: 0 }
    if (lineFilter) near(`series ${s.key} revenue`, s.revenueMinor, want.revenue, tol)
    else eq(`series ${s.key} revenue`, s.revenueMinor, want.revenue)
    eq(`series ${s.key} received`, s.receivedMinor, want.received)
    for (const m of ['cash', 'card', 'online']) eq(`series ${s.key} ${m}`, s[m], want[m])
    eq(`series ${s.key} bills`, s.bills, want.bills)
    eq(`series ${s.key} visits`, s.visits, want.visits)
    eq(`series ${s.key} new visits`, s.newVisits, want.newVisits)
    eq(`series ${s.key} returning visits`, s.returningVisits, want.visits - want.newVisits)
    eq(`series ${s.key} services`, s.services, want.services)
    eq(`series ${s.key} purchases`, s.purchasesMinor, want.purchases)
    eq(`series ${s.key} deliveries`, s.deliveries, want.deliveries)
    if (!lineFilter) eq(`series ${s.key} discount`, s.discountMinor, want.discount)
  }
  const seriesKeys = new Set(ov.series.map((s) => s.key))
  for (const k of o.series.keys()) if (!seriesKeys.has(k)) bad.push(`series is missing bucket ${k}`)

  // rev-methods
  for (const m of ov.revenue.byMethod) eq(`by method ${m.key}`, m.amountMinor, o.byMethod[m.key]), eq(`payments ${m.key}`, m.payments, o.paymentCounts[m.key])
  // rev-outstanding
  for (const a of ov.revenue.aging) eq(`aging ${a.key}`, a.amountMinor, o.aging[a.key]), eq(`aging ${a.key} bills`, a.bills, o.agingBills[a.key])
  eq('open bills', ov.revenue.openBills, o.openBills)
  // rev-discounts
  if (!lineFilter) eq('discounted bills', ov.revenue.discountedBills, o.discountedBills), eq('discount total', ov.revenue.discountMinor, o.discountMinor)

  // cus-top
  for (const c of ov.customers.top) eq(`top customer ${c.name} visits`, c.visits, o.visitsPer.get(c.customerId) ?? 0)
  const topWant = [...o.visitsPer.values()].sort((a, z) => z - a).slice(0, ov.customers.top.length)
  eq('top customers order', JSON.stringify(ov.customers.top.filter((c) => c.visits > 0).map((c) => c.visits)), JSON.stringify(topWant.slice(0, ov.customers.top.filter((c) => c.visits > 0).length)))
  // cus-frequency
  for (const fr of ov.customers.frequency) eq(`frequency ${fr.key}`, fr.customers, o.frequency[fr.key])
  // cus-weekdays
  ov.customers.weekdays.forEach((w, i) => eq(`weekday ${w.label}`, w.visits, o.weekdays[i]))
  // cus-retention
  eq('retention previous customers', ov.customers.retention.previousCustomers, o.retention.previousCustomers)
  eq('retention returned', ov.customers.retention.returned, o.retention.returned)
  eq('distinct customers', ov.customers.distinctCustomers, o.distinctCustomers)

  // svc-top, svc-least, svc-revenue
  eq('services ranked', ov.services.ranking.reduce((s, r) => s + r.count, 0), o.kpis.servicesPerformed)
  for (const r of ov.services.ranking) {
    eq(`service ${r.name} count`, r.count, o.serviceCounts.get(r.serviceId) ?? 0)
    near(`service ${r.name} revenue`, r.revenueMinor, o.serviceRevenue.get(r.serviceId) ?? 0, tol)
  }
  const counts = ov.services.ranking.map((r) => r.count)
  if (counts.some((c, i) => i && c > counts[i - 1])) bad.push('service ranking is not sorted by count')
  // svc-trend: the top-5 popularity series add up to those services' counts
  for (const t of ov.services.top5) eq(`popularity ${t.name}`, ov.services.popularity.reduce((s, p) => s + (p[t.key] ?? 0), 0), o.serviceCounts.get(t.serviceId) ?? 0)
  // svc-staff
  for (const r of ov.services.staffDistribution) {
    const want = o.staffCategory.get(r.staffId ?? 0) ?? { total: 0 }
    eq(`staff ${r.name} services`, r.total, want.total)
    const parts = ov.services.categories.reduce((s, c) => s + (r[c] ?? 0), 0)
    eq(`staff ${r.name} category parts add up`, parts, r.total)
  }

  // inv-fast, inv-slow (events in the period), inv-sold, inv-alerts, inv-purchases
  for (const p of [...ov.inventory.fastMoving, ...ov.inventory.slowMoving]) {
    const want = o.moveEvents.get(p.productId) ?? { events: 0, outMilli: 0 }
    eq(`movement ${p.name} events`, p.events, want.events)
    eq(`movement ${p.name} quantity`, p.outMilli, want.outMilli)
  }
  for (const s of ov.inventory.sold) {
    const want = o.sold.get(s.productId) ?? { quantityMilli: 0, revenue: 0 }
    eq(`sold ${s.name} quantity`, s.quantityMilli, want.quantityMilli)
    near(`sold ${s.name} revenue`, s.revenueMinor, want.revenue, tol)
  }
  eq('stock alerts', JSON.stringify(ov.inventory.alerts.map((a) => a.productId).sort()), JSON.stringify([...o.alerts].sort()))
  eq('deliveries', ov.inventory.purchases.count, o.purchases.count)
  eq('delivery cost', ov.inventory.purchases.costMinor, o.purchases.cost)

  // emp-services (service revenue per employee)
  for (const e of ov.employees.rows) {
    if (!e.revenueMinor && !o.staffRevenue.get(e.staffId)) continue
    near(`employee ${e.name} revenue`, e.revenueMinor, o.staffRevenue.get(e.staffId) ?? 0, tol)
  }
  return bad
}

/** Last day of the bucket that starts on `key`. */
export function bucketEnd(key, grain) {
  if (grain === 'day') return key
  if (grain === 'week') return addDays(key, 6)
  const [y, m] = key.split('-').map(Number)
  return addDays(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), -1)
}

/**
 * Drill-down: the records behind each chart segment add up to the segment. `records(payload)` is
 * analytics:records. Returns mismatches.
 */
export function verifyDrillDowns(ov, records, { from, to, grain, filters = {} }) {
  const bad = []
  const eq = (label, got, want) => {
    if (got !== want) bad.push(`drill ${label}: records ${JSON.stringify(got)} ≠ chart ${JSON.stringify(want)}`)
  }
  const q = (kind, key, range = { from, to }) => records({ kind, key, ...range, filters, grain })
  const total = (r, k = 'amountMinor') => r.rows.reduce((s, x) => s + (x[k] ?? 0), 0)
  const lineFilter = !!(filters.staffId || filters.serviceId || filters.productId || filters.productCategoryId)
  const stockFilter = !!(filters.productId || filters.productCategoryId)

  // KPI tiles
  const allPayments = q('payments', null)
  if (!allPayments.truncated) eq('money received', total(allPayments), ov.kpis.receivedMinor)
  const allBills = q('bills', null)
  if (!allBills.truncated) {
    eq('bill count', allBills.rows.length, ov.kpis.billCount)
    if (!lineFilter) eq('revenue', total(allBills), ov.kpis.revenueMinor)
  }
  eq('outstanding', total(q('outstanding', null)), ov.kpis.outstandingMinor)
  const allVisits = q('visits', null)
  if (!allVisits.truncated) {
    eq('visits', allVisits.rows.length, ov.kpis.visits)
    eq('returning visits', q('visits', 'returning').rows.length, ov.series.reduce((s, x) => s + x.returningVisits, 0))
  }
  eq('new customers', q('visits', 'new').rows.length, ov.kpis.newCustomers)
  const svc = q('services', null)
  if (!svc.truncated) eq('services performed', svc.rows.length, ov.kpis.servicesPerformed)

  // rev-methods
  for (const m of ov.revenue.byMethod) {
    const r = q('payments', m.key)
    if (!r.truncated) eq(`${m.key} payments`, total(r), m.amountMinor), eq(`${m.key} payment count`, r.rows.length, m.payments)
    if (r.rows.some((x) => x.method !== m.key)) bad.push(`drill ${m.key}: contains other methods`)
  }
  // rev-outstanding
  for (const a of ov.revenue.aging) {
    const r = q('outstanding', a.key)
    eq(`aging ${a.key}`, total(r), a.amountMinor)
    eq(`aging ${a.key} bills`, r.rows.length, a.bills)
  }
  // rev-discounts
  if (!lineFilter) {
    const d = q('bills', 'discounted')
    eq('discounted bills', d.rows.length, ov.revenue.discountedBills)
    eq('discount total', total(d, 'discountMinor'), ov.revenue.discountMinor)
  }
  // Time-series points (rev-trend, rev-methods-trend, rev-avgbill, cus-visits, inv-purchases):
  // the page narrows the period to the clicked bucket, as here.
  for (const s of ov.series.filter((x) => x.bills || x.visits || x.receivedMinor || x.deliveries).slice(-4)) {
    const end = bucketEnd(s.key, grain)
    const range = { from: s.key < from ? from : s.key, to: end > to ? to : end }
    eq(`point ${s.key} payments`, total(q('payments', null, range)), s.receivedMinor)
    eq(`point ${s.key} bills`, q('bills', null, range).rows.length, s.bills)
    eq(`point ${s.key} visits`, q('visits', null, range).rows.length, s.visits)
    for (const m of ['cash', 'card', 'online']) eq(`point ${s.key} ${m}`, total(q('payments', m, range)), s[m])
    if (!stockFilter) eq(`point ${s.key} deliveries`, q('purchases', null, range).rows.length, s.deliveries)
  }
  // cus-top
  for (const c of ov.customers.top.slice(0, 3)) eq(`customer ${c.name}`, q('customer', c.customerId).rows.length, c.visits)
  // cus-weekdays
  if (!allVisits.truncated) for (const w of ov.customers.weekdays) eq(`weekday ${w.label}`, q('weekday', w.key).rows.length, w.visits)
  // svc-top / svc-least / svc-revenue / svc-trend
  for (const r of ov.services.ranking.slice(0, 4)) eq(`service ${r.name}`, q('services', r.serviceId).rows.length, r.count)
  // svc-staff, emp-services
  for (const r of ov.services.staffDistribution) eq(`staff ${r.name}`, q('staff', r.staffId ?? 0).rows.length, r.total)
  // inv-fast, inv-slow, inv-sold
  for (const p of ov.inventory.fastMoving.slice(0, 3)) {
    const rows = q('products', p.productId).rows.filter((x) => ['sale', 'service_usage', 'empty'].includes(x.type))
    eq(`product ${p.name} events`, rows.length, p.events)
  }
  // inv-alerts, inv-purchases
  if (!stockFilter) {
    eq('reorder list', q('alerts', null).rows.length, ov.inventory.alerts.length)
    const pr = q('purchases', null)
    eq('deliveries', pr.rows.length, ov.inventory.purchases.count)
    eq('delivery cost', total(pr), ov.inventory.purchases.costMinor)
  }
  // emp-attendance, emp-overtime, emp-rate: the employee's days
  if (ov.employees.attendanceInUse) {
    for (const e of ov.employees.rows.slice(0, 4)) {
      const r = q('attendance', e.staffId)
      eq(`attendance ${e.name} present days`, r.rows.filter((x) => x.checkIn !== '—').length, e.presentDays)
      eq(`attendance ${e.name} late`, r.rows.filter((x) => /^Late/.test(x.status)).length, e.lateArrivals)
      eq(`attendance ${e.name} overtime`, r.rows.reduce((s, x) => s + x.overtimeMinutes, 0), e.overtimeMinutes)
    }
  }
  return bad
}

/**
 * Attendance figures (emp-attendance, emp-overtime, emp-rate and the attendance KPIs) against the
 * Attendance module's own employee history for the same days. `history(staffId, from, to)` is
 * attendance:history; `today` is the current working day. Returns mismatches.
 */
export function verifyAttendance(ov, history, { from, to, today }) {
  const bad = []
  if (!ov.employees.attendanceInUse) return bad
  const eq = (label, got, want) => {
    if (got !== want) bad.push(`attendance ${label}: Visualise ${JSON.stringify(got)} ≠ Attendance ${JSON.stringify(want)}`)
  }
  let present = 0
  let scheduled = 0
  let overtime = 0
  for (const e of ov.employees.rows) {
    if (e.scheduledDays === 0 && e.presentDays === 0) continue
    const h = history(e.staffId, from, to)
    eq(`${e.name} present days`, e.presentDays, h.totals.daysWithAttendance)
    eq(`${e.name} late arrivals`, e.lateArrivals, h.totals.lateArrivals)
    eq(`${e.name} overtime minutes`, e.overtimeMinutes, h.totals.overtimeMinutes)
    eq(`${e.name} overtime days`, e.overtimeDays, h.totals.overtimeDays)
    eq(`${e.name} worked minutes`, e.workedMinutes, h.totals.workedMinutes)
    eq(`${e.name} scheduled days`, e.scheduledDays, h.days.filter((d) => d.scheduledStart).length)
    eq(`${e.name} absences`, e.absences, h.days.filter((d) => d.scheduledStart && !d.checkIn && d.workDate < today).length)
    present += e.presentDays
    scheduled += e.scheduledDays
    overtime += e.overtimeMinutes
  }
  eq('present days (KPI)', ov.kpis.presentDays, present)
  eq('overtime (KPI)', ov.kpis.overtimeMinutes, overtime)
  eq('attendance rate (KPI)', ov.kpis.attendanceRateBp, scheduled ? Math.round((present * 10000) / scheduled) : null)
  const series = ov.employees.attendanceSeries
  eq('attendance series present days', series.reduce((s, x) => s + x.present, 0), present)
  eq('attendance series overtime', series.reduce((s, x) => s + x.overtimeMinutes, 0), overtime)
  return bad
}

/** A comparison period's KPIs are exactly that period's own KPIs; the comparison series adds up. */
export function verifyComparison(ov, alone) {
  const bad = []
  if (JSON.stringify(ov.compare.kpis) !== JSON.stringify(alone.kpis)) bad.push(`comparison KPIs differ from the period's own: ${JSON.stringify(ov.compare.kpis)} vs ${JSON.stringify(alone.kpis)}`)
  const cs = ov.compareSeries
  const add = (k) => cs.reduce((s, x) => s + x[k], 0)
  if (add('revenueMinor') !== alone.kpis.revenueMinor) bad.push(`comparison series revenue ${add('revenueMinor')} ≠ ${alone.kpis.revenueMinor}`)
  if (add('receivedMinor') !== alone.kpis.receivedMinor) bad.push(`comparison series received ${add('receivedMinor')} ≠ ${alone.kpis.receivedMinor}`)
  if (add('visits') !== alone.kpis.visits) bad.push(`comparison series visits ${add('visits')} ≠ ${alone.kpis.visits}`)
  return bad
}
