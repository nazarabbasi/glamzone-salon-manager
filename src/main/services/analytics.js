/**
 * Visualise — the owner's interactive business-analytics centre (Super Admin only; the router checks
 * P.ANALYTICS_VIEW, which no Admin holds).
 *
 * Every figure comes from the real Glamzone records, with the same bases as Finance & Reports:
 *   Revenue          non-void bills by BILL date, after discounts, excluding tax (reports.js)
 *   Money received   valid payments by PAYMENT date
 *   Outstanding      what was still unpaid at the END of the period (bills up to then − payments up to then)
 *   Inventory value  weighted average cost replayed from the stock ledger up to the end of the period
 *   Attendance       the attendance service's own day summaries (corrections and overtime included)
 * Nothing is simulated or estimated. A comparison is only shown when the owner picks a comparison
 * period, and trends are computed from that period's real records.
 *
 * Filters (employee, service, product, product category, customer, payment method) narrow every
 * figure they meaningfully apply to; each widget says which filters it follows (`appliesTo`), and the
 * screen tells the owner when a filter does not affect a widget.
 */
import { validationError, notFound } from '../lib/errors.js'
import { fields, id as validId, oneOf } from '../lib/validate.js'
import { periodBounds, localDate, bucketOf, bucketsBetween, addDays } from '../lib/localTime.js'
import { replayLedger } from './costing.js'
import { daySummary, currentWorkDate, attendanceConfig } from './attendance.js'
import { getSetting } from './settings.js'

const MAX_DAYS = 731 // two years per period
const ATTENDANCE_MAX_DAYS = 400
const METHODS = ['cash', 'card', 'online']
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Split `total` across `weights` proportionally (same rule as Finance & Reports). */
function allocate(total, weights) {
  const sum = weights.reduce((s, w) => s + w, 0)
  if (sum === 0) return weights.map(() => 0)
  const out = weights.map((w) => Math.floor((total * w) / sum))
  let rest = total - out.reduce((s, v) => s + v, 0)
  const order = weights.map((w, i) => i).sort((a, b) => weights[b] - weights[a])
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) out[order[k]]++
  return out
}

export function defaultGrain(from, to) {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 + 1
  return days <= 31 ? 'day' : days <= 120 ? 'week' : 'month'
}

const dayCount = (b) => Math.round((Date.parse(`${b.to}T00:00:00Z`) - Date.parse(`${b.from}T00:00:00Z`)) / 864e5) + 1

// ------------------------------------------------------------------------------------------ filters

/** @returns {{ staffId: number|null, serviceId: number|null, productId: number|null, productCategoryId: number|null, customerId: number|null, method: string|null }} */
export function parseFilters(raw) {
  const f = fields(raw ?? {}, ['staffId', 'serviceId', 'productId', 'productCategoryId', 'customerId', 'method'])
  const opt = (v, label) => (v === null || v === undefined || v === '' ? null : validId(v, { label }))
  return {
    staffId: opt(f.staffId, 'Employee'),
    serviceId: opt(f.serviceId, 'Service'),
    productId: opt(f.productId, 'Product'),
    productCategoryId: opt(f.productCategoryId, 'Product category'),
    customerId: opt(f.customerId, 'Customer'),
    method: f.method === null || f.method === undefined || f.method === '' ? null : oneOf(f.method, METHODS, { label: 'Payment method' })
  }
}

const hasLineFilter = (f) => !!(f.staffId || f.serviceId || f.productId || f.productCategoryId)

/** SQL conditions on a bill line (aliases bl, vs, pr) for the employee / service / product filters. */
function lineConds(f) {
  const where = []
  const args = []
  if (f.staffId) where.push('bl.staff_id = ?') && args.push(f.staffId)
  if (f.serviceId) where.push('vs.service_id = ?') && args.push(f.serviceId)
  if (f.productId) where.push('bl.product_id = ?') && args.push(f.productId)
  if (f.productCategoryId) where.push('pr.category_id = ?') && args.push(f.productCategoryId)
  return { where, args }
}

/** "This bill has at least one line matching the filters" (alias of the bill: `b`). */
function billMatchSql(f) {
  const { where, args } = lineConds(f)
  if (!where.length) return { sql: '', args: [] }
  return {
    sql: ` AND EXISTS (SELECT 1 FROM bill_lines bl LEFT JOIN visit_services vs ON vs.id = bl.visit_service_id
                        LEFT JOIN products pr ON pr.id = bl.product_id WHERE bl.bill_id = b.id AND ${where.join(' AND ')})`,
    args
  }
}

// ------------------------------------------------------------------------------------------ facts

