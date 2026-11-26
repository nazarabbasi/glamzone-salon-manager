/**
 * Financial reports (Super Admin only — enforced by the router).
 *
 * Bases (approved Phase 6 decisions):
 *   Revenue / profit  by BILL date: non-void bills, after discounts, excluding tax
 *                     (tax collected is owed to the government, shown separately).
 *   Money received    by PAYMENT date: valid (non-void) payments, by method.
 *   Expenses          by expense date, deleted expenses excluded.
 *   Inventory costs   weighted average cost replayed from the stock ledger (costing.js):
 *                     COGS for retail sales, cost of service supplies for salon use (both in
 *                     gross profit), inventory losses below gross profit. Purchases are not
 *                     a profit item (cash becomes stock) and are shown only as spending.
 *
 *   Gross profit = revenue − COGS − service supplies
 *   Net profit   = gross profit − operating expenses − inventory losses
 *
 * All periods are Pakistan local dates, weeks Monday–Sunday.
 */
import { validationError } from '../lib/errors.js'
import { fields, oneOf } from '../lib/validate.js'
import { periodBounds, localDate, bucketOf, bucketsBetween, monthStart } from '../lib/localTime.js'
import { replayLedger, periodCosts, stockValuation, uncostedReceiptLines } from './costing.js'
import { REASON_CODES } from './stock.js'

/** Split `total` across `weights` proportionally; rounding remainder goes to the largest weight. */
function allocate(total, weights) {
  const sum = weights.reduce((s, w) => s + w, 0)
  if (sum === 0) return weights.map(() => 0)
  const out = weights.map((w) => Math.floor((total * w) / sum))
  let rest = total - out.reduce((s, v) => s + v, 0)
  const order = weights.map((w, i) => i).sort((a, b) => weights[b] - weights[a])
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) out[order[k]]++
  return out
}

function defaultGrain(from, to) {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 + 1
  return days <= 31 ? 'day' : days <= 120 ? 'week' : 'month'
}

/**
 * @param {{ from: string, to: string, grain?: 'day'|'week'|'month' }} payload  local dates, inclusive
 */
