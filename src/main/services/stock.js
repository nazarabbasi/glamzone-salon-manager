/**
 * Stock movements: receiving, manual adjustments, history, receipts and costs.
 *
 * Every quantity change goes through recordMovement(), which reads the product's
 * current quantity inside the caller's transaction and writes one immutable ledger row.
 * Database triggers then (a) verify the row starts from the real current quantity and
 * (b) update the product's stored quantity. Stock can never go negative.
 */
import { AppError, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, oneOf } from '../lib/validate.js'
import { parseMoney, parseQuantity, formatQuantity } from '../lib/decimal.js'
import { escapeLike } from '../lib/normalize.js'
import { audit } from './audit.js'
import { localDate, localDayStartIso, monthStart } from '../lib/localTime.js'

const nowIso = () => new Date().toISOString()
const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
export const MAX_LINES = 100

export const REASON_CODES = {
  damaged: 'Damaged',
  expired: 'Expired',
  salon_use: 'Used in salon',
  count_correction: 'Stock count correction',
  lost: 'Lost / stolen',
  returned_to_supplier: 'Returned to supplier',
  other: 'Other'
}

export const TRACKING_TYPES = ['container', 'pieces', 'measured']
export const isWholeUnit = (prod) => prod.tracking_type === 'container' || prod.tracking_type === 'pieces'
export const unitPlural = (u) => (/s$/i.test(u) ? u : /(x|ch|sh)$/i.test(u) ? `${u}es` : `${u}s`)
/** "1 bottle", "13 bottles"; measured products keep their unit ("987.5 g"). */
export const qtyText = (n, prod) =>
  `${formatQuantity(n)} ${prod.tracking_type === 'measured' || n === 1000 ? prod.unit : unitPlural(prod.unit)}`
const plural = (n, unit) => `${formatQuantity(n)} ${n === 1000 ? unit : unitPlural(unit)}`

/** Containers and pieces are counted in whole units; refuse decimals with a plain message. */
export function assertWholeUnits(prod, qtyMilli, label = 'Quantity') {
  if (isWholeUnit(prod) && qtyMilli % 1000 !== 0) {
    throw validationError(`${label}: ${prod.name} is counted in whole ${unitPlural(prod.unit)}. Enter a whole number.`)
  }
}

/**
 * Write one ledger row. Must be called inside a transaction.
 *   changeMilli       change to TOTAL usable stock (Available + In Use)
 *   inUseChangeMilli  change to the In Use (opened) part — containers only
 * Available = total - in use, so it changes by (changeMilli - inUseChangeMilli).
 * @returns {{ id, before, after, inUseBefore, inUseAfter }}
 */