/** All records of one period that the figures are computed from. */
function loadFacts(db, b, f, replay) {
  const custSql = f.customerId ? ' AND b.customer_id = ?' : ''
  const custArgs = f.customerId ? [f.customerId] : []
  const bm = billMatchSql(f)

  // Bills and their lines (net of discount, allocated to lines like Finance & Reports).
  const bills = db
    .prepare(
      `SELECT b.id, b.bill_no, b.bill_at, b.customer_id, b.visit_id, b.linked_visit_id, b.subtotal_minor, b.discount_minor, b.total_minor
         FROM bills b WHERE b.is_void = 0 AND b.bill_at >= ? AND b.bill_at < ?${custSql}${bm.sql} ORDER BY b.bill_at, b.id`
    )
    .all(b.startIso, b.endIso, ...custArgs, ...bm.args)
  const lineRows = bills.length
    ? db
        .prepare(
          `SELECT bl.id, bl.bill_id, bl.line_type, bl.product_id, bl.staff_id, bl.description, bl.quantity_milli, bl.line_total_minor,
                  vs.service_id, sv.category_id AS service_category_id, sc.name AS service_category,
                  pr.category_id AS product_category_id, pr.tracking_type, pr.unit, st.full_name AS staff_name
             FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
             LEFT JOIN visit_services vs ON vs.id = bl.visit_service_id
             LEFT JOIN services sv ON sv.id = vs.service_id
             LEFT JOIN service_categories sc ON sc.id = sv.category_id
             LEFT JOIN products pr ON pr.id = bl.product_id
             LEFT JOIN staff st ON st.id = bl.staff_id
            WHERE b.is_void = 0 AND b.bill_at >= ? AND b.bill_at < ?${custSql} ORDER BY bl.id`
        )
        .all(b.startIso, b.endIso, ...custArgs)
    : []
  const byBill = new Map(bills.map((x) => [x.id, { ...x, lines: [] }]))
  for (const l of lineRows) byBill.get(l.bill_id)?.lines.push(l)
  const matches = (l) =>
    (!f.staffId || l.staff_id === f.staffId) &&
    (!f.serviceId || l.service_id === f.serviceId) &&
    (!f.productId || l.product_id === f.productId) &&
    (!f.productCategoryId || l.product_category_id === f.productCategoryId)
  const lines = []
  for (const bill of byBill.values()) {
    const weights = bill.lines.map((l) => l.line_total_minor)
    const nets = allocate(bill.subtotal_minor - bill.discount_minor, weights)
    const discounts = allocate(bill.discount_minor, weights)
    bill.netMinor = 0
    bill.discountMinor = 0
    bill.lines.forEach((l, i) => {
      if (!matches(l)) return
      l.netMinor = nets[i]
      l.discountMinor = discounts[i]
      l.at = bill.bill_at
      l.customerId = bill.customer_id
      bill.netMinor += nets[i]
      bill.discountMinor += discounts[i]
      lines.push(l)
    })
    // Without line filters the bill's own figures are used exactly (no rounding drift).
    if (!hasLineFilter(f)) (bill.netMinor = bill.subtotal_minor - bill.discount_minor), (bill.discountMinor = bill.discount_minor)
  }

  // Payments by payment date.
  const payments = db
    .prepare(
      `SELECT p.id, p.bill_id, p.method, p.amount_minor, p.received_at FROM payments p JOIN bills b ON b.id = p.bill_id
        WHERE p.is_void = 0 AND b.is_void = 0 AND p.received_at >= ? AND p.received_at < ?${f.method ? ' AND p.method = ?' : ''}${custSql}${bm.sql}`
    )
    .all(b.startIso, b.endIso, ...(f.method ? [f.method] : []), ...custArgs, ...bm.args)

  // Completed visits (filters: customer; employee / service / product through the visit's bills).
  const vm = hasLineFilter(f) ? visitMatchSql(f) : { sql: '', args: [] }
  const visits = db
    .prepare(
      `SELECT v.id, v.visit_at, v.customer_id FROM visits v
        WHERE v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?${f.customerId ? ' AND v.customer_id = ?' : ''}${vm.sql}
        ORDER BY v.visit_at`
    )
    .all(b.startIso, b.endIso, ...custArgs, ...vm.args)

  // Services performed (one row per service done; employee and service filters apply directly).
  const svcWhere = []
  const svcArgs = []
  if (f.staffId) svcWhere.push('vs.staff_id = ?') && svcArgs.push(f.staffId)
  if (f.serviceId) svcWhere.push('vs.service_id = ?') && svcArgs.push(f.serviceId)
  if (f.customerId) svcWhere.push('v.customer_id = ?') && svcArgs.push(f.customerId)
  const servicesDone = db
    .prepare(
      `SELECT vs.id, vs.visit_id, vs.service_id, vs.staff_id, vs.service_name, sc.name AS category, st.full_name AS staff_name, v.visit_at, v.customer_id
         FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
         LEFT JOIN services sv ON sv.id = vs.service_id LEFT JOIN service_categories sc ON sc.id = sv.category_id
         LEFT JOIN staff st ON st.id = vs.staff_id
        WHERE v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?${svcWhere.length ? ' AND ' + svcWhere.join(' AND ') : ''}`
    )
    .all(b.startIso, b.endIso, ...svcArgs)

  // Stock movements in the period (product / category filters).
  const products = productIndex(db)
  const productOk = (pid) => (!f.productId || pid === f.productId) && (!f.productCategoryId || products.get(pid)?.category_id === f.productCategoryId)
  const movements = replay.movements.filter((m) => m.at >= b.startIso && m.at < b.endIso && productOk(m.productId))

  return { b, bills: [...byBill.values()], lines, payments, visits, servicesDone, movements, productOk }
}

function visitMatchSql(f) {
  const { where, args } = lineConds(f)
  return {
    sql: ` AND EXISTS (SELECT 1 FROM bills b2 JOIN bill_lines bl ON bl.bill_id = b2.id LEFT JOIN visit_services vs ON vs.id = bl.visit_service_id
                        LEFT JOIN products pr ON pr.id = bl.product_id
                       WHERE (b2.visit_id = v.id OR b2.linked_visit_id = v.id) AND b2.is_void = 0 AND ${where.join(' AND ')})`,
    args
  }
}

function productIndex(db) {
  return new Map(
    db
      .prepare(
        `SELECT p.id, p.name, p.unit, p.category_id, p.tracking_type, p.stock_qty_milli, p.min_stock_milli, p.is_active, p.deleted_at,
                c.name AS category_name, c.is_active AS category_active
           FROM products p JOIN product_categories c ON c.id = p.category_id`
      )
      .all()
      .map((p) => [p.id, p])
  )
}

/** Unpaid amount at `endIso`: bills dated before it minus payments received before it (filters apply). */
function outstandingAt(db, endIso, f) {
  const bm = billMatchSql(f)
  const custSql = f.customerId ? ' AND b.customer_id = ?' : ''
  const custArgs = f.customerId ? [f.customerId] : []
  const rows = db
    .prepare(
      `SELECT b.id, b.bill_no, b.bill_at, b.customer_id, b.total_minor,
              COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.bill_id = b.id AND p.is_void = 0 AND p.received_at < ?), 0) AS paid
         FROM bills b WHERE b.is_void = 0 AND b.bill_at < ?${custSql}${bm.sql}`
    )
    .all(endIso, endIso, ...custArgs, ...bm.args)
  const open = rows.map((r) => ({ ...r, dueMinor: r.total_minor - r.paid })).filter((r) => r.dueMinor > 0)
  return { totalMinor: open.reduce((s, r) => s + r.dueMinor, 0), bills: open }
}

/** Stock value (weighted average cost) at `endIso`, replayed from the ledger. */
function inventoryValueAt(replay, endIso, productOk) {
  let v = 0
  for (const m of replay.movements) if (m.at < endIso && productOk(m.productId)) v += m.valueChange
  return v
}

// ------------------------------------------------------------------------------------------ attendance

function attendanceInUse(db) {
  return getSetting(db, 'attendance_enabled', false) === true || !!db.prepare('SELECT 1 FROM attendance_punches LIMIT 1').get()
}