export function financialReport(db, payload) {
  const p = fields(payload, ['from', 'to', 'grain'])
  const b = periodBounds(p.from, p.to)
  const grain = p.grain ? oneOf(p.grain, ['day', 'week', 'month'], { label: 'Grouping' }) : defaultGrain(b.from, b.to)
  const keys = bucketsBetween(b.from, b.to, grain)
  if (keys.length > 400) throw validationError('Too many periods; choose weekly or monthly grouping.')
  const series = new Map(keys.map((k) => [k, { key: k, revenueMinor: 0, collectedMinor: 0, expensesMinor: 0, costsMinor: 0, netProfitMinor: 0 }]))
  const bucket = (iso) => series.get(bucketOf(localDate(iso), grain))

  // ------------------------------------------------------------------ revenue (bill date)
  const bills = db
    .prepare('SELECT * FROM bills WHERE is_void = 0 AND bill_at >= ? AND bill_at < ? ORDER BY bill_at, id')
    .all(b.startIso, b.endIso)
  const lineStmt = db.prepare(
    `SELECT bl.*, st.full_name AS staff_name, vs.service_id, sc.name AS category_name, pr.unit
       FROM bill_lines bl
       LEFT JOIN staff st ON st.id = bl.staff_id
       LEFT JOIN visit_services vs ON vs.id = bl.visit_service_id
       LEFT JOIN services sv ON sv.id = vs.service_id
       LEFT JOIN service_categories sc ON sc.id = sv.category_id
       LEFT JOIN products pr ON pr.id = bl.product_id
      WHERE bl.bill_id = ? ORDER BY bl.id`
  )
  const replay = replayLedger(db)
  const cogsByLine = new Map()
  for (const m of replay.movements) if (m.category === 'cogs') cogsByLine.set(m.billLineId, -m.valueChange)

  const s = {
    grossSalesMinor: 0,
    discountsMinor: 0,
    serviceRevenueMinor: 0,
    retailRevenueMinor: 0,
    taxMinor: 0,
    billCount: bills.length,
    visitBillCount: 0,
    retailBillCount: 0
  }
  const services = new Map()
  const staff = new Map()
  const retail = new Map()
  let retailCogs = 0
  for (const bill of bills) {
    const net = bill.subtotal_minor - bill.discount_minor
    s.grossSalesMinor += bill.subtotal_minor
    s.discountsMinor += bill.discount_minor
    s.taxMinor += bill.tax_minor
    if (bill.visit_id) (s.serviceRevenueMinor += net), s.visitBillCount++
    else (s.retailRevenueMinor += net), s.retailBillCount++
    const bk = bucket(bill.bill_at)
    if (bk) bk.revenueMinor += net

    const lines = lineStmt.all(bill.id)
    const nets = allocate(net, lines.map((l) => l.line_total_minor))
    lines.forEach((l, i) => {
      if (l.line_type === 'service') {
        const key = l.service_id ?? l.description
        const sv = services.get(key) ?? { serviceName: l.description, categoryName: l.category_name ?? '—', count: 0, revenueMinor: 0 }
        sv.count++
        sv.revenueMinor += nets[i]
        services.set(key, sv)
        const sk = l.staff_id ?? 0
        const st = staff.get(sk) ?? { staffId: l.staff_id, staffName: l.staff_name ?? 'Unassigned', services: 0, revenueMinor: 0, customers: new Set() }
        st.services++
        st.revenueMinor += nets[i]
        if (bill.customer_id) st.customers.add(bill.customer_id)
        staff.set(sk, st)
      } else {
        const r = retail.get(l.product_id) ?? { productId: l.product_id, productName: l.description, unit: l.unit, quantityMilli: 0, revenueMinor: 0, cogsMinor: 0 }
        r.quantityMilli += l.quantity_milli
        r.revenueMinor += nets[i]
        const c = cogsByLine.get(l.id) ?? 0
        r.cogsMinor += c
        retailCogs += c
        retail.set(l.product_id, r)
      }
    })
  }
  const revenueMinor = s.serviceRevenueMinor + s.retailRevenueMinor

  // ------------------------------------------------------------------ inventory costs
  const costs = periodCosts(db, b, replay)
  for (const m of replay.movements) {
    if (m.at < b.startIso || m.at >= b.endIso) continue
    if (m.category === 'cogs' || m.category === 'supplies' || m.category === 'loss') {
      const bk = bucket(m.at)
      if (bk) bk.costsMinor += -m.valueChange
    }
  }
  const purchases = db
    .prepare(
      `SELECT COALESCE(SUM(i.line_cost_minor), 0) AS cost, COUNT(*) AS lines,
              SUM(CASE WHEN i.line_cost_minor IS NULL THEN 1 ELSE 0 END) AS uncosted
         FROM stock_purchase_items i JOIN stock_purchases sp ON sp.id = i.purchase_id
        WHERE sp.purchased_at >= ? AND sp.purchased_at < ?`
    )
    .get(b.startIso, b.endIso)
  const productNames = new Map(db.prepare('SELECT id, name, unit FROM products').all().map((r) => [r.id, r]))
  const byProduct = (map) =>
    [...map.entries()]
      .map(([id, v]) => ({ productId: id, productName: productNames.get(id)?.name ?? '—', amountMinor: v }))
      .filter((x) => x.amountMinor !== 0)
      .sort((a, z) => z.amountMinor - a.amountMinor)
  const valuation = stockValuation(db, replay)

  // ------------------------------------------------------------------ expenses (expense date)
  const expenseRows = db
    .prepare(
      `SELECT e.expense_date, e.amount_minor, c.name FROM expenses e JOIN expense_categories c ON c.id = e.category_id
        WHERE e.deleted_at IS NULL AND e.expense_date >= ? AND e.expense_date <= ?`
    )
    .all(b.from, b.to)
  const byCategory = new Map()
  let expensesMinor = 0
  for (const e of expenseRows) {
    expensesMinor += e.amount_minor
    byCategory.set(e.name, (byCategory.get(e.name) ?? 0) + e.amount_minor)
    const bk = series.get(bucketOf(e.expense_date, grain))
    if (bk) bk.expensesMinor += e.amount_minor
  }

  // ------------------------------------------------------------------ money received (payment date)
  const pays = db
    .prepare('SELECT method, amount_minor, received_at FROM payments WHERE is_void = 0 AND received_at >= ? AND received_at < ?')
    .all(b.startIso, b.endIso)
  const byMethod = { cash: 0, card: 0, online: 0 }
  const collectedSeries = new Map(keys.map((k) => [k, { key: k, cash: 0, card: 0, online: 0, totalMinor: 0 }]))
  for (const x of pays) {
    byMethod[x.method] += x.amount_minor
    const k = bucketOf(localDate(x.received_at), grain)
    const bk = series.get(k)
    if (bk) bk.collectedMinor += x.amount_minor
    const cs = collectedSeries.get(k)
    if (cs) (cs[x.method] += x.amount_minor), (cs.totalMinor += x.amount_minor)
  }
  const receiptCounts = db
    .prepare(
      `SELECT SUM(CASE WHEN is_void = 0 THEN 1 ELSE 0 END) AS valid, SUM(CASE WHEN is_void = 1 THEN 1 ELSE 0 END) AS voided,
              COALESCE(SUM(CASE WHEN is_void = 0 THEN change_minor END), 0) AS change
         FROM payment_receipts WHERE received_at >= ? AND received_at < ?`
    )
    .get(b.startIso, b.endIso)

  // ------------------------------------------------------------------ totals
  const grossProfitMinor = revenueMinor - costs.cogsMinor - costs.suppliesMinor
  const netProfitMinor = grossProfitMinor - expensesMinor - costs.lossesMinor
  for (const bk of series.values()) bk.netProfitMinor = bk.revenueMinor - bk.costsMinor - bk.expensesMinor
  const uncosted = uncostedReceiptLines(db, b.endIso)

  return {
    period: { from: b.from, to: b.to, grain },
    provisional: costs.provisional || purchases.uncosted > 0,
    uncostedReceiptLines: uncosted,
    summary: {
      grossSalesMinor: s.grossSalesMinor,
      discountsMinor: s.discountsMinor,
      serviceRevenueMinor: s.serviceRevenueMinor,
      retailRevenueMinor: s.retailRevenueMinor,
      revenueMinor,
      taxMinor: s.taxMinor,
      cogsMinor: costs.cogsMinor,
      suppliesMinor: costs.suppliesMinor,
      grossProfitMinor,
      expensesMinor,
      lossesMinor: costs.lossesMinor,
      netProfitMinor,
      billCount: s.billCount,
      visitBillCount: s.visitBillCount,
      retailBillCount: s.retailBillCount,
      collectedMinor: byMethod.cash + byMethod.card + byMethod.online
    },
    series: [...series.values()],
    collections: {
      byMethod,
      totalMinor: byMethod.cash + byMethod.card + byMethod.online,
      series: [...collectedSeries.values()],
      receiptCount: receiptCounts.valid ?? 0,
      voidedCount: receiptCounts.voided ?? 0,
      changeGivenMinor: receiptCounts.change
    },
    expenses: {
      totalMinor: expensesMinor,
      byCategory: [...byCategory.entries()].map(([name, amountMinor]) => ({ name, amountMinor })).sort((a, z) => z.amountMinor - a.amountMinor)
    },
    services: [...services.values()].sort((a, z) => z.revenueMinor - a.revenueMinor),
    staff: [...staff.values()]
      .map(({ customers, ...st }) => ({ ...st, customers: customers.size }))
      .sort((a, z) => z.revenueMinor - a.revenueMinor),
    retail: [...retail.values()]
      .map((r) => ({ ...r, marginMinor: r.revenueMinor - r.cogsMinor }))
      .sort((a, z) => z.revenueMinor - a.revenueMinor),
    inventory: {
      purchasesMinor: purchases.cost,
      purchaseLines: purchases.lines,
      purchasesUncostedLines: purchases.uncosted ?? 0,
      retailCogsMinor: retailCogs,
      suppliesMinor: costs.suppliesMinor,
      suppliesByProduct: byProduct(costs.suppliesByProduct),
      lossesMinor: costs.lossesMinor,
      lossesByReason: Object.entries(costs.lossesByReason).map(([code, amountMinor]) => ({ code, label: REASON_CODES[code] ?? code, amountMinor })),
      lossesByProduct: byProduct(costs.lossesByProduct),
      supplierReturnsMinor: costs.supplierReturnsMinor,
      stockValueMinor: valuation.totalMinor,
      stockValueProvisional: valuation.provisional
    }
  }
}