export function recordMovement(db, { productId, changeMilli, inUseChangeMilli = 0, type, reason, reasonCode = null, purchaseItemId = null, billLineId = null, actor }) {
  const prod = db
    .prepare('SELECT id, name, unit, tracking_type, stock_qty_milli, in_use_milli, default_cost_minor FROM products WHERE id = ?')
    .get(productId)
  if (!prod) throw notFound('Product not found.')
  assertWholeUnits(prod, changeMilli)
  assertWholeUnits(prod, inUseChangeMilli)
  if (inUseChangeMilli !== 0 && prod.tracking_type !== 'container') throw validationError(`${prod.name} has no In Use stock.`)
  const before = prod.stock_qty_milli
  const after = before + changeMilli
  const inUseBefore = prod.in_use_milli
  const inUseAfter = inUseBefore + inUseChangeMilli
  const availableBefore = before - inUseBefore
  const availableChange = changeMilli - inUseChangeMilli
  if (after < 0 || inUseAfter < 0 || inUseAfter > after) {
    if (inUseAfter < 0) throw new AppError('CONFLICT', `Only ${plural(inUseBefore, prod.unit)} of ${prod.name} ${inUseBefore === 1000 ? 'is' : 'are'} In Use.`)
    if (prod.tracking_type === 'container' && availableChange < 0) {
      throw new AppError('CONFLICT', `Not enough Available stock of ${prod.name}: only ${plural(availableBefore, prod.unit)} available.`)
    }
    throw new AppError('CONFLICT', `Not enough stock of ${prod.name}: only ${formatQuantity(before)} ${prod.unit} available.`)
  }
  const id = db
    .prepare(
      `INSERT INTO stock_movements (product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli,
                                    in_use_change_milli, in_use_before_milli, in_use_after_milli, reason, reason_code,
                                    purchase_item_id, bill_line_id, performed_by, fallback_unit_cost_minor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(productId, type, changeMilli, before, after, inUseChangeMilli, inUseBefore, inUseAfter, reason, reasonCode, purchaseItemId, billLineId, actor.id,
      changeMilli > 0 ? prod.default_cost_minor : null) // costing fallback, frozen at this moment
    .lastInsertRowid
  return { id, before, after, inUseBefore, inUseAfter }
}

/** Before/after view of a movement result, as returned to the UI (quantities only). */
export const stateChange = (m) => ({
  beforeMilli: m.before,
  afterMilli: m.after,
  availableBeforeMilli: m.before - m.inUseBefore,
  availableAfterMilli: m.after - m.inUseAfter,
  inUseBeforeMilli: m.inUseBefore,
  inUseAfterMilli: m.inUseAfter
})

/** Load a product that may be bought or sold right now. */
export function activeProduct(db, productId) {
  const p = db
    .prepare(
      `SELECT p.* FROM products p JOIN product_categories c ON c.id = p.category_id
        WHERE p.id = ? AND p.deleted_at IS NULL AND p.is_active = 1 AND c.is_active = 1`
    )
    .get(productId)
  if (!p) throw validationError('One of the selected products is inactive or no longer exists.')
  return p
}

/** Unit cost (paisa per 1 unit) from a line cost and a quantity, rounded half-up. */
const unitCostFrom = (lineCostMinor, qtyMilli) => Number((BigInt(lineCostMinor) * 1000n + BigInt(qtyMilli) / 2n) / BigInt(qtyMilli))

// ---------------------------------------------------------------- receiving

/**
 * Record incoming stock as one receipt with one or more lines.
 * @param {{ canEnterCost: boolean }} opts  only users with finance access may send `lineCost`
 */
export function receiveStock(db, actor, payload, { canEnterCost }) {
  const p = fields(payload, ['supplierName', 'invoiceRef', 'notes', 'items'])
  const supplierName = text(p.supplierName, { label: 'Supplier', max: 120, optional: true })
  const invoiceRef = text(p.invoiceRef, { label: 'Invoice / reference', max: 60, optional: true })
  const notes = text(p.notes, { label: 'Notes', max: 2000, optional: true })
  if (!Array.isArray(p.items) || p.items.length === 0) throw validationError('Add at least one product.')
  if (p.items.length > MAX_LINES) throw validationError(`A receipt can have at most ${MAX_LINES} lines.`)
  const items = p.items.map((raw, i) => {
    const it = fields(raw, canEnterCost ? ['productId', 'quantity', 'lineCost'] : ['productId', 'quantity'])
    const qty = parseQuantity(it.quantity, { label: `Quantity on line ${i + 1}` })
    if (qty <= 0) throw validationError(`Quantity on line ${i + 1} must be more than zero.`)
    return {
      productId: validId(it.productId, { label: `Product on line ${i + 1}` }),
      quantityMilli: qty,
      lineCostMinor: it.lineCost === undefined || it.lineCost === null || it.lineCost === '' ? null : parseMoney(it.lineCost, { label: `Cost on line ${i + 1}` })
    }
  })
  if (new Set(items.map((i) => i.productId)).size !== items.length) throw validationError('Each product can appear only once per receipt.')

  return db.transaction(() => {
    const now = nowIso()
    const receiptId = db
      .prepare('INSERT INTO stock_purchases (supplier_name, invoice_ref, purchased_at, notes, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(supplierName, invoiceRef, now, notes, actor.id).lastInsertRowid
    const reason = ['Stock received', supplierName && `from ${supplierName}`, invoiceRef && `(ref ${invoiceRef})`].filter(Boolean).join(' ')
    const lines = []
    for (const it of items) {
      const prod = activeProduct(db, it.productId)
      const itemId = db
        .prepare(
          `INSERT INTO stock_purchase_items (purchase_id, product_id, quantity_milli, line_cost_minor, cost_entered_by, cost_entered_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(receiptId, prod.id, it.quantityMilli, it.lineCostMinor, it.lineCostMinor === null ? null : actor.id, it.lineCostMinor === null ? null : now)
        .lastInsertRowid
      const m = recordMovement(db, { productId: prod.id, changeMilli: it.quantityMilli, type: 'purchase', reason, purchaseItemId: itemId, actor })
      if (it.lineCostMinor !== null) {
        db.prepare('UPDATE products SET default_cost_minor = ?, updated_at = ? WHERE id = ?').run(unitCostFrom(it.lineCostMinor, it.quantityMilli), now, prod.id)
      }
      lines.push({ product: prod.name, quantityMilli: it.quantityMilli, before: m.before, after: m.after, lineCostMinor: it.lineCostMinor })
    }
    audit(db, actor, 'stock.receive', { entityType: 'stock_receipt', entityId: receiptId, details: { supplierName, invoiceRef, lines } })
    return receiptId
  })()
}