/** Per-employee and per-bucket attendance for a period (days up to today only). */
function attendanceFacts(db, b, f, grain) {
  const today = currentWorkDate(db)
  const to = b.to < today ? b.to : today
  const out = { inUse: attendanceInUse(db), staff: [], buckets: new Map(), totals: { scheduledDays: 0, presentDays: 0, lateArrivals: 0, absences: 0, overtimeDays: 0, overtimeMinutes: 0, workedMinutes: 0 } }
  if (!out.inUse || to < b.from) return out
  if (dayCount({ from: b.from, to }) > ATTENDANCE_MAX_DAYS) throw validationError('Attendance figures are limited to about a year at a time. Choose a shorter period.')
  const staff = db
    .prepare(
      `SELECT s.id, s.full_name AS name FROM staff s
        WHERE (s.is_active = 1 OR EXISTS (SELECT 1 FROM attendance_punches p WHERE p.staff_id = s.id AND p.work_date BETWEEN ? AND ?))
          ${f.staffId ? 'AND s.id = ?' : ''}
          AND (EXISTS (SELECT 1 FROM fingerprint_enrollments e WHERE e.staff_id = s.id)
               OR EXISTS (SELECT 1 FROM attendance_punches p WHERE p.staff_id = s.id)
               OR EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.staff_id = s.id))
        ORDER BY s.full_name COLLATE NOCASE`
    )
    .all(b.from, to, ...(f.staffId ? [f.staffId] : []))
  for (const s of staff) {
    const row = { staffId: s.id, name: s.name, scheduledDays: 0, presentDays: 0, lateArrivals: 0, absences: 0, overtimeDays: 0, overtimeMinutes: 0, workedMinutes: 0 }
    for (let d = b.from; d <= to; d = addDays(d, 1)) {
      const day = daySummary(db, s.id, d, { today })
      const scheduled = !!day.scheduledStart
      const present = !!day.checkIn
      const absent = scheduled && !present && d < today
      const bk = bucketOf(d, grain)
      const bucket = out.buckets.get(bk) ?? { scheduled: 0, present: 0, late: 0, overtimeMinutes: 0 }
      if (scheduled) (row.scheduledDays++, bucket.scheduled++)
      if (present) (row.presentDays++, bucket.present++)
      if (day.late) (row.lateArrivals++, bucket.late++)
      if (absent) row.absences++
      if (day.overtime) row.overtimeDays++
      row.overtimeMinutes += day.overtimeMinutes
      bucket.overtimeMinutes += day.overtimeMinutes
      row.workedMinutes += day.workedMinutes ?? 0
      out.buckets.set(bk, bucket)
    }
    for (const k of Object.keys(out.totals)) out.totals[k] += row[k]
    out.staff.push(row)
  }
  return out
}

// ------------------------------------------------------------------------------------------ KPIs

function kpis(db, facts, f, replay, att, firstVisit) {
  const { b } = facts
  const revenue = facts.bills.reduce((s, x) => s + x.netMinor, 0)
  const retail = facts.bills.filter((x) => !x.visit_id).reduce((s, x) => s + x.netMinor, 0)
  const customersInPeriod = new Set(facts.visits.map((v) => v.customer_id))
  let fresh = 0
  for (const c of customersInPeriod) if ((firstVisit.get(c) ?? '') >= b.startIso) fresh++
  const productLines = facts.lines.filter((l) => l.line_type === 'product')
  const unitsSold = productLines.reduce((s, l) => s + (l.tracking_type === 'measured' ? 1000 : l.quantity_milli), 0)
  return {
    revenueMinor: revenue,
    receivedMinor: facts.payments.reduce((s, p) => s + p.amount_minor, 0),
    outstandingMinor: outstandingAt(db, b.endIso, f).totalMinor,
    visits: facts.visits.length,
    newCustomers: fresh,
    returningCustomers: customersInPeriod.size - fresh,
    averageBillMinor: facts.bills.length ? Math.round(revenue / facts.bills.length) : 0,
    billCount: facts.bills.length,
    servicesPerformed: facts.servicesDone.length,
    retailSalesMinor: retail,
    inventoryValueMinor: inventoryValueAt(replay, b.endIso, facts.productOk),
    productsSold: Math.round(unitsSold / 1000),
    attendanceRateBp: att.inUse && att.totals.scheduledDays ? Math.round((att.totals.presentDays * 10000) / att.totals.scheduledDays) : null,
    presentDays: att.totals.presentDays,
    overtimeMinutes: att.inUse ? att.totals.overtimeMinutes : null
  }
}

// ------------------------------------------------------------------------------------------ overview

/**
 * @param {{ from: string, to: string, compareFrom?: string, compareTo?: string, filters?: object, grain?: string }} payload
 */
