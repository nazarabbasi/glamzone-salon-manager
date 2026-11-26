/**
 * Bill arithmetic shared by visit creation and visit correction, so both always
 * compute totals the same way.
 *
 *   tax   = round_half_up((subtotal - discount) * rate)
 *   total = subtotal - discount + tax          (enforced by a CHECK on the bills table)
 */
import { taxFor } from '../lib/decimal.js'
import { getSetting } from './settings.js'

/** Next gap-free bill number (shared by visits and retail sales). Call inside a transaction. */
export function nextBillNo(db) {
  const { n } = db
    .prepare("UPDATE sequences SET next_value = next_value + 1 WHERE name = 'bill_no' RETURNING next_value - 1 AS n")
    .get()
  return `${getSetting(db, 'bill_prefix', 'GZ')}-${String(n).padStart(6, '0')}`
}

export function computeBillTotals({ subtotalMinor, discountMinor = 0, taxRateBp = 0 }) {
  const taxable = Math.max(subtotalMinor - discountMinor, 0)
  const taxMinor = taxFor(taxable, taxRateBp)
  return { subtotalMinor, discountMinor, taxRateBp, taxMinor, totalMinor: subtotalMinor - discountMinor + taxMinor }
}

/** round_half_up(amount x basisPoints / 10000) — a percentage of an amount, to the paisa. */
export function percentOf(amountMinor, bp) {
  return Number((BigInt(amountMinor) * BigInt(bp) * 2n + 10000n) / 20000n)
}

/** Sum of non-void payments on a bill. */
export function paidAmount(db, billId) {
  return db.prepare('SELECT COALESCE(SUM(amount_minor), 0) AS p FROM payments WHERE bill_id = ? AND is_void = 0').get(billId).p
}

/** Derived payment status from amounts (used when a correction changes the total of a bill with payments). */
export function derivePaymentStatus(paidMinor, totalMinor) {
  if (paidMinor <= 0) return 'unpaid'
  return paidMinor >= totalMinor ? 'paid' : 'partial'
}

/** Snapshot of a bill for correction history (financial — Super Admin only). */
export function billSnapshot(db, billId) {
  const b = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId)
  if (!b) return null
  const lines = db
    .prepare(
      `SELECT bl.description, bl.line_type, bl.quantity_milli, bl.unit_price_minor, bl.line_total_minor, s.full_name AS staff
         FROM bill_lines bl LEFT JOIN staff s ON s.id = bl.staff_id
        WHERE bl.bill_id = ? ORDER BY bl.id`
    )
    .all(billId)
  return {
    billNo: b.bill_no,
    subtotalMinor: b.subtotal_minor,
    discountMinor: b.discount_minor,
    taxMinor: b.tax_minor,
    totalMinor: b.total_minor,
    paymentStatus: b.payment_status,
    lines: lines.map((l) => ({
      description: l.description,
      type: l.line_type,
      staff: l.staff,
      quantityMilli: l.quantity_milli,
      unitPriceMinor: l.unit_price_minor,
      lineTotalMinor: l.line_total_minor
    }))
  }
}