/** Previously used supplier names, for suggestions. */
export function supplierSuggestions(db, payload) {
  const p = fields(payload, ['query'])
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 60) : ''
  return db
    .prepare(
      `SELECT supplier_name AS name, COUNT(*) AS n, MAX(purchased_at) AS last FROM stock_purchases
        WHERE supplier_name IS NOT NULL AND supplier_name LIKE ? ESCAPE '\\'
        GROUP BY supplier_name COLLATE NOCASE ORDER BY last DESC LIMIT 15`
    )
    .all(`%${escapeLike(q)}%`)
    .map((r) => r.name)
}

// ---------------------------------------------------------------- adjustments

/**
 * Manual adjustment (reason code + written note both mandatory).
 *   mode 'add'    quantity is added
 *   mode 'remove' quantity is removed
 *   mode 'set'    quantity is the counted stock; the difference is recorded
 * Container products also need `state`: 'available' (sealed) or 'in_use' (opened).
 * An In Use adjustment changes In Use and the total together; Available is untouched.
 * Containers cannot be adjusted with 'salon_use' — they are used up with Mark as Empty.
 */
export function adjustStock(db, actor, payload) {
  const p = fields(payload, ['productId', 'mode', 'quantity', 'reasonCode', 'note', 'state'])
  const productId = validId(p.productId, { label: 'Product' })
  const mode = oneOf(p.mode, ['add', 'remove', 'set'], { label: 'Adjustment type' })
  const qty = parseQuantity(p.quantity, { label: 'Quantity' })
  const reasonCode = oneOf(p.reasonCode, Object.keys(REASON_CODES), { label: 'Reason' })
  const note = text(p.note, { label: 'Reason details', max: 300 })
  if (mode !== 'set' && qty <= 0) throw validationError('Quantity must be more than zero.')

  return db.transaction(() => {
    const prod = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(productId)
    if (!prod) throw notFound('Product not found.')
    const container = prod.tracking_type === 'container'
    let state = 'available'
    if (container) state = oneOf(p.state, ['available', 'in_use'], { label: 'Which stock (Available or In Use)' })
    else if (p.state !== undefined && p.state !== 'available') throw validationError(`${prod.name} has no In Use stock.`)
    if (container && reasonCode === 'salon_use') {
      throw validationError(`${prod.name} is used up with Mark as Empty, not with a stock adjustment.`)
    }
    if (state === 'in_use' && reasonCode === 'returned_to_supplier') throw validationError('Opened stock cannot be returned to the supplier.')
    assertWholeUnits(prod, qty)

    const current = state === 'in_use' ? prod.in_use_milli : prod.stock_qty_milli - prod.in_use_milli
    const change = mode === 'add' ? qty : mode === 'remove' ? -qty : qty - current
    const label = container ? (state === 'in_use' ? 'In Use' : 'Available') : 'stock'
    if (change === 0) throw validationError(`The ${label} quantity is already ${formatQuantity(qty)} ${prod.unit}.`)
    if (current + change < 0) {
      throw new AppError('CONFLICT', `Not enough ${container ? `${label} ` : ''}stock of ${prod.name}: only ${formatQuantity(current)} ${prod.unit}.`)
    }
    const reason = `${REASON_CODES[reasonCode]}${container ? ` (${label})` : ''}: ${note}`
    const m = recordMovement(db, {
      productId, changeMilli: change, inUseChangeMilli: state === 'in_use' ? change : 0, type: 'adjustment', reason, reasonCode, actor
    })
    const result = stateChange(m)
    audit(db, actor, 'stock.adjust', {
      entityType: 'product',
      entityId: productId,
      details: { product: prod.name, state, mode, changeMilli: change, ...result, reasonCode, note }
    })
    return { movementId: m.id, ...result }
  })()
}