export function analyticsOverview(db, payload) {
  const p = fields(payload, ['from', 'to', 'compareFrom', 'compareTo', 'filters', 'grain'])
  const cur = periodBounds(p.from, p.to, { maxDays: MAX_DAYS })
  const cmp = p.compareFrom || p.compareTo ? periodBounds(p.compareFrom, p.compareTo, { maxDays: MAX_DAYS }) : null
  const f = parseFilters(p.filters)
  const grain = p.grain ? oneOf(p.grain, ['day', 'week', 'month'], { label: 'Grouping' }) : defaultGrain(cur.from, cur.to)
  const keys = bucketsBetween(cur.from, cur.to, grain)
  if (keys.length > 400) throw validationError('Too many points; choose weekly or monthly grouping.')
  const bucketOfIso = (iso) => bucketOf(localDate(iso), grain)

  const replay = replayLedger(db)
  const facts = loadFacts(db, cur, f, replay)
  const firstVisit = new Map(
    db.prepare("SELECT customer_id, MIN(visit_at) AS first FROM visits WHERE status = 'completed' GROUP BY customer_id").all().map((r) => [r.customer_id, r.first])
  )
  const att = attendanceFacts(db, cur, f, grain)
  const kpiNow = kpis(db, facts, f, replay, att, firstVisit)

  let compare = null
  let cmpFacts = null
  if (cmp) {
    cmpFacts = loadFacts(db, cmp, f, replay)
    const cmpAtt = attendanceFacts(db, cmp, f, grain)
    compare = { period: { from: cmp.from, to: cmp.to }, kpis: kpis(db, cmpFacts, f, replay, cmpAtt, firstVisit), keys: bucketsBetween(cmp.from, cmp.to, grain) }
  }

  // ---------------------------------------------------------------- time series
  const series = new Map(
    keys.map((k) => [k, { key: k, revenueMinor: 0, receivedMinor: 0, cash: 0, card: 0, online: 0, discountMinor: 0, bills: 0, visits: 0, newVisits: 0, returningVisits: 0, services: 0, consumedMinor: 0, purchasesMinor: 0, deliveries: 0 }])
  )
  const at = (iso) => series.get(bucketOfIso(iso))
  for (const x of facts.bills) {
    const s = at(x.bill_at)
    if (!s) continue
    s.revenueMinor += x.netMinor
    s.discountMinor += x.discountMinor
    s.bills++
  }
  for (const x of facts.payments) {
    const s = at(x.received_at)
    if (s) (s.receivedMinor += x.amount_minor), (s[x.method] += x.amount_minor)
  }
  // A visit counts as "new" when it is a new customer's first visit among the visits shown (with an
  // employee / service / product filter, the first one that matches it), so the new-visit points
  // always add up to the New customers figure.
  const firstShown = new Map()
  for (const v of facts.visits) if (!firstShown.has(v.customer_id)) firstShown.set(v.customer_id, v.id)
  for (const v of facts.visits) {
    const s = at(v.visit_at)
    if (!s) continue
    s.visits++
    if ((firstVisit.get(v.customer_id) ?? '') >= cur.startIso && firstShown.get(v.customer_id) === v.id) s.newVisits++
    else s.returningVisits++
  }
  for (const sv of facts.servicesDone) {
    const s = at(sv.visit_at)
    if (s) s.services++
  }
  for (const m of facts.movements) {
    const s = at(m.at)
    if (!s) continue
    if (m.category === 'cogs' || m.category === 'supplies') s.consumedMinor += -m.valueChange
  }
  const purchases = db
    .prepare(
      `SELECT sp.id, sp.purchased_at, sp.supplier_name, COALESCE(SUM(i.line_cost_minor), 0) AS cost, COUNT(i.id) AS lines,
              SUM(CASE WHEN i.line_cost_minor IS NULL THEN 1 ELSE 0 END) AS uncosted
         FROM stock_purchases sp JOIN stock_purchase_items i ON i.purchase_id = sp.id JOIN products p ON p.id = i.product_id
        WHERE sp.purchased_at >= ? AND sp.purchased_at < ?${f.productId ? ' AND i.product_id = ?' : ''}${f.productCategoryId ? ' AND p.category_id = ?' : ''}
        GROUP BY sp.id`
    )
    .all(cur.startIso, cur.endIso, ...(f.productId ? [f.productId] : []), ...(f.productCategoryId ? [f.productCategoryId] : []))
  for (const x of purchases) {
    const s = at(x.purchased_at)
    if (s) (s.purchasesMinor += x.cost), s.deliveries++
  }

  // Comparison series aligned by position (1st day vs 1st day, …).
  let compareSeries = null
  if (cmpFacts) {
    const cs = new Map(compare.keys.map((k) => [k, { key: k, revenueMinor: 0, receivedMinor: 0, visits: 0 }]))
    for (const x of cmpFacts.bills) {
      const s = cs.get(bucketOfIso(x.bill_at))
      if (s) s.revenueMinor += x.netMinor
    }
    for (const x of cmpFacts.payments) {
      const s = cs.get(bucketOfIso(x.received_at))
      if (s) s.receivedMinor += x.amount_minor
    }
    for (const v of cmpFacts.visits) {
      const s = cs.get(bucketOfIso(v.visit_at))
      if (s) s.visits++
    }
    compareSeries = [...cs.values()]
  }

  // ---------------------------------------------------------------- revenue section
  const byMethod = { cash: 0, card: 0, online: 0 }
  const methodCount = { cash: 0, card: 0, online: 0 }
  for (const x of facts.payments) (byMethod[x.method] += x.amount_minor), methodCount[x.method]++
  const out = outstandingAt(db, cur.endIso, f)
  const endMs = Date.parse(cur.endIso)
  const AGES = [
    { key: '0-7', label: '0–7 days', max: 7 },
    { key: '8-30', label: '8–30 days', max: 30 },
    { key: '31-60', label: '31–60 days', max: 60 },
    { key: '61+', label: 'Over 60 days', max: Infinity }
  ]
  const aging = AGES.map((a) => ({ key: a.key, label: a.label, amountMinor: 0, bills: 0 }))
  for (const x of out.bills) {
    const days = Math.floor((endMs - Date.parse(x.bill_at)) / 864e5)
    const i = AGES.findIndex((a) => days <= a.max)
    aging[i].amountMinor += x.dueMinor
    aging[i].bills++
  }
  const discountedBills = facts.bills.filter((x) => x.discountMinor > 0).length

  // ---------------------------------------------------------------- customers section
  const customerNames = new Map(db.prepare('SELECT id, full_name FROM customers').all().map((c) => [c.id, c.full_name]))
  const perCustomer = new Map()
  for (const v of facts.visits) {
    const c = perCustomer.get(v.customer_id) ?? { customerId: v.customer_id, name: customerNames.get(v.customer_id) ?? 'Customer', visits: 0, spentMinor: 0 }
    c.visits++
    perCustomer.set(v.customer_id, c)
  }
  for (const x of facts.bills) {
    if (!x.customer_id) continue
    const c = perCustomer.get(x.customer_id) ?? { customerId: x.customer_id, name: customerNames.get(x.customer_id) ?? 'Customer', visits: 0, spentMinor: 0 }
    c.spentMinor += x.netMinor
    perCustomer.set(x.customer_id, c)
  }
  const customersList = [...perCustomer.values()]
  const frequency = [
    { key: '1', label: '1 visit', customers: 0 },
    { key: '2', label: '2 visits', customers: 0 },
    { key: '3', label: '3 visits', customers: 0 },
    { key: '4+', label: '4 or more', customers: 0 }
  ]
  for (const c of customersList) if (c.visits > 0) frequency[Math.min(c.visits, 4) - 1].customers++
  const weekdays = WEEKDAYS.map((label, i) => ({ key: String(i), label, visits: 0 }))
  for (const v of facts.visits) {
    const d = localDate(v.visit_at)
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay()
    weekdays[(dow + 6) % 7].visits++
  }
  // Retention: of the customers who visited in the equally long period just before, how many came back.
  const len = dayCount(cur)
  const prev = periodBounds(addDays(cur.from, -len), addDays(cur.from, -1), { maxDays: MAX_DAYS })
  const prevCustomers = new Set(
    db
      .prepare(`SELECT DISTINCT customer_id FROM visits WHERE status = 'completed' AND visit_at >= ? AND visit_at < ?${f.customerId ? ' AND customer_id = ?' : ''}`)
      .all(prev.startIso, prev.endIso, ...(f.customerId ? [f.customerId] : []))
      .map((r) => r.customer_id)
  )
  const nowCustomers = new Set(facts.visits.map((v) => v.customer_id))
  let retained = 0
  for (const c of prevCustomers) if (nowCustomers.has(c)) retained++
  const spenders = customersList.filter((c) => c.spentMinor > 0)

  // ---------------------------------------------------------------- services section
  const svcMap = new Map()
  for (const sv of facts.servicesDone) {
    const k = sv.service_id
    const s = svcMap.get(k) ?? { serviceId: k, name: sv.service_name, category: sv.category ?? '—', count: 0, revenueMinor: 0 }
    s.count++
    svcMap.set(k, s)
  }
  for (const l of facts.lines) {
    if (l.line_type !== 'service') continue
    const s = svcMap.get(l.service_id) ?? { serviceId: l.service_id, name: l.description, category: l.service_category ?? '—', count: 0, revenueMinor: 0 }
    s.revenueMinor += l.netMinor
    svcMap.set(l.service_id, s)
  }
  const serviceRank = [...svcMap.values()].sort((a, z) => z.count - a.count || z.revenueMinor - a.revenueMinor)
  // Popularity over time: the five most performed services.
  const top5 = serviceRank.slice(0, 5).map((s) => s.serviceId)
  const svcSeries = keys.map((k) => ({ key: k, ...Object.fromEntries(top5.map((id) => [`s${id}`, 0])) }))
  const svcIdx = new Map(keys.map((k, i) => [k, i]))
  for (const sv of facts.servicesDone) {
    if (!top5.includes(sv.service_id)) continue
    const i = svcIdx.get(bucketOfIso(sv.visit_at))
    if (i !== undefined) svcSeries[i][`s${sv.service_id}`]++
  }
  // Employee × service category.
  const staffSvc = new Map()
  const catTotals = new Map()
  for (const sv of facts.servicesDone) {
    const k = sv.staff_id ?? 0
    const r = staffSvc.get(k) ?? { staffId: sv.staff_id, name: sv.staff_name ?? 'Unassigned', total: 0, byCategory: {} }
    const cat = sv.category ?? 'Other'
    r.total++
    r.byCategory[cat] = (r.byCategory[cat] ?? 0) + 1
    catTotals.set(cat, (catTotals.get(cat) ?? 0) + 1)
    staffSvc.set(k, r)
  }
  const topCats = [...catTotals.entries()].sort((a, z) => z[1] - a[1]).map(([c]) => c)
  const shownCats = topCats.slice(0, 5)
  const staffDistribution = [...staffSvc.values()]
    .sort((a, z) => z.total - a.total)
    .map((r) => {
      const row = { staffId: r.staffId, name: r.name, total: r.total }
      let other = 0
      for (const [c, n] of Object.entries(r.byCategory)) if (shownCats.includes(c)) row[c] = n
      else other += n
      for (const c of shownCats) row[c] ??= 0
      if (topCats.length > shownCats.length) row.Other = other
      return row
    })
  const staffRevenue = new Map()
  for (const l of facts.lines) {
    if (l.line_type !== 'service') continue
    const k = l.staff_id ?? 0
    const r = staffRevenue.get(k) ?? { staffId: l.staff_id, name: l.staff_name ?? 'Unassigned', services: 0, revenueMinor: 0 }
    r.services++
    r.revenueMinor += l.netMinor
    staffRevenue.set(k, r)
  }

  // ---------------------------------------------------------------- inventory section
  const products = productIndex(db)
  const moved = new Map()
  for (const m of facts.movements) {
    if (!['sale', 'service_usage', 'empty'].includes(m.type) && !(m.type === 'adjustment' && m.qtyChangeMilli < 0)) continue
    if (m.type === 'adjustment') continue // losses are not "movement" of stock to customers
    const r = moved.get(m.productId) ?? { productId: m.productId, outMilli: 0, events: 0 }
    r.outMilli += -m.qtyChangeMilli
    r.events++
    moved.set(m.productId, r)
  }
  const liveProducts = [...products.values()].filter((p) => !p.deleted_at && p.is_active === 1 && p.category_active === 1 && facts.productOk(p.id))
  const movement = liveProducts.map((p) => ({
    productId: p.id,
    name: p.name,
    unit: p.unit,
    category: p.category_name,
    measured: p.tracking_type === 'measured',
    outMilli: moved.get(p.id)?.outMilli ?? 0,
    events: moved.get(p.id)?.events ?? 0
  }))
  const fastMoving = [...movement].filter((x) => x.events > 0).sort((a, z) => z.events - a.events || z.outMilli - a.outMilli).slice(0, 8)
  const slowMoving = [...movement].sort((a, z) => a.events - z.events || a.outMilli - z.outMilli).slice(0, 8)
  const sold = new Map()
  for (const l of facts.lines) {
    if (l.line_type !== 'product') continue
    const r = sold.get(l.product_id) ?? { productId: l.product_id, name: l.description, unit: l.unit, measured: l.tracking_type === 'measured', quantityMilli: 0, revenueMinor: 0 }
    r.quantityMilli += l.quantity_milli
    r.revenueMinor += l.netMinor
    sold.set(l.product_id, r)
  }
  const valueByCategory = new Map()
  for (const [pid, st] of replay.products) {
    const p = products.get(pid)
    if (!p || !facts.productOk(pid) || st.value <= 0) continue
    valueByCategory.set(p.category_name, (valueByCategory.get(p.category_name) ?? 0) + st.value)
  }
  const stockAlerts = liveProducts
    .map((p) => ({
      productId: p.id,
      name: p.name,
      unit: p.unit,
      category: p.category_name,
      measured: p.tracking_type === 'measured',
      stockMilli: p.stock_qty_milli,
      minMilli: p.min_stock_milli,
      status: p.stock_qty_milli === 0 ? 'out' : p.min_stock_milli > 0 && p.stock_qty_milli <= p.min_stock_milli ? 'low' : 'ok'
    }))
    .filter((p) => p.status !== 'ok')
    .sort((a, z) => (a.status === z.status ? a.name.localeCompare(z.name) : a.status === 'out' ? -1 : 1))

  // ---------------------------------------------------------------- employees section
  const empRows = new Map()
  for (const r of att.staff) empRows.set(r.staffId, { ...r, services: 0, revenueMinor: 0 })
  for (const r of staffRevenue.values()) {
    if (!r.staffId) continue
    const e = empRows.get(r.staffId) ?? { staffId: r.staffId, name: r.name, scheduledDays: 0, presentDays: 0, lateArrivals: 0, absences: 0, overtimeDays: 0, overtimeMinutes: 0, workedMinutes: 0 }
    e.services = r.services
    e.revenueMinor = r.revenueMinor
    empRows.set(r.staffId, e)
  }
  for (const r of staffSvc.values()) {
    if (!r.staffId) continue
    const e = empRows.get(r.staffId)
    if (e && !e.services) e.services = r.total
  }
  const attendanceSeries = keys.map((k) => {
    const x = att.buckets.get(k) ?? { scheduled: 0, present: 0, late: 0, overtimeMinutes: 0 }
    return { key: k, rateBp: x.scheduled ? Math.round((x.present * 10000) / x.scheduled) : null, present: x.present, late: x.late, overtimeMinutes: x.overtimeMinutes }
  })

  return {
    generatedAt: new Date().toISOString(),
    period: { from: cur.from, to: cur.to, days: len },
    grain,
    filters: f,
    kpis: kpiNow,
    compare: compare && { period: compare.period, kpis: compare.kpis },
    series: [...series.values()],
    compareSeries,
    revenue: {
      byMethod: METHODS.map((m) => ({ key: m, amountMinor: byMethod[m], payments: methodCount[m] })),
      aging,
      openBills: out.bills.length,
      discountedBills,
      discountMinor: facts.bills.reduce((s, x) => s + x.discountMinor, 0)
    },
    customers: {
      top: [...customersList].sort((a, z) => z.visits - a.visits || z.spentMinor - a.spentMinor).slice(0, 10),
      frequency,
      weekdays,
      retention: { previous: { from: prev.from, to: prev.to }, previousCustomers: prevCustomers.size, returned: retained, rateBp: prevCustomers.size ? Math.round((retained * 10000) / prevCustomers.size) : null },
      averageSpendMinor: spenders.length ? Math.round(spenders.reduce((s, c) => s + c.spentMinor, 0) / spenders.length) : 0,
      distinctCustomers: nowCustomers.size
    },
    services: {
      ranking: serviceRank,
      top5: serviceRank.slice(0, 5).map((s) => ({ key: `s${s.serviceId}`, serviceId: s.serviceId, name: s.name })),
      popularity: svcSeries,
      categories: [...shownCats, ...(topCats.length > shownCats.length ? ['Other'] : [])],
      staffDistribution
    },
    inventory: {
      fastMoving,
      slowMoving,
      sold: [...sold.values()].sort((a, z) => z.revenueMinor - a.revenueMinor).slice(0, 10),
      valueByCategory: [...valueByCategory.entries()].map(([name, valueMinor]) => ({ name, valueMinor })).sort((a, z) => z.valueMinor - a.valueMinor),
      alerts: stockAlerts,
      purchases: { count: purchases.length, costMinor: purchases.reduce((s, x) => s + x.cost, 0), uncostedLines: purchases.reduce((s, x) => s + x.uncosted, 0) }
    },
    employees: {
      attendanceInUse: att.inUse,
      overtimeAfter: attendanceConfig(db).overtimeAfter,
      rows: [...empRows.values()].sort((a, z) => a.name.localeCompare(z.name)),
      attendanceSeries
    }
  }
}

