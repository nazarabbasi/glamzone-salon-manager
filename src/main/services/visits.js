/**
 * Customer visits.
 *
 * Registering a visit is one transaction that writes:
 *   visits          — who came and when (time set by the system, not the client)
 *   visit_services  — each service performed and the staff member who performed it
 *   bills/bill_lines — the financial record, with each service's price copied at this
 *                      moment, so later price changes never alter history
 *   (optional) a retail sale for products bought during the visit: its OWN bill, linked to
 *                      the visit (bills.linked_visit_id), written by the same sale code as
 *                      Retail Sales — Available stock only, one stock movement per product
 *
 * Operational data (visit, services, staff) is returned to everyone with visits.view.
 * Financial data (bill number, prices, totals, payment status) only when `withFinancials`.
 */
import { conflict, forbidden, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId } from '../lib/validate.js'
import { computeBillTotals, nextBillNo } from './billing.js'
import { escapeLike, nameKey, phoneSearchVariants } from '../lib/normalize.js'
import { audit } from './audit.js'
import { getTaxConfig } from './settings.js'
import { parseSaleItems, insertSale, voidSaleInTx } from './sales.js'
import { canPerform } from './staff.js'

const nowIso = () => new Date().toISOString()
export const MAX_SERVICES_PER_VISIT = 30


/**
 * @param {{ customerId, notes?, services: Array<{ serviceId, staffId }>, products?: Array<{ productId, quantity }> }} payload
 * @param {{ canSell?: boolean }} opts  products need the inventory.sell permission
 */
