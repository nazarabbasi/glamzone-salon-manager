/**
 * A customer's complete history, newest first — for the customer profile and for reception when a
 * returning customer is chosen on New Visit.
 *
 * One entry per visit (its services bill and, if any, the bill for products bought in that visit), and
 * one entry per retail purchase made outside a visit. Each entry: date/time, status, services with the
 * employee who performed each, products and quantities, notes, who recorded it, and the payment status
 * (`settlement`: paid / partial / unpaid / cancelled). Key names avoid money words so the financial-
 * privacy test can tell real amounts apart.
 *
 * Financial detail — item prices, subtotal, discount (amount and %), total, paid, balance, payment
 * methods and the receipts (collections) — is included ONLY with `withFinancials` (finance.view, the
 * Super Admin). Admin responses carry no amount and no payment history, as everywhere else.
 * Read-only: nothing here changes a record.
 */
import { notFound } from '../lib/errors.js'

const METHOD_LABEL = { cash: 'Cash', card: 'Card', online: 'Online transfer' }

/** Combined payment status of the bills of one entry. */
function statusOf(bills, paidByBill) {
  const live = bills.filter((b) => !b.is_void)
  if (!live.length) return 'cancelled'
  const total = live.reduce((s, b) => s + b.total_minor, 0)
  const paid = live.reduce((s, b) => s + (paidByBill.get(b.id) ?? 0), 0)
  if (paid >= total) return 'paid'
  return paid > 0 ? 'partial' : 'unpaid'
}