// ---------------------------------------------------------------- everyday use

/**
 * The simple staff actions. None of them needs a reason; each writes one permanent movement.
 *   open   container: Available -> In Use. Total unchanged; no cost (an internal transfer).
 *   empty  container: In Use -> gone. Cost of service supplies at weighted average cost.
 *   used   pieces / measured: stock used in the salon. Cost of service supplies.
 */
export const USE_ACTIONS = {
  open: { types: ['container'], movement: 'open', reason: 'Moved to In Use', audit: 'stock.open' },
  empty: { types: ['container'], movement: 'empty', reason: 'Marked as empty', audit: 'stock.empty' },
  used: { types: ['pieces', 'measured'], movement: 'service_usage', reason: 'Used in salon', audit: 'stock.used' }
}

export function useStock(db, actor, payload) {
  const p = fields(payload, ['productId', 'action', 'quantity', 'note'])
  const productId = validId(p.productId, { label: 'Product' })
  const action = oneOf(p.action, Object.keys(USE_ACTIONS), { label: 'Action' })
  const qty = parseQuantity(p.quantity, { label: 'Quantity' })
  if (qty <= 0) throw validationError('Quantity must be more than zero.')
  const note = text(p.note, { label: 'Note', max: 300, optional: true })
  const spec = USE_ACTIONS[action]

  return db.transaction(() => {
    const prod = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(productId)
    if (!prod) throw notFound('Product not found.')
    if (!spec.types.includes(prod.tracking_type)) {
      const what = { open: 'moved to In Use', empty: 'marked as empty', used: 'recorded as used this way' }[action]
      throw validationError(`${prod.name} cannot be ${what}${prod.tracking_type === 'container' ? ' — use Move to In Use and Mark as Empty' : ''}.`)
    }
    assertWholeUnits(prod, qty)
    const change = action === 'open' ? 0 : -qty
    const inUseChange = action === 'open' ? qty : action === 'empty' ? -qty : 0
    const m = recordMovement(db, {
      productId, changeMilli: change, inUseChangeMilli: inUseChange, type: spec.movement,
      reason: note ? `${spec.reason}: ${note}` : spec.reason, actor
    })
    const result = stateChange(m)
    audit(db, actor, spec.audit, { entityType: 'product', entityId: productId, details: { product: prod.name, quantityMilli: qty, ...result, note } })
    return { movementId: m.id, action, quantityMilli: qty, ...result }
  })()
}

/**
 * How much of each product was emptied / used up — this month (Pakistan time) and all time.
 * Quantities only. Containers count 'empty' movements; pieces and measured count 'service_usage'
 * and 'salon use' adjustments (the same consumption, recorded through Adjust Stock).
 * @returns {Map<number, { monthMilli: number, allTimeMilli: number }>}
 */