// ------------------------------------------------------------------------------------------ options

/** Choices for the filter menus. */
export function analyticsOptions(db) {
  return {
    staff: db.prepare("SELECT id, full_name AS name, is_active AS active FROM staff ORDER BY is_active DESC, full_name COLLATE NOCASE").all(),
    services: db.prepare('SELECT s.id, s.name, c.name AS category FROM services s JOIN service_categories c ON c.id = s.category_id ORDER BY s.name COLLATE NOCASE').all(),
    products: db.prepare('SELECT p.id, p.name, c.name AS category FROM products p JOIN product_categories c ON c.id = p.category_id WHERE p.deleted_at IS NULL ORDER BY p.name COLLATE NOCASE').all(),
    productCategories: db.prepare('SELECT id, name FROM product_categories ORDER BY name COLLATE NOCASE').all(),
    customers: db
      .prepare(
        `SELECT c.id, c.full_name AS name, c.phone FROM customers c
          WHERE c.deleted_at IS NULL ORDER BY (SELECT MAX(visit_at) FROM visits v WHERE v.customer_id = c.id) DESC, c.full_name COLLATE NOCASE LIMIT 500`
      )
      .all(),
    methods: METHODS
  }
}

// ------------------------------------------------------------------------------------------ drill-down

const COLUMNS = {
  date: { key: 'at', label: 'Date', kind: 'datetime' },
  customer: { key: 'customer', label: 'Customer' },
  amount: { key: 'amountMinor', label: 'Amount', kind: 'money', align: 'right' }
}