export function customerHistory(db, customerId, { withFinancials }) {
  const c = db.prepare('SELECT id, full_name, deleted_at FROM customers WHERE id = ?').get(customerId)
  if (!c || c.deleted_at) throw notFound('Customer not found.')

  const bills = db.prepare('SELECT * FROM bills WHERE customer_id = ? ORDER BY bill_at, id').all(customerId)
  const billIds = bills.map((b) => b.id)
  const lineStmt = db.prepare(
    `SELECT bl.*, st.full_name AS staff_name, p.unit, p.tracking_type
       FROM bill_lines bl LEFT JOIN staff st ON st.id = bl.staff_id LEFT JOIN products p ON p.id = bl.product_id
      WHERE bl.bill_id = ? ORDER BY bl.id`
  )
  const linesByBill = new Map(billIds.map((id) => [id, lineStmt.all(id)]))
  const paidByBill = new Map(
    billIds.map((id) => [id, db.prepare('SELECT COALESCE(SUM(amount_minor), 0) AS s FROM payments WHERE bill_id = ? AND is_void = 0').get(id).s])
  )

  const visits = db
    .prepare(
      `SELECT v.*, u.display_name AS created_by_name FROM visits v LEFT JOIN users u ON u.id = v.created_by
        WHERE v.customer_id = ? ORDER BY v.visit_at DESC, v.id DESC`
    )
    .all(customerId)

  const usedBills = new Set()
  const entry = (kind, at, own, extra) => {
    for (const b of own) usedBills.add(b.id)
    const lines = own.flatMap((b) => linesByBill.get(b.id) ?? [])
    const e = {
      kind,
      at,
      ...extra,
      docNos: own.map((b) => b.bill_no),
      services: lines
        .filter((l) => l.line_type === 'service')
        .map((l) => ({ name: l.description, staff: l.staff_name ?? null, ...(withFinancials ? { priceMinor: l.line_total_minor } : {}) })),
      products: lines
        .filter((l) => l.line_type !== 'service')
        .map((l) => ({
          name: l.description,
          quantityMilli: l.quantity_milli,
          unit: l.unit,
          measured: l.tracking_type === 'measured',
          ...(withFinancials ? { unitPriceMinor: l.unit_price_minor, lineTotalMinor: l.line_total_minor } : {})
        })),
      settlement: statusOf(own, paidByBill) // paid | partial | unpaid | cancelled
    }
    if (withFinancials) {
      const live = own.filter((b) => !b.is_void)
      const sum = (k) => live.reduce((s, b) => s + b[k], 0)
      const paid = live.reduce((s, b) => s + (paidByBill.get(b.id) ?? 0), 0)
      const pct = live.length && live.every((b) => b.discount_type === 'percent' && b.discount_value === live[0].discount_value) ? live[0].discount_value : null
      const ids = own.map((b) => b.id)
      const receipts = ids.length
        ? db
            .prepare(
              `SELECT DISTINCT r.id, r.receipt_no, r.received_at, r.is_void, u.display_name AS received_by
                 FROM payment_receipts r JOIN payments p ON p.receipt_id = r.id LEFT JOIN users u ON u.id = r.received_by
                WHERE p.bill_id IN (${ids.map(() => '?').join(',')}) ORDER BY r.received_at, r.id`
            )
            .all(...ids)
            .map((r) => {
              const parts = db
                .prepare(`SELECT method, SUM(amount_minor) AS a FROM payments WHERE receipt_id = ? AND bill_id IN (${ids.map(() => '?').join(',')}) GROUP BY method`)
                .all(r.id, ...ids)
              return {
                id: r.id,
                receiptNo: r.receipt_no,
                at: r.received_at,
                receivedBy: r.received_by,
                isVoid: r.is_void === 1,
                amountMinor: parts.reduce((s, x) => s + x.a, 0),
                methods: parts.map((x) => ({ method: x.method, label: METHOD_LABEL[x.method] ?? x.method, amountMinor: x.a }))
              }
            })
        : []
      const methods = [...new Set(receipts.filter((r) => !r.isVoid).flatMap((r) => r.methods.map((m) => m.label)))]
      Object.assign(e, {
        subtotalMinor: sum('subtotal_minor'),
        discountMinor: sum('discount_minor'),
        discountPercentBp: sum('discount_minor') > 0 ? pct : null,
        discountReason: live.map((b) => b.discount_reason).filter(Boolean)[0] ?? null,
        taxMinor: sum('tax_minor'),
        totalMinor: sum('total_minor'),
        paidMinor: paid,
        balanceMinor: Math.max(sum('total_minor') - paid, 0),
        paymentMethods: methods,
        receipts
      })
    }
    return e
  }

  const entries = []
  for (const v of visits) {
    const own = bills.filter((b) => b.visit_id === v.id || b.linked_visit_id === v.id)
    entries.push(
      entry('visit', v.visit_at, own, {
        visitId: v.id,
        status: v.status,
        notes: v.notes ?? null,
        recordedBy: v.created_by_name ?? null,
        cancelReason: v.status === 'cancelled' ? v.cancel_reason : null
      })
    )
  }
  // Retail purchases outside any visit.
  for (const b of bills) {
    if (usedBills.has(b.id) || b.visit_id || b.linked_visit_id) continue
    entries.push(entry('sale', b.bill_at, [b], { saleId: b.id, status: b.is_void ? 'cancelled' : 'completed', notes: b.notes ?? null, recordedBy: null }))
  }
  entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))

  const completedVisits = entries.filter((e) => e.kind === 'visit' && e.status === 'completed')
  const last = completedVisits[0] ?? null
  const staffCount = new Map()
  const serviceCount = new Map()
  for (const e of completedVisits) {
    for (const s of e.services) {
      if (s.staff) staffCount.set(s.staff, (staffCount.get(s.staff) ?? 0) + 1)
      serviceCount.set(s.name, (serviceCount.get(s.name) ?? 0) + 1)
    }
  }
  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }))

  const summary = {
    visitCount: completedVisits.length,
    firstVisitAt: completedVisits.at(-1)?.at ?? null,
    lastVisit: last ? { at: last.at, services: last.services.map(({ name, staff }) => ({ name, staff })), products: last.products.map(({ name, quantityMilli, unit, measured }) => ({ name, quantityMilli, unit, measured })), notes: last.notes } : null,
    usualStaff: top(staffCount, 1)[0]?.name ?? null,
    favouriteServices: top(serviceCount, 3),
    openCount: entries.filter((e) => e.settlement === 'unpaid' || e.settlement === 'partial').length
  }
  if (withFinancials) {
    const live = entries.filter((e) => e.settlement !== 'cancelled')
    Object.assign(summary, {
      totalBilledMinor: live.reduce((s, e) => s + e.totalMinor, 0),
      totalPaidMinor: live.reduce((s, e) => s + e.paidMinor, 0),
      outstandingMinor: live.reduce((s, e) => s + e.balanceMinor, 0)
    })
  }
  return { customerId, summary, entries }
}