export function usageCounts(db, productId = null) {
  const monthStartIso = localDayStartIso(monthStart(localDate()))
  const rows = db
    .prepare(
      `SELECT product_id, SUM(-qty_change_milli) AS all_time,
              SUM(CASE WHEN created_at >= ? THEN -qty_change_milli ELSE 0 END) AS month
         FROM stock_movements
        WHERE (movement_type IN ('empty', 'service_usage') OR (movement_type = 'adjustment' AND reason_code = 'salon_use'))
          AND (? IS NULL OR product_id = ?)
        GROUP BY product_id`
    )
    .all(monthStartIso, productId, productId)
  return new Map(rows.map((r) => [r.product_id, { monthMilli: r.month, allTimeMilli: r.all_time }]))
}

// ---------------------------------------------------------------- history

/**
 * Stock movement history (quantities only — no costs). Filters are optional.
 * @returns {{ rows, count }}
 */
export function listMovements(db, payload) {
  const p = fields(payload, ['productId', 'type', 'userId', 'from', 'to', 'limit', 'offset'])
  const where = []
  const params = []
  const productId = validId(p.productId, { label: 'Product', optional: true })
  if (productId) (where.push('m.product_id = ?'), params.push(productId))
  if (p.type) {
    oneOf(p.type, ['purchase', 'adjustment', 'sale', 'sale_reversal', 'service_usage', 'open', 'empty'], { label: 'Type' })
    where.push('m.movement_type = ?')
    params.push(p.type)
  }
  const userId = validId(p.userId, { label: 'User', optional: true })
  if (userId) (where.push('m.performed_by = ?'), params.push(userId))
  for (const [key, op] of [['from', '>='], ['to', '<']]) {
    if (p[key]) {
      if (typeof p[key] !== 'string' || !DATE_RE.test(p[key])) throw validationError('Invalid date filter.')
      where.push(`m.created_at ${op} ?`)
      params.push(p[key])
    }
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(p.limit) || 100, 1), 500)
  const offset = Math.max(Number(p.offset) || 0, 0)
  const count = db.prepare(`SELECT COUNT(*) AS n FROM stock_movements m ${whereSql}`).get(...params).n
  const rows = db
    .prepare(
      `SELECT m.*, pr.name AS product_name, pr.unit, pr.tracking_type, u.display_name AS user_name,
              pi.purchase_id AS receipt_id, sp.supplier_name, bl.bill_id AS sale_id
         FROM stock_movements m
         JOIN products pr ON pr.id = m.product_id
         LEFT JOIN users u ON u.id = m.performed_by
         LEFT JOIN stock_purchase_items pi ON pi.id = m.purchase_item_id
         LEFT JOIN stock_purchases sp ON sp.id = pi.purchase_id
         LEFT JOIN bill_lines bl ON bl.id = m.bill_line_id
         ${whereSql} ORDER BY m.id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset)
    .map((r) => ({
      id: r.id,
      at: r.created_at,
      productId: r.product_id,
      productName: r.product_name,
      unit: r.unit,
      type: r.movement_type,
      trackingType: r.tracking_type,
      changeMilli: r.qty_change_milli,
      beforeMilli: r.qty_before_milli,
      afterMilli: r.qty_after_milli,
      inUseChangeMilli: r.in_use_change_milli,
      inUseBeforeMilli: r.in_use_before_milli,
      inUseAfterMilli: r.in_use_after_milli,
      availableBeforeMilli: r.qty_before_milli - r.in_use_before_milli,
      availableAfterMilli: r.qty_after_milli - r.in_use_after_milli,
      reason: r.reason,
      reasonCode: r.reason_code,
      user: r.user_name,
      reference: r.receipt_id ? { kind: 'receipt', id: r.receipt_id, supplier: r.supplier_name } : r.sale_id ? { kind: 'sale', id: r.sale_id } : null
    }))
  return { rows, count }
}

/** Users who have performed stock movements (for the history filter). */
export function movementUsers(db) {
  return db
    .prepare('SELECT DISTINCT u.id, u.display_name AS name FROM stock_movements m JOIN users u ON u.id = m.performed_by ORDER BY u.display_name COLLATE NOCASE')
    .all()
}

// ---------------------------------------------------------------- receipts & costs (Super Admin)

export function listReceipts(db, payload) {
  const p = fields(payload, ['costsPending', 'limit', 'offset'])
  const pending = p.costsPending === true
  const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200)
  const offset = Math.max(Number(p.offset) || 0, 0)
  const where = pending ? 'WHERE EXISTS (SELECT 1 FROM stock_purchase_items i WHERE i.purchase_id = sp.id AND i.line_cost_minor IS NULL)' : ''
  const count = db.prepare(`SELECT COUNT(*) AS n FROM stock_purchases sp ${where}`).get().n
  const receipts = db
    .prepare(
      `SELECT sp.*, u.display_name AS received_by FROM stock_purchases sp LEFT JOIN users u ON u.id = sp.created_by
        ${where} ORDER BY sp.id DESC LIMIT ? OFFSET ?`
    )
    .all(limit, offset)
  const itemsStmt = db.prepare(
    `SELECT i.*, p.name AS product_name, p.unit FROM stock_purchase_items i JOIN products p ON p.id = i.product_id WHERE i.purchase_id = ? ORDER BY i.id`
  )
  const rows = receipts.map((r) => {
    const items = itemsStmt.all(r.id).map((i) => ({
      id: i.id,
      productId: i.product_id,
      productName: i.product_name,
      unit: i.unit,
      quantityMilli: i.quantity_milli,
      lineCostMinor: i.line_cost_minor
    }))
    return {
      id: r.id,
      receivedAt: r.purchased_at,
      receivedBy: r.received_by,
      supplierName: r.supplier_name,
      invoiceRef: r.invoice_ref,
      notes: r.notes,
      items,
      costsPending: items.some((i) => i.lineCostMinor === null),
      totalCostMinor: items.reduce((s, i) => s + (i.lineCostMinor ?? 0), 0)
    }
  })
  return { rows, count }
}

/** Enter or correct purchase costs on a receipt (Super Admin). Quantities are never changed here. */
export function setReceiptCosts(db, actor, payload) {
  const p = fields(payload, ['receiptId', 'items'])
  const receiptId = validId(p.receiptId, { label: 'Receipt' })
  if (!Array.isArray(p.items) || !p.items.length) throw validationError('Enter at least one cost.')
  const items = p.items.map((raw, i) => {
    const it = fields(raw, ['itemId', 'lineCost'])
    return { itemId: validId(it.itemId, { label: `Line ${i + 1}` }), lineCostMinor: parseMoney(it.lineCost, { label: `Cost on line ${i + 1}` }) }
  })
  db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM stock_purchases WHERE id = ?').get(receiptId)) throw notFound('Receipt not found.')
    const now = nowIso()
    const changes = []
    for (const it of items) {
      const row = db.prepare('SELECT * FROM stock_purchase_items WHERE id = ? AND purchase_id = ?').get(it.itemId, receiptId)
      if (!row) throw validationError('A line does not belong to this receipt.')
      if (row.line_cost_minor === it.lineCostMinor) continue
      db.prepare('UPDATE stock_purchase_items SET line_cost_minor = ?, cost_entered_by = ?, cost_entered_at = ? WHERE id = ?').run(it.lineCostMinor, actor.id, now, row.id)
      // Keep the product's unit cost in line with its most recent costed receipt.
      const latest = db
        .prepare('SELECT id FROM stock_purchase_items WHERE product_id = ? AND line_cost_minor IS NOT NULL ORDER BY purchase_id DESC, id DESC LIMIT 1')
        .get(row.product_id)
      if (latest?.id === row.id) {
        db.prepare('UPDATE products SET default_cost_minor = ?, updated_at = ? WHERE id = ?').run(unitCostFrom(it.lineCostMinor, row.quantity_milli), now, row.product_id)
      }
      changes.push({ itemId: row.id, productId: row.product_id, beforeMinor: row.line_cost_minor, afterMinor: it.lineCostMinor })
    }
    if (!changes.length) throw validationError('No costs were changed.')
    audit(db, actor, 'stock.receipt_costs', { entityType: 'stock_receipt', entityId: receiptId, details: { changes } })
  })()
  return listReceipts(db, { limit: 200 }).rows.find((r) => r.id === receiptId) ?? null
}
