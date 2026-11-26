/**
 * Bill discounts.
 *
 * Super Admin: fixed amount or percentage on any non-void bill; may change or remove — including
 *              discounts above the employee maximum (owner authorisation).
 * Admin:       percentage only, up to the EMPLOYEE DISCOUNT LIMIT the Super Admin sets in Settings
 *              (settings.employee_discount_max_bp, default 15%; 0% = employees give no discounts) —
 *              or a lower limit the Super Admin set on that Admin's own account
 *              (users.discount_limit_bp) — only on open bills, and never over a fixed discount set by
 *              the owner. Enforced here on every request, whatever the screen (checkout, retail sale
 *              or visit bill).
 *
 * A reason is always required. Every change is written to the permanent bill_discounts
 * history and the audit log. A discount can never reduce a bill below what has been paid.
 * Admin responses never contain amounts; the checkout screen re-quotes the amount due.
 */
import { conflict, forbidden, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, oneOf } from '../lib/validate.js'
import { parseDecimal, parseMoney } from '../lib/decimal.js'
import { hasPermission, P, ROLES } from '../security/permissions.js'
import { audit } from './audit.js'
import { computeBillTotals, paidAmount, percentOf } from './billing.js'
import { refreshPaymentStatus } from './payments.js'
import { getSetting, DEFAULT_EMPLOYEE_MAX_DISCOUNT_BP } from './settings.js'

