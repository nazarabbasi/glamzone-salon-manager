/**
 * Retail product sales.
 *
 * Each sale is its own bill (never combined with a visit bill), optionally linked to a
 * customer. Creating a sale writes, in ONE transaction: the bill, its product lines (with
 * price snapshots), and a 'sale' stock movement per line. Voiding (Super Admin) writes a
 * 'sale_reversal' movement per line to restore stock and marks the bill void.
 *
 * Financial fields are returned only with `withFinancials`. The single exception for Admin
 * — the amount due for the transaction being created — is added by the route, not here.
 */
import { conflict, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId } from '../lib/validate.js'
import { parseQuantity, lineTotal, formatQuantity } from '../lib/decimal.js'
import { escapeLike, nameKey, phoneSearchVariants } from '../lib/normalize.js'
import { audit } from './audit.js'
import { computeBillTotals, nextBillNo, paidAmount } from './billing.js'
import { getTaxConfig } from './settings.js'
import { recordMovement, activeProduct, assertWholeUnits, qtyText, MAX_LINES } from './stock.js'

const nowIso = () => new Date().toISOString()
const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

/** Validate sale lines: [{ productId, quantity }] -> [{ productId, quantityMilli }]. */
export function parseSaleItems(rawItems, { label = 'sale' } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) throw validationError('Add at least one product.')
  if (rawItems.length > MAX_LINES) throw validationError(`A ${label} can have at most ${MAX_LINES} products.`)
  const items = rawItems.map((raw, i) => {
    const it = fields(raw, ['productId', 'quantity'])
    const qty = parseQuantity(it.quantity, { label: `Quantity of product ${i + 1}` })
    if (qty <= 0) throw validationError(`Quantity of product ${i + 1} must be more than zero.`)
    return { productId: validId(it.productId, { label: `Product ${i + 1}` }), quantityMilli: qty }
  })
  if (new Set(items.map((i) => i.productId)).size !== items.length) throw validationError(`Each product can appear only once per ${label}.`)
  return items
}

/**
 * Write one retail sale: its own bill, product lines with price snapshots, and one 'sale'
 * stock movement per line. MUST run inside the caller's transaction.
 * @param {{ customer: {id, full_name}|null, notes: string|null, items, linkedVisitId?: number|null }} sale
 * @returns {number} sale (bill) id
 */