/** Owner dashboard: today and month-to-date (Pakistan dates). */
export function financeDashboard(db) {
  const today = localDate()
  const day = financialReport(db, { from: today, to: today, grain: 'day' })
  const month = financialReport(db, { from: monthStart(today), to: today, grain: 'day' })
  return {
    today: { date: today, revenueMinor: day.summary.revenueMinor, collectedMinor: day.summary.collectedMinor, billCount: day.summary.billCount },
    month: {
      from: monthStart(today),
      revenueMinor: month.summary.revenueMinor,
      collectedMinor: month.summary.collectedMinor,
      expensesMinor: month.summary.expensesMinor,
      grossProfitMinor: month.summary.grossProfitMinor,
      netProfitMinor: month.summary.netProfitMinor,
      provisional: month.provisional
    }
  }
}

// ------------------------------------------------------------------ CSV export

const csvCell = (v) => {
  if (v === null || v === undefined) return ''
  const s = String(v)
  // Neutralise spreadsheet formulas and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const rupees = (minor) => (minor / 100).toFixed(2)
const qty = (milli) => String(milli / 1000)

export const CSV_SECTIONS = ['summary', 'series', 'collections', 'expenses', 'services', 'staff', 'retail', 'inventory']

/** Build a CSV for one report section. Amounts in rupees with 2 decimals. */
export function reportCsv(report, section) {
  oneOf(section, CSV_SECTIONS, { label: 'Section' })
  const s = report.summary
  let rows
  switch (section) {
    case 'summary':
      rows = [
        ['Item', 'Amount (Rs)'],
        ['Gross sales', rupees(s.grossSalesMinor)],
        ['Discounts', rupees(s.discountsMinor)],
        ['Service revenue', rupees(s.serviceRevenueMinor)],
        ['Retail revenue', rupees(s.retailRevenueMinor)],
        ['Revenue (after discounts, excl. tax)', rupees(s.revenueMinor)],
        ['Cost of goods sold (retail)', rupees(s.cogsMinor)],
        ['Cost of service supplies', rupees(s.suppliesMinor)],
        ['Gross profit', rupees(s.grossProfitMinor)],
        ['Operating expenses', rupees(s.expensesMinor)],
        ['Inventory losses', rupees(s.lossesMinor)],
        ['Net profit', rupees(s.netProfitMinor)],
        ['Tax collected (not revenue)', rupees(s.taxMinor)],
        ['Money received', rupees(s.collectedMinor)],
        ['Provisional (missing purchase costs)', report.provisional ? 'Yes' : 'No']
      ]
      break
    case 'series':
      rows = [['Period starting', 'Revenue (Rs)', 'Money received (Rs)', 'Expenses (Rs)', 'Inventory costs (Rs)', 'Net profit (Rs)'],
        ...report.series.map((x) => [x.key, rupees(x.revenueMinor), rupees(x.collectedMinor), rupees(x.expensesMinor), rupees(x.costsMinor), rupees(x.netProfitMinor)])]
      break
    case 'collections':
      rows = [['Period starting', 'Cash (Rs)', 'Card (Rs)', 'Online (Rs)', 'Total (Rs)'],
        ...report.collections.series.map((x) => [x.key, rupees(x.cash), rupees(x.card), rupees(x.online), rupees(x.totalMinor)])]
      break
    case 'expenses':
      rows = [['Category', 'Amount (Rs)'], ...report.expenses.byCategory.map((x) => [x.name, rupees(x.amountMinor)])]
      break
    case 'services':
      rows = [['Service', 'Category', 'Count', 'Revenue (Rs)'], ...report.services.map((x) => [x.serviceName, x.categoryName, x.count, rupees(x.revenueMinor)])]
      break
    case 'staff':
      rows = [['Staff member', 'Services', 'Customers', 'Service revenue (Rs)'], ...report.staff.map((x) => [x.staffName, x.services, x.customers, rupees(x.revenueMinor)])]
      break
    case 'retail':
      rows = [['Product', 'Quantity', 'Revenue (Rs)', 'Cost of goods sold (Rs)', 'Margin (Rs)'],
        ...report.retail.map((x) => [x.productName, qty(x.quantityMilli), rupees(x.revenueMinor), rupees(x.cogsMinor), rupees(x.marginMinor)])]
      break
    case 'inventory': {
      const i = report.inventory
      rows = [
        ['Item', 'Amount (Rs)'],
        ['Stock purchased (spending, not profit)', rupees(i.purchasesMinor)],
        ['Receipt lines without cost', i.purchasesUncostedLines],
        ['Cost of goods sold (retail)', rupees(i.retailCogsMinor)],
        ['Cost of service supplies', rupees(i.suppliesMinor)],
        ['Inventory losses', rupees(i.lossesMinor)],
        ...i.lossesByReason.map((x) => [`  ${x.label}`, rupees(x.amountMinor)]),
        ['Returned to supplier (at cost)', rupees(i.supplierReturnsMinor)],
        ['Current stock value (weighted average)', rupees(i.stockValueMinor)]
      ]
      break
    }
  }
  const header = [[`Glamzone financial report — ${section}`], [`Period: ${report.period.from} to ${report.period.to} (Pakistan time)`], []]
  return [...header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