export function createVisit(db, actor, payload, { canSell = false } = {}) {
  const p = fields(payload, ['customerId', 'notes', 'services', 'products'])
  const customerId = validId(p.customerId, { label: 'Customer' })
  const notes = text(p.notes, { label: 'Notes', max: 2000, optional: true })
  if (!Array.isArray(p.services) || p.services.length === 0) throw validationError('Select at least one service.')
  if (p.services.length > MAX_SERVICES_PER_VISIT) throw validationError(`A visit can have at most ${MAX_SERVICES_PER_VISIT} services.`)
  const lines = p.services.map((line, i) => {
    const l = fields(line, ['serviceId', 'staffId'])
    return {
      serviceId: validId(l.serviceId, { label: `Service ${i + 1}` }),
      staffId: validId(l.staffId, { label: `Staff member for service ${i + 1}` })
    }
  })
  const hasProducts = Array.isArray(p.products) && p.products.length > 0
  if (p.products !== undefined && p.products !== null && !Array.isArray(p.products)) throw validationError('Products must be a list.')
  if (hasProducts && !canSell) throw forbidden('You do not have permission to sell products.')
  const products = hasProducts ? parseSaleItems(p.products, { label: 'visit' }) : []

  const visitId = db.transaction(() => {
    const customer = db.prepare('SELECT id, full_name FROM customers WHERE id = ? AND deleted_at IS NULL').get(customerId)
    if (!customer) throw validationError('Selected customer does not exist.')

    const getService = db.prepare(
      `SELECT s.id, s.name, s.price_minor FROM services s JOIN service_categories c ON c.id = s.category_id
        WHERE s.id = ? AND s.is_active = 1 AND c.is_active = 1`
    )
    const getStaff = db.prepare('SELECT id, full_name FROM staff WHERE id = ? AND is_active = 1')
    const resolved = lines.map((l) => {
      const service = getService.get(l.serviceId)
      if (!service) throw validationError('One of the selected services is not available.')
      const staff = getStaff.get(l.staffId)
      if (!staff) throw validationError('One of the selected staff members is not available.')
      // Each employee performs only the services the owner assigned to them (enforced here).
      if (!canPerform(db, staff.id, service.id)) throw validationError(`${staff.full_name} is not assigned to ${service.name}.`)
      return { service, staff }
    })

    const visitAt = nowIso()
    const vid = db
      .prepare('INSERT INTO visits (customer_id, visit_at, notes, created_by) VALUES (?, ?, ?, ?)')
      .run(customerId, visitAt, notes, actor.id).lastInsertRowid

    // Financial record, created alongside so prices are fixed at the time of service.
    const { rateBp } = getTaxConfig(db)
    const t = computeBillTotals({
      subtotalMinor: resolved.reduce((sum, r) => sum + r.service.price_minor, 0),
      taxRateBp: rateBp
    })
    const billNo = nextBillNo(db)
    const billId = db
      .prepare(
        `INSERT INTO bills (bill_no, visit_id, customer_id, bill_at, subtotal_minor, tax_rate_bp, tax_minor, total_minor, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(billNo, vid, customerId, visitAt, t.subtotalMinor, rateBp, t.taxMinor, t.totalMinor, actor.id).lastInsertRowid

    const insVs = db.prepare('INSERT INTO visit_services (visit_id, service_id, staff_id, service_name) VALUES (?, ?, ?, ?)')
    const insLine = db.prepare(
      `INSERT INTO bill_lines (bill_id, line_type, visit_service_id, staff_id, description, quantity_milli, unit_price_minor, line_total_minor)
       VALUES (?, 'service', ?, ?, ?, 1000, ?, ?)`
    )
    for (const { service, staff } of resolved) {
      const vsId = insVs.run(vid, service.id, staff.id, service.name).lastInsertRowid
      insLine.run(billId, vsId, staff.id, service.name, service.price_minor, service.price_minor)
    }

    // Products bought during the visit: a separate retail bill, linked to this visit. Any
    // stock problem throws here and rolls back the whole visit.
    if (products.length) insertSale(db, actor, { customer, notes: null, items: products, linkedVisitId: vid })

    audit(db, actor, 'visit.create', {
      entityType: 'visit',
      entityId: vid,
      details: {
        customer: { id: customer.id, name: customer.full_name },
        services: resolved.map((r) => ({ service: r.service.name, staff: r.staff.full_name })),
        productLines: products.length,
        billNo
      }
    })
    return vid
  })()

  return getVisit(db, visitId, { withFinancials: false })
}

// ---------------------------------------------------------------- reading

function attachServices(db, visits, withFinancials) {
  if (!visits.length) return visits
  const ids = visits.map((v) => v.id)
  const rows = db
    .prepare(
      `SELECT vs.id, vs.visit_id, vs.service_id, vs.service_name, vs.staff_id, st.full_name AS staff_name,
              bl.unit_price_minor
         FROM visit_services vs
         LEFT JOIN staff st ON st.id = vs.staff_id
         LEFT JOIN bill_lines bl ON bl.visit_service_id = vs.id
        WHERE vs.visit_id IN (${ids.map(() => '?').join(',')})
        ORDER BY vs.id`
    )
    .all(...ids)
  const byVisit = new Map(visits.map((v) => [v.id, v]))
  for (const r of rows) {
    const line = { id: r.id, serviceId: r.service_id, serviceName: r.service_name, staffId: r.staff_id, staffName: r.staff_name }
    if (withFinancials) line.priceMinor = r.unit_price_minor
    byVisit.get(r.visit_id).services.push(line)
  }
  return visits
}

/** Products bought during the visit (its linked retail sale). Prices only with withFinancials. */
function attachProducts(db, visits, withFinancials) {
  if (!visits.length) return visits
  const ids = visits.map((v) => v.id)
  const sales = db
    .prepare(`SELECT * FROM bills WHERE linked_visit_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids)
  const lineStmt = db.prepare(
    `SELECT bl.product_id, bl.description, bl.quantity_milli, bl.unit_price_minor, bl.line_total_minor, p.unit
       FROM bill_lines bl LEFT JOIN products p ON p.id = bl.product_id WHERE bl.bill_id = ? ORDER BY bl.id`
  )
  const byVisit = new Map(visits.map((v) => [v.id, v]))
  for (const b of sales) {
    const sale = {
      id: b.id,
      status: b.is_void ? 'void' : 'completed',
      items: lineStmt.all(b.id).map((l) => {
        const item = { productId: l.product_id, productName: l.description, unit: l.unit, quantityMilli: l.quantity_milli }
        if (withFinancials) Object.assign(item, { unitPriceMinor: l.unit_price_minor, lineTotalMinor: l.line_total_minor })
        return item
      })
    }
    if (withFinancials) Object.assign(sale, { saleNo: b.bill_no, totalMinor: b.total_minor, paymentStatus: b.payment_status })
    byVisit.get(b.linked_visit_id).productSale = sale
  }
  return visits
}

function toVisit(r, withFinancials) {
  const v = {
    id: r.id,
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    customerDeleted: !!r.customer_deleted_at,
    visitAt: r.visit_at,
    status: r.status,
    notes: r.notes,
    createdBy: r.created_by_name,
    cancelReason: r.status === 'cancelled' ? r.cancel_reason : null,
    correctionCount: r.correction_count,
    services: [],
    productSale: null
  }
  if (withFinancials) {
    v.bill = r.bill_id
      ? {
          id: r.bill_id,
          billNo: r.bill_no,
          subtotalMinor: r.subtotal_minor,
          discountMinor: r.discount_minor,
          taxMinor: r.tax_minor,
          totalMinor: r.total_minor,
          paymentStatus: r.payment_status,
          isVoid: r.bill_is_void === 1
        }
      : null
  }
  return v
}

const VISIT_SELECT = `
  SELECT v.*, c.full_name AS customer_name, c.phone AS customer_phone, c.deleted_at AS customer_deleted_at,
         u.display_name AS created_by_name,
         b.id AS bill_id, b.bill_no, b.subtotal_minor, b.discount_minor, b.tax_minor, b.total_minor,
         b.payment_status, b.is_void AS bill_is_void,
         (SELECT COUNT(*) FROM visit_corrections vc WHERE vc.visit_id = v.id) AS correction_count
    FROM visits v
    JOIN customers c ON c.id = v.customer_id
    LEFT JOIN users u ON u.id = v.created_by
    LEFT JOIN bills b ON b.visit_id = v.id`

export function getVisit(db, visitId, { withFinancials }) {
  const r = db.prepare(`${VISIT_SELECT} WHERE v.id = ?`).get(visitId)
  if (!r) throw notFound('Visit not found.')
  return attachProducts(db, attachServices(db, [toVisit(r, withFinancials)], withFinancials), withFinancials)[0]
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

/**
 * Filtered, paginated visit list.
 * `from`/`to` are ISO-8601 UTC instants computed by the UI from the user's local dates.
 */
export function listVisits(db, payload, { withFinancials }) {
  const p = fields(payload, ['from', 'to', 'staffId', 'serviceId', 'customerId', 'query', 'status', 'limit', 'offset'])
  const where = []
  const params = []
  for (const [key, op] of [['from', '>='], ['to', '<']]) {
    if (p[key] !== undefined && p[key] !== null && p[key] !== '') {
      if (typeof p[key] !== 'string' || !DATE_RE.test(p[key])) throw validationError('Invalid date filter.')
      where.push(`v.visit_at ${op} ?`)
      params.push(p[key])
    }
  }
  const staffId = validId(p.staffId, { label: 'Staff', optional: true })
  if (staffId) {
    where.push('EXISTS (SELECT 1 FROM visit_services x WHERE x.visit_id = v.id AND x.staff_id = ?)')
    params.push(staffId)
  }
  const serviceId = validId(p.serviceId, { label: 'Service', optional: true })
  if (serviceId) {
    where.push('EXISTS (SELECT 1 FROM visit_services x WHERE x.visit_id = v.id AND x.service_id = ?)')
    params.push(serviceId)
  }
  const customerId = validId(p.customerId, { label: 'Customer', optional: true })
  if (customerId) {
    where.push('v.customer_id = ?')
    params.push(customerId)
  }
  if (p.status !== undefined && p.status !== null && p.status !== '') {
    if (!['completed', 'cancelled'].includes(p.status)) throw validationError('Invalid status filter.')
    where.push('v.status = ?')
    params.push(p.status)
  }
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : ''
  if (q) {
    const parts = [`c.full_name LIKE ? ESCAPE '\\'`]
    params.push(`%${escapeLike(q)}%`)
    const nk = nameKey(q)
    if (nk) {
      // An empty normalised term would become '%%' and match everyone.
      parts.push(`c.name_key LIKE ? ESCAPE '\\'`)
      params.push(`%${escapeLike(nk)}%`)
    }
    for (const digits of phoneSearchVariants(q)) {
      parts.push(`c.phone_digits LIKE ? ESCAPE '\\'`)
      params.push(`%${escapeLike(digits)}%`)
    }
    where.push(`(${parts.join(' OR ')})`)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200)
  const offset = Math.max(Number(p.offset) || 0, 0)

  const count = db.prepare(`SELECT COUNT(*) AS n FROM visits v JOIN customers c ON c.id = v.customer_id ${whereSql}`).get(...params).n
  const rows = db
    .prepare(`${VISIT_SELECT} ${whereSql} ORDER BY v.visit_at DESC, v.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map((r) => toVisit(r, withFinancials))
  return { rows: attachProducts(db, attachServices(db, rows, withFinancials), withFinancials), count }
}

/** Cancel a visit (Super Admin). Voids its bill; refused once payments have been recorded. */
export function cancelVisit(db, actor, payload) {
  const p = fields(payload, ['id', 'reason'])
  const visitId = validId(p.id, { label: 'Visit' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  db.transaction(() => {
    const v = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId)
    if (!v) throw notFound('Visit not found.')
    if (v.status === 'cancelled') throw conflict('This visit is already cancelled.')
    const bill = db.prepare('SELECT * FROM bills WHERE visit_id = ?').get(visitId)
    if (bill) {
      const paid = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE bill_id = ? AND is_void = 0').get(bill.id).n
      if (paid) throw conflict('This visit has recorded payments. Void the payments first.')
    }
    const sale = db.prepare('SELECT * FROM bills WHERE linked_visit_id = ? AND is_void = 0').get(visitId)
    if (sale) {
      const paid = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE bill_id = ? AND is_void = 0').get(sale.id).n
      if (paid) throw conflict('The products bought in this visit have recorded payments. Void the payments first.')
    }
    const now = nowIso()
    db.prepare(
      "UPDATE visits SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ? WHERE id = ?"
    ).run(now, actor.id, reason, now, visitId)
    if (bill) {
      db.prepare('UPDATE bills SET is_void = 1, void_reason = ?, voided_by = ?, voided_at = ?, updated_at = ? WHERE id = ?').run(
        `Visit cancelled: ${reason}`, actor.id, now, now, bill.id
      )
    }
    // The products bought in this visit are voided with it, and their stock restored.
    const voided = sale ? voidSaleInTx(db, actor, sale, `Visit cancelled: ${reason}`) : null
    audit(db, actor, 'visit.cancel', {
      entityType: 'visit',
      entityId: visitId,
      details: { reason, billNo: bill?.bill_no ?? null, productSaleNo: voided?.billNo ?? null }
    })
  })()
  return getVisit(db, visitId, { withFinancials: true })
}

/** Non-financial counters for the dashboard. */
export function operationalSummary(db, { dayStart, dayEnd }) {
  const one = (sql, ...a) => db.prepare(sql).get(...a).n
  return {
    visitsToday: one(`SELECT COUNT(*) AS n FROM visits WHERE status = 'completed' AND visit_at >= ? AND visit_at < ?`, dayStart, dayEnd),
    servicesToday: one(
      `SELECT COUNT(*) AS n FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
        WHERE v.status = 'completed' AND v.visit_at >= ? AND v.visit_at < ?`,
      dayStart,
      dayEnd
    ),
    customers: one('SELECT COUNT(*) AS n FROM customers WHERE deleted_at IS NULL'),
    activeServices: one('SELECT COUNT(*) AS n FROM services WHERE is_active = 1'),
    activeStaff: one('SELECT COUNT(*) AS n FROM staff WHERE is_active = 1')
  }
}