export function insertSale(db, actor, { customer, notes, items, linkedVisitId = null }) {
  const resolved = items.map((it) => {
    const prod = activeProduct(db, it.productId)
    if (prod.is_retail !== 1 || prod.retail_price_minor === null) {
      throw validationError(`${prod.name} is not set up for sale to customers.`)
    }
    assertWholeUnits(prod, it.quantityMilli)
    // Only Available (sealed) stock can be sold — opened containers are In Use.
    const available = prod.stock_qty_milli - prod.in_use_milli
    if (available < it.quantityMilli) {
      throw conflict(`Not enough ${prod.in_use_milli ? 'Available ' : ''}stock of ${prod.name}: only ${qtyText(available, prod)} available.`)
    }
    return { prod, quantityMilli: it.quantityMilli, lineTotalMinor: lineTotal(prod.retail_price_minor, it.quantityMilli) }
  })

  const now = nowIso()
  const { rateBp } = getTaxConfig(db)
  const t = computeBillTotals({ subtotalMinor: resolved.reduce((s, r) => s + r.lineTotalMinor, 0), taxRateBp: rateBp })
  const billNo = nextBillNo(db)
  const billId = db
    .prepare(
      `INSERT INTO bills (bill_no, visit_id, linked_visit_id, customer_id, bill_at, subtotal_minor, tax_rate_bp, tax_minor, total_minor, notes, created_by)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(billNo, linkedVisitId, customer?.id ?? null, now, t.subtotalMinor, rateBp, t.taxMinor, t.totalMinor, notes, actor.id).lastInsertRowid

  const insLine = db.prepare(
    `INSERT INTO bill_lines (bill_id, line_type, product_id, description, quantity_milli, unit_price_minor, line_total_minor)
     VALUES (?, 'product', ?, ?, ?, ?, ?)`
  )
  for (const r of resolved) {
    const lineId = insLine.run(billId, r.prod.id, r.prod.name, r.quantityMilli, r.prod.retail_price_minor, r.lineTotalMinor).lastInsertRowid
    recordMovement(db, { productId: r.prod.id, changeMilli: -r.quantityMilli, type: 'sale', reason: `Retail sale ${billNo}`, billLineId: lineId, actor })
  }
  audit(db, actor, 'sale.create', {
    entityType: 'sale',
    entityId: billId,
    details: {
      billNo,
      customer: customer ? { id: customer.id, name: customer.full_name } : null,
      linkedVisitId,
      items: resolved.map((r) => ({ product: r.prod.name, quantityMilli: r.quantityMilli })),
      totalMinor: t.totalMinor
    }
  })
  return billId
}

/** @returns {number} sale (bill) id */
export function createSale(db, actor, payload) {
  const p = fields(payload, ['customerId', 'notes', 'items'])
  const customerId = validId(p.customerId, { label: 'Customer', optional: true })
  const notes = text(p.notes, { label: 'Notes', max: 2000, optional: true })
  const items = parseSaleItems(p.items)

  return db.transaction(() => {
    let customer = null
    if (customerId) {
      customer = db.prepare('SELECT id, full_name FROM customers WHERE id = ? AND deleted_at IS NULL').get(customerId)
      if (!customer) throw validationError('Selected customer does not exist.')
    }
    return insertSale(db, actor, { customer, notes, items })
  })()
}

// ---------------------------------------------------------------- reading

const SALE_SELECT = `
  SELECT b.*, c.full_name AS customer_name, u.display_name AS sold_by, vu.display_name AS voided_by_name
    FROM bills b
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN users u ON u.id = b.created_by
    LEFT JOIN users vu ON vu.id = b.voided_by`

function toSale(db, r, withFinancials) {
  const items = db
    .prepare(
      `SELECT bl.product_id, bl.description, bl.quantity_milli, bl.unit_price_minor, bl.line_total_minor, p.unit
         FROM bill_lines bl LEFT JOIN products p ON p.id = bl.product_id WHERE bl.bill_id = ? ORDER BY bl.id`
    )
    .all(r.id)
    .map((l) => {
      const item = { productId: l.product_id, productName: l.description, unit: l.unit, quantityMilli: l.quantity_milli }
      if (withFinancials) Object.assign(item, { unitPriceMinor: l.unit_price_minor, lineTotalMinor: l.line_total_minor })
      return item
    })
  const sale = {
    id: r.id,
    saleNo: r.bill_no,
    soldAt: r.bill_at,
    soldBy: r.sold_by,
    customerId: r.customer_id,
    customerName: r.customer_name,
    notes: r.notes,
    status: r.is_void ? 'void' : 'completed',
    voidReason: r.is_void ? r.void_reason : null,
    voidedBy: r.is_void ? r.voided_by_name : null,
    linkedVisitId: r.linked_visit_id ?? null,
    items
  }
  if (withFinancials) {
    Object.assign(sale, {
      subtotalMinor: r.subtotal_minor,
      discountMinor: r.discount_minor,
      taxMinor: r.tax_minor,
      totalMinor: r.total_minor,
      paymentStatus: r.payment_status
    })
  }
  return sale
}

export function getSale(db, saleId, { withFinancials }) {
  const r = db.prepare(`${SALE_SELECT} WHERE b.id = ? AND b.visit_id IS NULL`).get(saleId)
  if (!r) throw notFound('Sale not found.')
  return toSale(db, r, withFinancials)
}

/** Amount due on a sale (used ONLY for the checkout exception at creation time). */
export function saleTotal(db, saleId) {
  return db.prepare('SELECT total_minor FROM bills WHERE id = ? AND visit_id IS NULL').get(saleId).total_minor
}

export function listSales(db, payload, { withFinancials }) {
  const p = fields(payload, ['from', 'to', 'customerId', 'query', 'status', 'limit', 'offset'])
  const where = ['b.visit_id IS NULL']
  const params = []
  for (const [key, op] of [['from', '>='], ['to', '<']]) {
    if (p[key]) {
      if (typeof p[key] !== 'string' || !DATE_RE.test(p[key])) throw validationError('Invalid date filter.')
      where.push(`b.bill_at ${op} ?`)
      params.push(p[key])
    }
  }
  const customerId = validId(p.customerId, { label: 'Customer', optional: true })
  if (customerId) (where.push('b.customer_id = ?'), params.push(customerId))
  if (p.status) {
    if (!['completed', 'void'].includes(p.status)) throw validationError('Invalid status filter.')
    where.push(p.status === 'void' ? 'b.is_void = 1' : 'b.is_void = 0')
  }
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : ''
  if (q) {
    const parts = [`c.full_name LIKE ? ESCAPE '\\'`, `b.bill_no LIKE ? ESCAPE '\\'`,
      `EXISTS (SELECT 1 FROM bill_lines x WHERE x.bill_id = b.id AND x.description LIKE ? ESCAPE '\\')`]
    params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`, `%${escapeLike(q)}%`)
    const nk = nameKey(q)
    if (nk) (parts.push(`c.name_key LIKE ? ESCAPE '\\'`), params.push(`%${escapeLike(nk)}%`))
    for (const d of phoneSearchVariants(q)) (parts.push(`c.phone_digits LIKE ? ESCAPE '\\'`), params.push(`%${escapeLike(d)}%`))
    where.push(`(${parts.join(' OR ')})`)
  }
  const whereSql = `WHERE ${where.join(' AND ')}`
  const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200)
  const offset = Math.max(Number(p.offset) || 0, 0)
  const count = db.prepare(`SELECT COUNT(*) AS n FROM bills b LEFT JOIN customers c ON c.id = b.customer_id ${whereSql}`).get(...params).n
  const rows = db
    .prepare(`${SALE_SELECT} ${whereSql} ORDER BY b.bill_at DESC, b.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map((r) => toSale(db, r, withFinancials))
  return { rows, count }
}

// ---------------------------------------------------------------- voiding (Super Admin)

/**
 * Void a sale and restore its stock. MUST run inside the caller's transaction.
 * Refused when the sale has live payments or a product was deleted since.
 * @returns {{ billNo, restored }}
 */
export function voidSaleInTx(db, actor, bill, reason, { auditAction = 'sale.void' } = {}) {
  if (bill.is_void) throw conflict('This sale is already void.')
  if (paidAmount(db, bill.id) > 0) throw conflict('This sale has recorded payments. Void the payments first.')
  const lines = db.prepare("SELECT * FROM bill_lines WHERE bill_id = ? AND line_type = 'product'").all(bill.id)
  for (const l of lines) {
    const prod = db.prepare('SELECT name, deleted_at FROM products WHERE id = ?').get(l.product_id)
    if (prod.deleted_at) throw conflict(`${prod.name} has been deleted, so its stock cannot be restored. Restore is not possible for this sale.`)
  }
  const now = nowIso()
  const restored = []
  for (const l of lines) {
    const m = recordMovement(db, {
      productId: l.product_id,
      changeMilli: l.quantity_milli,
      type: 'sale_reversal',
      reason: `Sale ${bill.bill_no} voided: ${reason}`,
      billLineId: l.id,
      actor
    })
    restored.push({ product: l.description, quantityMilli: l.quantity_milli, beforeMilli: m.before, afterMilli: m.after })
  }
  db.prepare('UPDATE bills SET is_void = 1, void_reason = ?, voided_by = ?, voided_at = ?, updated_at = ? WHERE id = ?').run(reason, actor.id, now, now, bill.id)
  audit(db, actor, auditAction, {
    entityType: 'sale',
    entityId: bill.id,
    details: { billNo: bill.bill_no, reason, linkedVisitId: bill.linked_visit_id ?? null, restored, totalMinor: bill.total_minor }
  })
  return { billNo: bill.bill_no, restored }
}

export function voidSale(db, actor, payload) {
  const p = fields(payload, ['id', 'reason'])
  const saleId = validId(p.id, { label: 'Sale' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  db.transaction(() => {
    const bill = db.prepare('SELECT * FROM bills WHERE id = ? AND visit_id IS NULL').get(saleId)
    if (!bill) throw notFound('Sale not found.')
    voidSaleInTx(db, actor, bill, reason)
  })()
  return getSale(db, saleId, { withFinancials: true })
}
