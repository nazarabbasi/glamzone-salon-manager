/**
 * Visit corrections.
 *
 * Policy
 *  - Admin: only visits they recorded, only on the same local calendar day, never once a
 *    payment exists, never a cancelled visit.
 *  - Super Admin: any non-cancelled visit.
 *  - A reason is required. Every correction is stored append-only in visit_corrections
 *    (operational + financial before/after) and in the audit log.
 *
 * Bill handling (same transaction)
 *  - A service line whose service is unchanged keeps its ORIGINAL price snapshot; only the
 *    staff member is updated (on both visit_services and bill_lines).
 *  - A line whose service changed is treated as remove + add: the new line gets today's price.
 *  - Removed lines: the bill line is deleted first, then the visit_services row.
 *  - Totals are recomputed with the bill's own stored tax rate. A percentage discount is
 *    recalculated on the new subtotal; a fixed discount keeps its amount.
 *  - If payments exist (Super Admin only), payment status is re-derived; a correction that
 *    would leave the bill overpaid is refused.
 *
 * The caller never sends prices; the Admin never receives them (route filters the response).
 */
import { AppError, conflict, forbidden, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId } from '../lib/validate.js'
import { hasPermission, P } from '../security/permissions.js'
import { audit } from './audit.js'
import { computeBillTotals, paidAmount, derivePaymentStatus, billSnapshot, percentOf } from './billing.js'
import { MAX_SERVICES_PER_VISIT } from './visits.js'
import { canPerform } from './staff.js'

const nowIso = () => new Date().toISOString()