/**
 * The records behind a chart segment or data point ("open the underlying records").
 * @param {{ kind: string, key?: string|number|null, from: string, to: string, filters?: object, grain?: string }} payload
 */
export function analyticsRecords(db, payload) {
  const p = fields(payload, ['kind', 'key', 'from', 'to', 'filters', 'grain'])
  const kind = oneOf(p.kind, ['payments', 'bills', 'outstanding', 'services', 'staff', 'products', 'customer', 'visits', 'weekday', 'attendance', 'purchases', 'alerts'], { label: 'Record type' })
  let b = periodBounds(p.from, p.to, { maxDays: MAX_DAYS })
  const f = parseFilters(p.filters)
  const grain = p.grain ? oneOf(p.grain, ['day', 'week', 'month'], { label: 'Grouping' }) : defaultGrain(b.from, b.to)
  const key = p.key === undefined || p.key === null || p.key === '' ? null : String(p.key)
  // A bucket key narrows the period to that day / week / month.
  if (key && /^\d{4}-\d{2}-\d{2}$/.test(key) && ['bills', 'visits', 'payments', 'purchases'].includes(kind)) {
    const end = grain === 'month' ? addDays(bucketsBetween(key, addDays(key, 40), 'month')[1] ?? addDays(key, 31), -1) : grain === 'week' ? addDays(key, 6) : key
    b = periodBounds(key < b.from ? b.from : key, end > b.to ? b.to : end, { maxDays: MAX_DAYS })
  }
  const limit = 400
  const custSql = f.customerId ? ' AND b.customer_id = ?' : ''
  const custArgs = f.customerId ? [f.customerId] : []
  const bm = billMatchSql(f)
  const period = { from: b.from, to: b.to }

  switch (kind) {
    case 'payments': {
      const method = key && METHODS.includes(key) ? key : f.method
      // A segment of another method than the payment-method filter has no records.
      const excluded = !!(f.method && method !== f.method)
      const rows = db
        .prepare(
          `SELECT p.id, p.received_at AS at, p.method, p.amount_minor AS amountMinor, b.bill_no AS billNo, c.full_name AS customer, c.id AS customerId,
                  r.receipt_no AS receiptNo, u.display_name AS receivedBy
             FROM payments p JOIN bills b ON b.id = p.bill_id LEFT JOIN customers c ON c.id = b.customer_id
             LEFT JOIN payment_receipts r ON r.id = p.receipt_id LEFT JOIN users u ON u.id = p.received_by
            WHERE p.is_void = 0 AND b.is_void = 0 AND p.received_at >= ? AND p.received_at < ?${method ? ' AND p.method = ?' : ''}${custSql}${bm.sql}${excluded ? ' AND 0' : ''}
            ORDER BY p.received_at DESC LIMIT ${limit}`
        )
        .all(b.startIso, b.endIso, ...(method ? [method] : []), ...custArgs, ...bm.args)
      return result(`${method ? method[0].toUpperCase() + method.slice(1) + ' payments' : 'Payments'}`, period, [COLUMNS.date, { key: 'receiptNo', label: 'Receipt' }, { key: 'billNo', label: 'Bill' }, COLUMNS.customer, { key: 'method', label: 'Method', kind: 'method' }, { key: 'receivedBy', label: 'Received by' }, COLUMNS.amount], rows, (r) => (r.customerId ? `/customers/${r.customerId}` : null))
    }
    case 'bills': {
      const discounted = key === 'discounted'
      const rows = db
        .prepare(
          `SELECT b.id, b.bill_at AS at, b.bill_no AS billNo, c.full_name AS customer, c.id AS customerId, b.visit_id AS visitId,
                  b.subtotal_minor - b.discount_minor AS amountMinor, b.discount_minor AS discountMinor, b.payment_status AS status
             FROM bills b LEFT JOIN customers c ON c.id = b.customer_id
            WHERE b.is_void = 0 AND b.bill_at >= ? AND b.bill_at < ?${discounted ? ' AND b.discount_minor > 0' : ''}${custSql}${bm.sql}
            ORDER BY b.bill_at DESC LIMIT ${limit}`
        )
        .all(b.startIso, b.endIso, ...custArgs, ...bm.args)
        .map((r) => ({ ...r, type: r.visitId ? 'Visit' : 'Retail sale' }))
      return result(discounted ? 'Discounted bills' : 'Bills', period, [COLUMNS.date, { key: 'billNo', label: 'Bill' }, COLUMNS.customer, { key: 'type', label: 'Type' }, { key: 'status', label: 'Payment', kind: 'payment' }, { key: 'discountMinor', label: 'Discount', kind: 'money', align: 'right' }, { key: 'amountMinor', label: 'Revenue', kind: 'money', align: 'right' }], rows, (r) => (r.customerId ? `/customers/${r.customerId}` : null))
    }
    case 'outstanding': {
      const out = outstandingAt(db, b.endIso, f)
      const endMs = Date.parse(b.endIso)
      const ranges = { '0-7': [0, 7], '8-30': [8, 30], '31-60': [31, 60], '61+': [61, Infinity] }
      const [lo, hi] = ranges[key] ?? [0, Infinity]
      const rows = out.bills
        .map((x) => ({ at: x.bill_at, billNo: x.bill_no, customer: db.prepare('SELECT full_name FROM customers WHERE id = ?').get(x.customer_id)?.full_name ?? 'Walk-in', customerId: x.customer_id, days: Math.floor((endMs - Date.parse(x.bill_at)) / 864e5), totalMinor: x.total_minor, amountMinor: x.dueMinor }))
        .filter((r) => r.days >= lo && r.days <= hi)
        .sort((a, z) => z.days - a.days)
      return result('Unpaid balances', period, [{ key: 'at', label: 'Bill date', kind: 'datetime' }, { key: 'billNo', label: 'Bill' }, COLUMNS.customer, { key: 'days', label: 'Age (days)', align: 'right' }, { key: 'totalMinor', label: 'Bill total', kind: 'money', align: 'right' }, { key: 'amountMinor', label: 'Still unpaid', kind: 'money', align: 'right' }], rows, (r) => (r.customerId ? `/checkout?customerId=${r.customerId}` : null))
    }
    case 'services':
    case 'staff': {
      const where = []
      const args = []
      if (kind === 'services' && key) where.push('vs.service_id = ?') && args.push(Number(key))
      if (kind === 'staff' && key) where.push(key === '0' ? 'vs.staff_id IS NULL' : 'vs.staff_id = ?') && key !== '0' && args.push(Number(key))
      if (f.staffId) where.push('vs.staff_id = ?') && args.push(f.staffId)
      if (f.serviceId) where.push('vs.service_id = ?') && args.push(f.serviceId)
      if (f.customerId) where.push('v.customer_id = ?') && args.push(f.customerId)
      const rows = db
        .prepare(
          `SELECT vs.id, v.visit_at AS at, v.id AS visitId, c.full_name AS customer, c.id AS customerId, vs.service_name AS service, st.full_name AS staff,
                  bl.line_total_minor AS amountMinor
             FROM visit_services vs JOIN visits v ON v.id = vs.visit_id JOIN customers c ON c.id = v.customer_id
             LEFT JOIN staff st ON st.id = vs.staff_id LEFT JOIN bill_lines bl ON bl.visit_service_id = vs.id
            WHERE v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?${where.length ? ' AND ' + where.join(' AND ') : ''}
            ORDER BY v.visit_at DESC LIMIT ${limit}`
        )
        .all(b.startIso, b.endIso, ...args)
      const title = rows[0] ? (kind === 'services' && key ? rows[0].service : kind === 'staff' && key ? `Services by ${rows[0].staff ?? 'unassigned'}` : 'Services performed') : 'Services performed'
      return result(title, period, [COLUMNS.date, COLUMNS.customer, { key: 'service', label: 'Service' }, { key: 'staff', label: 'Done by' }, { key: 'amountMinor', label: 'Price', kind: 'money', align: 'right' }], rows, (r) => `/customers/${r.customerId}`)
    }
    case 'products': {
      const pid = key ? validId(Number(key), { label: 'Product' }) : null
      if (!pid) throw validationError('Choose a product.')
      const prod = db.prepare('SELECT id, name, unit, tracking_type FROM products WHERE id = ?').get(pid)
      if (!prod) throw notFound('Product not found.')
      const LABEL = { purchase: 'Received', adjustment: 'Adjustment', sale: 'Sold', sale_reversal: 'Sale cancelled', service_usage: 'Used in salon', open: 'Moved to In Use', empty: 'Marked empty' }
      const rows = db
        .prepare(
          `SELECT m.id, m.created_at AS at, m.movement_type AS type, m.qty_change_milli AS qtyMilli, m.reason, u.display_name AS by
             FROM stock_movements m LEFT JOIN users u ON u.id = m.performed_by
            WHERE m.product_id = ? AND m.created_at >= ? AND m.created_at < ? ORDER BY m.created_at DESC, m.id DESC LIMIT ${limit}`
        )
        .all(pid, b.startIso, b.endIso)
        .map((r) => ({ ...r, typeLabel: LABEL[r.type] ?? r.type, unit: prod.unit }))
      return result(prod.name, period, [COLUMNS.date, { key: 'typeLabel', label: 'What happened' }, { key: 'qtyMilli', label: 'Change', kind: 'qty', align: 'right' }, { key: 'reason', label: 'Reason' }, { key: 'by', label: 'By' }], rows, () => `/inventory/${pid}`)
    }
    case 'customer': {
      const cid = key ? validId(Number(key), { label: 'Customer' }) : null
      if (!cid) throw validationError('Choose a customer.')
      const c = db.prepare('SELECT id, full_name FROM customers WHERE id = ?').get(cid)
      if (!c) throw notFound('Customer not found.')
      const vmc = hasLineFilter(f) ? visitMatchSql(f) : { sql: '', args: [] }
      const rows = db
        .prepare(
          `SELECT v.id, v.visit_at AS at, (SELECT GROUP_CONCAT(vs.service_name, ', ') FROM visit_services vs WHERE vs.visit_id = v.id) AS services,
                  COALESCE((SELECT SUM(b.subtotal_minor - b.discount_minor) FROM bills b WHERE b.is_void = 0 AND (b.visit_id = v.id OR b.linked_visit_id = v.id)), 0) AS amountMinor
             FROM visits v WHERE v.customer_id = ? AND v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?${vmc.sql} ORDER BY v.visit_at DESC LIMIT ${limit}`
        )
        .all(cid, b.startIso, b.endIso, ...vmc.args)
      return result(c.full_name, period, [COLUMNS.date, { key: 'services', label: 'Services' }, { key: 'amountMinor', label: 'Billed', kind: 'money', align: 'right' }], rows, () => `/customers/${cid}`)
    }
    case 'visits':
    case 'weekday': {
      const vm = hasLineFilter(f) ? visitMatchSql(f) : { sql: '', args: [] }
      let rows = db
        .prepare(
          `SELECT v.id, v.visit_at AS at, c.full_name AS customer, c.id AS customerId,
                  (SELECT GROUP_CONCAT(vs.service_name, ', ') FROM visit_services vs WHERE vs.visit_id = v.id) AS services,
                  (SELECT MIN(v2.visit_at) FROM visits v2 WHERE v2.customer_id = v.customer_id AND v2.status = 'completed') AS firstAt
             FROM visits v JOIN customers c ON c.id = v.customer_id
            WHERE v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?${f.customerId ? ' AND v.customer_id = ?' : ''}${vm.sql}
            ORDER BY v.visit_at DESC LIMIT 2000`
        )
        .all(b.startIso, b.endIso, ...custArgs, ...vm.args)
      // Same rule as the chart: a new customer's first visit among the visits listed.
      const firstListed = new Map()
      for (const r of [...rows].reverse()) if (!firstListed.has(r.customerId)) firstListed.set(r.customerId, r.id)
      rows = rows.map((r) => ({ ...r, kind: r.firstAt >= b.startIso && firstListed.get(r.customerId) === r.id ? 'New customer' : 'Returning' }))
      if (kind === 'weekday' && key !== null) rows = rows.filter((r) => (new Date(`${localDate(r.at)}T00:00:00Z`).getUTCDay() + 6) % 7 === Number(key))
      if (kind === 'visits' && (key === 'new' || key === 'returning')) rows = rows.filter((r) => (key === 'new') === (r.kind === 'New customer'))
      const title = kind === 'weekday' && key !== null ? `Visits on ${['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][Number(key)]}` : key === 'new' ? 'Visits by new customers' : key === 'returning' ? 'Visits by returning customers' : 'Customer visits'
      return result(title, period, [COLUMNS.date, COLUMNS.customer, { key: 'kind', label: 'Customer type' }, { key: 'services', label: 'Services' }], rows.slice(0, limit), (r) => `/customers/${r.customerId}`)
    }
    case 'attendance': {
      const sid = key ? validId(Number(key), { label: 'Employee' }) : null
      if (!sid) throw validationError('Choose an employee.')
      const s = db.prepare('SELECT id, full_name FROM staff WHERE id = ?').get(sid)
      if (!s) throw notFound('Employee not found.')
      const today = currentWorkDate(db)
      const rows = []
      for (let d = b.to < today ? b.to : today; d >= b.from && rows.length < limit; d = addDays(d, -1)) {
        const x = daySummary(db, sid, d, { today })
        if (!x.checkIn && !x.scheduledStart) continue
        rows.push({ at: d, checkIn: x.checkInTime ?? '—', checkOut: x.checkOutTime ? `${x.checkOutTime}${x.checkOutNextDay ? ' (next day)' : ''}` : '—', status: !x.checkIn ? (d < today ? 'Absent' : '—') : x.late ? `Late (${x.lateMinutes} min)` : 'On time', overtimeMinutes: x.overtimeMinutes, corrected: x.corrected ? 'Corrected' : '' })
      }
      return result(`Attendance — ${s.full_name}`, period, [{ key: 'at', label: 'Day', kind: 'date' }, { key: 'checkIn', label: 'Check-in' }, { key: 'checkOut', label: 'Check-out' }, { key: 'status', label: 'Arrival' }, { key: 'overtimeMinutes', label: 'Overtime', kind: 'minutes', align: 'right' }, { key: 'corrected', label: '' }], rows, () => '/attendance')
    }
    case 'purchases': {
      const rows = db
        .prepare(
          `SELECT sp.id, sp.purchased_at AS at, sp.supplier_name AS supplier, sp.invoice_ref AS invoice, COUNT(i.id) AS lines,
                  SUM(i.line_cost_minor) AS amountMinor, SUM(CASE WHEN i.line_cost_minor IS NULL THEN 1 ELSE 0 END) AS uncosted, u.display_name AS by
             FROM stock_purchases sp JOIN stock_purchase_items i ON i.purchase_id = sp.id LEFT JOIN users u ON u.id = sp.created_by
            WHERE sp.purchased_at >= ? AND sp.purchased_at < ? GROUP BY sp.id ORDER BY sp.purchased_at DESC LIMIT ${limit}`
        )
        .all(b.startIso, b.endIso)
        .map((r) => ({ ...r, supplier: r.supplier ?? '—', costNote: r.uncosted ? `${r.uncosted} line(s) without cost` : '' }))
      return result('Stock received', period, [COLUMNS.date, { key: 'supplier', label: 'Supplier' }, { key: 'invoice', label: 'Invoice' }, { key: 'lines', label: 'Lines', align: 'right' }, { key: 'by', label: 'Received by' }, { key: 'costNote', label: '' }, { key: 'amountMinor', label: 'Cost', kind: 'money', align: 'right' }], rows, () => '/inventory/receipts')
    }
    case 'alerts': {
      const rows = db
        .prepare(
          `SELECT p.id, p.name, c.name AS category, p.unit, p.stock_qty_milli AS stockMilli, p.min_stock_milli AS minMilli
             FROM products p JOIN product_categories c ON c.id = p.category_id
            WHERE p.deleted_at IS NULL AND p.is_active = 1 AND c.is_active = 1
              AND (p.stock_qty_milli = 0 OR (p.min_stock_milli > 0 AND p.stock_qty_milli <= p.min_stock_milli))
            ORDER BY p.stock_qty_milli = 0 DESC, p.name COLLATE NOCASE`
        )
        .all()
        .map((r) => ({ ...r, status: r.stockMilli === 0 ? 'Out of stock' : 'Low stock' }))
      return result('Products to reorder', period, [{ key: 'name', label: 'Product' }, { key: 'category', label: 'Category' }, { key: 'status', label: 'Status' }, { key: 'stockMilli', label: 'In stock', kind: 'qty', align: 'right' }, { key: 'minMilli', label: 'Reorder at', kind: 'qty', align: 'right' }], rows, (r) => `/inventory/${r.id}`)
    }
    default:
      throw validationError('Unknown record type.')
  }
}

function result(title, period, columns, rows, linkOf) {
  return { title, period, columns, rows: rows.map((r) => ({ ...r, link: linkOf(r) })), truncated: rows.length >= 400 }
}