const nowIso = () => new Date().toISOString()
const pct = (bp) => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`

export { DEFAULT_EMPLOYEE_MAX_DISCOUNT_BP }
export const EMPLOYEE_DISCOUNT_SETTING = 'employee_discount_max_bp'

/** The employee discount limit the Super Admin configured (0–10000 bp); the default if unset or invalid. */
export function employeeMaxDiscountBp(db) {
  const v = getSetting(db, EMPLOYEE_DISCOUNT_SETTING, DEFAULT_EMPLOYEE_MAX_DISCOUNT_BP)
  return Number.isInteger(v) && v >= 0 && v <= 10000 ? v : DEFAULT_EMPLOYEE_MAX_DISCOUNT_BP
}

/**
 * An Admin's effective discount limit in basis points: the configured employee limit, or the lower
 * limit the owner set on that account (an account limit never lifts anyone above the employee limit).
 * 0 = no discounts.
 */
export function employeeDiscountLimitBp(limitBp, maxBp) {
  return limitBp ? Math.min(limitBp, maxBp) : maxBp
}

/** The current user's own discount allowance (no amounts involved). */
export function discountAllowance(db, user) {
  const maxBp = employeeMaxDiscountBp(db)
  const employeeMaxPercent = maxBp / 100
  if (hasPermission(user.role, P.FINANCE_EDIT)) return { maxPercent: 100, fixedAllowed: true, employeeMaxPercent }
  const row = db.prepare('SELECT discount_limit_bp, discounts_disabled FROM users WHERE id = ?').get(user.id)
  if (row?.discounts_disabled === 1) return { maxPercent: null, fixedAllowed: false, employeeMaxPercent, disabled: true }
  const limit = employeeDiscountLimitBp(row?.discount_limit_bp, maxBp)
  if (limit === 0) return { maxPercent: null, fixedAllowed: false, employeeMaxPercent, disabled: true }
  return { maxPercent: limit / 100, fixedAllowed: false, employeeMaxPercent }
}

function parsePercentBp(v) {
  const bp = parseDecimal(v, 2, { label: 'Discount percentage' })
  if (bp <= 0 || bp > 10000) throw validationError('Discount percentage must be more than 0 and at most 100.')
  return bp
}

/**
 * @param {{ billId, type: 'percent'|'fixed'|'none', value?, reason }} payload
 * @returns {{ isOwner: boolean, billId: number }}
 */
export function applyDiscount(db, actor, payload) {
  const p = fields(payload, ['billId', 'type', 'value', 'reason'])
  const billId = validId(p.billId, { label: 'Bill' })
  const type = oneOf(p.type, ['percent', 'fixed', 'none'], { label: 'Discount type' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  const isOwner = hasPermission(actor.role, P.FINANCE_EDIT)

  let value = 0
  if (type === 'percent') value = parsePercentBp(p.value)
  else if (type === 'fixed') {
    value = parseMoney(p.value, { label: 'Discount amount' })
    if (value <= 0) throw validationError('Discount amount must be more than zero.')
  } else if (p.value !== undefined && p.value !== null && p.value !== '') {
    throw validationError('Removing a discount takes no value.')
  }

  if (!isOwner) {
    // Admin rules — checked before anything about the bill is revealed. Refusals are audited.
    const refuse = (message) => {
      audit(db, actor, 'bill.discount_refused', { entityType: 'bill', entityId: billId, details: { type, value, message } })
      return forbidden(message)
    }
    if (actor.role !== ROLES.ADMIN) throw refuse('You do not have permission to perform this action.')
    if (type !== 'percent') throw refuse('Only the owner can give fixed-amount discounts or remove discounts.')
    const perm = db.prepare('SELECT discount_limit_bp, discounts_disabled FROM users WHERE id = ?').get(actor.id)
    if (perm?.discounts_disabled === 1) throw refuse('Discounts are switched off for your account. Please ask the owner.')
    const maxBp = employeeMaxDiscountBp(db)
    if (maxBp === 0) throw refuse('Employees cannot give discounts at the moment — the owner has set the employee discount limit to 0%.')
    const limit = employeeDiscountLimitBp(perm?.discount_limit_bp, maxBp)
    if (value > limit) {
      throw refuse(
        limit === maxBp
          ? `This discount is more than allowed. Employees can give at most ${pct(maxBp)} — a bigger discount must be given by the owner.`
          : `This discount is more than allowed. Your discount limit is ${pct(limit)} — please ask the owner for a bigger discount.`
      )
    }
  }

  db.transaction(() => {
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId)
    if (!bill) throw notFound('Bill not found.')
    if (bill.is_void) throw conflict(`${bill.bill_no} has been cancelled.`)
    const paid = paidAmount(db, bill.id)
    if (!isOwner) {
      if (bill.payment_status === 'paid') throw conflict(`${bill.bill_no} is already fully paid.`)
      if (bill.discount_type === 'fixed') throw forbidden('This bill already has a discount set by the owner. Please ask the owner to change it.')
    }

    const discountMinor = type === 'percent' ? percentOf(bill.subtotal_minor, value) : value
    if (type === 'fixed' && discountMinor > bill.subtotal_minor) throw validationError('The discount is more than the bill amount.')
    if (bill.discount_type === type && bill.discount_value === value) throw validationError('This discount is already applied.')

    if (discountMinor < 0 || discountMinor > bill.subtotal_minor) throw validationError('The discount is more than the bill amount.')
    const t = computeBillTotals({ subtotalMinor: bill.subtotal_minor, discountMinor, taxRateBp: bill.tax_rate_bp })
    if (t.totalMinor < 0) throw validationError('A discount can never make a bill negative.')
    if (t.totalMinor < paid) {
      throw conflict(
        isOwner
          ? 'This discount would make the bill less than what has already been paid. Void or correct the payment first.'
          : 'This discount cannot be applied because part of the bill has already been paid. Please ask the owner.'
      )
    }
    const now = nowIso()
    db.prepare(
      `UPDATE bills SET discount_type = ?, discount_value = ?, discount_minor = ?, discount_reason = ?,
                        tax_minor = ?, total_minor = ?, updated_at = ? WHERE id = ?`
    ).run(type, value, discountMinor, type === 'none' ? null : reason, t.taxMinor, t.totalMinor, now, bill.id)
    refreshPaymentStatus(db, bill.id)
    db.prepare(
      `INSERT INTO bill_discounts (bill_id, before_type, before_value, before_minor, after_type, after_value, after_minor, reason, changed_by, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(bill.id, bill.discount_type, bill.discount_value, bill.discount_minor, type, value, discountMinor, reason, actor.id, now)
    audit(db, actor, type === 'none' ? 'bill.discount_remove' : 'bill.discount', {
      entityType: 'bill',
      entityId: bill.id,
      details: {
        billNo: bill.bill_no,
        before: { type: bill.discount_type, value: bill.discount_value, amountMinor: bill.discount_minor, totalMinor: bill.total_minor },
        after: { type, value, amountMinor: discountMinor, totalMinor: t.totalMinor },
        // Effective percentage of the bill in basis points (fixed amounts included), and who gave it.
        effectivePercentBp: bill.subtotal_minor > 0 ? Math.round((discountMinor * 10000) / bill.subtotal_minor) : 0,
        givenBy: actor.display_name ?? actor.username,
        aboveEmployeeLimit:
          isOwner && type !== 'none' && discountMinor * 10000 > employeeMaxDiscountBp(db) * bill.subtotal_minor ? true : undefined,
        reason
      }
    })
  })()
  return { isOwner, billId }
}