/** Local calendar day key in the computer's time zone (the salon's time zone). */
export function localDayKey(date) {
  const d = new Date(date)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/**
 * Can `user` correct this visit right now? Returns { allowed, reason } where reason is a
 * user-facing explanation when not allowed. Used both for enforcement and for the UI flag.
 */
export function correctionEligibility(db, user, visit) {
  if (!user) return { allowed: false, reason: 'Please sign in.' }
  if (visit.status === 'cancelled') return { allowed: false, reason: 'Cancelled visits cannot be corrected.' }
  if (hasPermission(user.role, P.VISITS_CORRECT_ANY)) return { allowed: true }
  if (!hasPermission(user.role, P.VISITS_CORRECT_OWN)) return { allowed: false, reason: 'You do not have permission to correct visits.' }
  if (visit.created_by !== user.id) return { allowed: false, reason: 'You can only correct visits you recorded. Please ask the owner.' }
  if (localDayKey(visit.visit_at) !== localDayKey(new Date())) {
    return { allowed: false, reason: 'Visits can only be corrected on the day they were recorded. Please ask the owner.' }
  }
  const bill = db.prepare('SELECT id FROM bills WHERE visit_id = ?').get(visit.id)
  if (bill && paidAmount(db, bill.id) > 0) {
    return { allowed: false, reason: 'A payment has already been recorded for this visit. Please ask the owner to correct it.' }
  }
  return { allowed: true }
}

/** Operational snapshot (safe for everyone with visits.view). */
function operationalSnapshot(db, visitId) {
  const v = db
    .prepare('SELECT v.customer_id, v.notes, c.full_name FROM visits v JOIN customers c ON c.id = v.customer_id WHERE v.id = ?')
    .get(visitId)
  const services = db
    .prepare(
      `SELECT vs.id, vs.service_id, vs.service_name, vs.staff_id, s.full_name AS staff_name
         FROM visit_services vs LEFT JOIN staff s ON s.id = vs.staff_id WHERE vs.visit_id = ? ORDER BY vs.id`
    )
    .all(visitId)
  return {
    customer: { id: v.customer_id, name: v.full_name },
    notes: v.notes,
    services: services.map((s) => ({ lineId: s.id, serviceId: s.service_id, service: s.service_name, staffId: s.staff_id, staff: s.staff_name }))
  }
}

/**
 * @param {{ id, reason, customerId, notes?, services: Array<{ lineId?, serviceId, staffId }> }} payload
 *   lineId identifies an existing service line (keeps its price if the service is unchanged).
 */
export function correctVisit(db, actor, payload) {
  const p = fields(payload, ['id', 'reason', 'customerId', 'notes', 'services'])
  const visitId = validId(p.id, { label: 'Visit' })
  const reason = text(p.reason, { label: 'Reason for correction', max: 300 })
  const customerId = validId(p.customerId, { label: 'Customer' })
  const notes = text(p.notes, { label: 'Notes', max: 2000, optional: true })
  if (!Array.isArray(p.services) || p.services.length === 0) throw validationError('A visit needs at least one service.')
  if (p.services.length > MAX_SERVICES_PER_VISIT) throw validationError(`A visit can have at most ${MAX_SERVICES_PER_VISIT} services.`)
  const requested = p.services.map((line, i) => {
    const l = fields(line, ['lineId', 'serviceId', 'staffId'])
    return {
      lineId: validId(l.lineId, { label: `Line ${i + 1}`, optional: true }),
      serviceId: validId(l.serviceId, { label: `Service ${i + 1}` }),
      staffId: validId(l.staffId, { label: `Staff member for service ${i + 1}` })
    }
  })
  const lineIds = requested.map((r) => r.lineId).filter(Boolean)
  if (new Set(lineIds).size !== lineIds.length) throw validationError('The same service line appears twice.')

  db.transaction(() => {
    const visit = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId)
    if (!visit) throw notFound('Visit not found.')
    const elig = correctionEligibility(db, actor, visit)
    if (!elig.allowed) throw forbidden(elig.reason)

    const customer = db.prepare('SELECT id, full_name FROM customers WHERE id = ? AND deleted_at IS NULL').get(customerId)
    if (!customer) throw validationError('Selected customer does not exist.')

    const bill = db.prepare('SELECT * FROM bills WHERE visit_id = ?').get(visitId)
    if (bill?.is_void) throw conflict('This visit’s bill is void and cannot be corrected.')
    // Payment receipts name the customer who paid, so a paid bill cannot move to someone else.
    if (bill && customerId !== visit.customer_id && paidAmount(db, bill.id) > 0) {
      throw conflict('Payments have been recorded for this visit, so the customer cannot be changed. Void the payments first.')
    }
    // Products bought in the visit are a separate sale that names the customer.
    if (customerId !== visit.customer_id && db.prepare('SELECT 1 FROM bills WHERE linked_visit_id = ? AND is_void = 0').get(visitId)) {
      throw conflict('This visit includes a product sale, so the customer cannot be changed. The owner can void the product sale first.')
    }

    const existing = new Map(
      db.prepare('SELECT * FROM visit_services WHERE visit_id = ?').all(visitId).map((r) => [r.id, r])
    )
    for (const id of lineIds) if (!existing.has(id)) throw validationError('A service line does not belong to this visit.')

    const getActiveService = db.prepare(
      `SELECT s.id, s.name, s.price_minor FROM services s JOIN service_categories c ON c.id = s.category_id
        WHERE s.id = ? AND s.is_active = 1 AND c.is_active = 1`
    )
    const getActiveStaff = db.prepare('SELECT id FROM staff WHERE id = ? AND is_active = 1')
    const staffName = (sid) => db.prepare('SELECT full_name FROM staff WHERE id = ?').get(sid)?.full_name ?? 'That employee'

    // Classify each requested line.
    const keep = [] // { row, staffId }
    const add = [] // { service, staffId }
    for (const r of requested) {
      const row = r.lineId ? existing.get(r.lineId) : null
      if (row && row.service_id === r.serviceId) {
        // Unchanged service: price kept. A new staff member must be active; the original may stay as-is.
        if (r.staffId !== row.staff_id && !getActiveStaff.get(r.staffId)) {
          throw validationError('One of the selected staff members is not available.')
        }
        // A different employee must be assigned to this service; the original one may stay.
        if (r.staffId !== row.staff_id && !canPerform(db, r.staffId, row.service_id)) {
          throw validationError(`${staffName(r.staffId)} is not assigned to ${row.service_name}.`)
        }
        keep.push({ row, staffId: r.staffId })
      } else {
        const service = getActiveService.get(r.serviceId)
        if (!service) throw validationError('One of the selected services is not available.')
        if (!getActiveStaff.get(r.staffId)) throw validationError('One of the selected staff members is not available.')
        if (!canPerform(db, r.staffId, service.id)) throw validationError(`${staffName(r.staffId)} is not assigned to ${service.name}.`)
        add.push({ service, staffId: r.staffId })
      }
    }
    const keptIds = new Set(keep.map((k) => k.row.id))
    const remove = [...existing.values()].filter((row) => !keptIds.has(row.id))

    const changed =
      customerId !== visit.customer_id ||
      (notes ?? null) !== (visit.notes ?? null) ||
      add.length > 0 ||
      remove.length > 0 ||
      keep.some((k) => k.staffId !== k.row.staff_id)
    if (!changed) throw validationError('Nothing has changed.')

    const before = operationalSnapshot(db, visitId)
    const billBefore = bill ? billSnapshot(db, bill.id) : null
    const now = nowIso()

    // ---- operational changes
    db.prepare('UPDATE visits SET customer_id = ?, notes = ?, updated_at = ? WHERE id = ?').run(customerId, notes, now, visitId)
    const setVsStaff = db.prepare('UPDATE visit_services SET staff_id = ? WHERE id = ?')
    const setLineStaff = db.prepare('UPDATE bill_lines SET staff_id = ? WHERE visit_service_id = ?')
    for (const k of keep) {
      if (k.staffId !== k.row.staff_id) {
        setVsStaff.run(k.staffId, k.row.id)
        setLineStaff.run(k.staffId, k.row.id)
      }
    }
    const delLine = db.prepare('DELETE FROM bill_lines WHERE visit_service_id = ?')
    const delVs = db.prepare('DELETE FROM visit_services WHERE id = ?')
    for (const row of remove) {
      delLine.run(row.id) // bill line first (FK RESTRICT)
      delVs.run(row.id)
    }
    const insVs = db.prepare('INSERT INTO visit_services (visit_id, service_id, staff_id, service_name) VALUES (?, ?, ?, ?)')
    const insLine = db.prepare(
      `INSERT INTO bill_lines (bill_id, line_type, visit_service_id, staff_id, description, quantity_milli, unit_price_minor, line_total_minor)
       VALUES (?, 'service', ?, ?, ?, 1000, ?, ?)`
    )
    for (const a of add) {
      const vsId = insVs.run(visitId, a.service.id, a.staffId, a.service.name).lastInsertRowid
      if (bill) insLine.run(bill.id, vsId, a.staffId, a.service.name, a.service.price_minor, a.service.price_minor)
    }

    // ---- bill recalculation
    let billAfter = null
    if (bill) {
      const subtotal = db.prepare('SELECT COALESCE(SUM(line_total_minor), 0) AS s FROM bill_lines WHERE bill_id = ?').get(bill.id).s
      // A percentage discount follows the new subtotal; a fixed one stays the same amount.
      const discountMinor = bill.discount_type === 'percent' ? percentOf(subtotal, bill.discount_value) : bill.discount_minor
      if (discountMinor > subtotal) {
        // Only the owner can set discounts; give the Admin a non-financial message.
        throw new AppError(
          'CONFLICT',
          hasPermission(actor.role, P.FINANCE_VIEW)
            ? 'The bill’s discount would exceed the new subtotal. Reduce the discount first.'
            : 'This change affects a bill adjustment. Please ask the owner.'
        )
      }
      const t = computeBillTotals({ subtotalMinor: subtotal, discountMinor, taxRateBp: bill.tax_rate_bp })
      const paid = paidAmount(db, bill.id)
      if (paid > t.totalMinor) {
        throw conflict('This correction would leave the bill overpaid. Void or adjust the payments first.')
      }
      const status = paid > 0 ? derivePaymentStatus(paid, t.totalMinor) : bill.payment_status
      db.prepare(
        `UPDATE bills SET customer_id = ?, subtotal_minor = ?, discount_minor = ?, tax_minor = ?, total_minor = ?, payment_status = ?, updated_at = ?
          WHERE id = ?`
      ).run(customerId, t.subtotalMinor, discountMinor, t.taxMinor, t.totalMinor, status, now, bill.id)
      billAfter = billSnapshot(db, bill.id)
    }

    const after = operationalSnapshot(db, visitId)
    db.prepare(
      `INSERT INTO visit_corrections (visit_id, corrected_by, corrected_at, reason, before_json, after_json, bill_before_json, bill_after_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      visitId,
      actor.id,
      now,
      reason,
      JSON.stringify(before),
      JSON.stringify(after),
      billBefore ? JSON.stringify(billBefore) : null,
      billAfter ? JSON.stringify(billAfter) : null
    )
    audit(db, actor, 'visit.correct', {
      entityType: 'visit',
      entityId: visitId,
      details: {
        reason,
        before,
        after,
        bill: bill
          ? {
              billNo: bill.bill_no,
              before: { subtotalMinor: billBefore.subtotalMinor, taxMinor: billBefore.taxMinor, totalMinor: billBefore.totalMinor },
              after: { subtotalMinor: billAfter.subtotalMinor, taxMinor: billAfter.taxMinor, totalMinor: billAfter.totalMinor }
            }
          : null
      }
    })
  })()
  return visitId
}

/** Correction history for a visit. Financial snapshots only when `withFinancials`. */
export function listCorrections(db, visitId, { withFinancials }) {
  return db
    .prepare(
      `SELECT vc.*, u.display_name AS corrected_by_name FROM visit_corrections vc
         LEFT JOIN users u ON u.id = vc.corrected_by WHERE vc.visit_id = ? ORDER BY vc.id`
    )
    .all(visitId)
    .map((r) => {
      const c = {
        id: r.id,
        correctedAt: r.corrected_at,
        correctedBy: r.corrected_by_name,
        reason: r.reason,
        before: JSON.parse(r.before_json),
        after: JSON.parse(r.after_json)
      }
      if (withFinancials) {
        c.billBefore = r.bill_before_json ? JSON.parse(r.bill_before_json) : null
        c.billAfter = r.bill_after_json ? JSON.parse(r.bill_after_json) : null
      }
      return c
    })
}
