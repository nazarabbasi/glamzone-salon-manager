/**
 * Payment collection (checkout), voids and corrections.
 *
 * Model
 *   payment_receipts  one row per collection: receipt number, customer, who, when, cash
 *                     received and change. One collection can pay several open bills of ONE
 *                     customer and use several methods (split payment).
 *   payments          one row per bill x method share of a collection.
 *
 * Rules
 *   - Partial payments are allowed; overpayment never (also enforced by a database trigger).
 *     There are no customer advances or credit balances.
 *   - A partial amount is applied to the oldest selected bill first.
 *   - Paid / partial / unpaid is always derived from the amounts, never typed in.
 *   - Collections are permanent. Only the Super Admin can void one (with a reason) or correct
 *     it, which voids the original and records a new collection that points at it.
 *
 * Privacy
 *   Admin may see ONLY the amount due for the bills selected in the checkout in progress
 *   (quote) and the outcome of the collection they just made. Every amount shown to a user
 *   without finance access is recorded in the audit log. Lists of open bills carry no amounts
 *   for Admin, and fully paid bills are never listed, so there is no history to browse.
 */
import { conflict, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, oneOf } from '../lib/validate.js'
import { parseMoney } from '../lib/decimal.js'
import { escapeLike, nameKey, phoneSearchVariants } from '../lib/normalize.js'
import { periodBounds } from '../lib/localTime.js'
import { audit } from './audit.js'
import { derivePaymentStatus, paidAmount } from './billing.js'
import { getSetting } from './settings.js'

const nowIso = () => new Date().toISOString()
export const METHODS = ['cash', 'card', 'online']
export const MAX_BILLS_PER_COLLECTION = 50

function nextReceiptNo(db) {
  const { n } = db
    .prepare("UPDATE sequences SET next_value = next_value + 1 WHERE name = 'receipt_no' RETURNING next_value - 1 AS n")
    .get()
  return `${getSetting(db, 'receipt_prefix', 'RC')}-${String(n).padStart(6, '0')}`
}

/** Re-derive and store a bill's payment status from its valid payments. */
export function refreshPaymentStatus(db, billId) {
  const b = db.prepare('SELECT total_minor FROM bills WHERE id = ?').get(billId)
  const status = derivePaymentStatus(paidAmount(db, billId), b.total_minor)
  db.prepare('UPDATE bills SET payment_status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), billId)
  return status
}

export const outstandingOf = (db, bill) => bill.total_minor - paidAmount(db, bill.id)

// ---------------------------------------------------------------- open bills

const itemNames = (db, billId) =>
  db.prepare('SELECT description FROM bill_lines WHERE bill_id = ? ORDER BY id').all(billId).map((r) => r.description)

/**
 * Open (unpaid / partly paid, not void) bills for a customer, or open walk-in sales.
 * Admin: no amounts. Super Admin: total, paid, due.
 */
export function listOpenBills(db, payload, { withFinancials }) {
  const p = fields(payload, ['customerId', 'walkIn'])
  const customerId = validId(p.customerId, { label: 'Customer', optional: true })
  if (!customerId && p.walkIn !== true) throw validationError('Choose a customer or walk-in sales.')
  const where = customerId ? 'b.customer_id = ?' : 'b.customer_id IS NULL'
  const rows = db
    .prepare(
      `SELECT b.*, c.full_name AS customer_name FROM bills b LEFT JOIN customers c ON c.id = b.customer_id
        WHERE ${where} AND b.is_void = 0 AND b.payment_status <> 'paid'
        ORDER BY b.bill_at, b.id LIMIT 200`
    )
    .all(...(customerId ? [customerId] : []))
  return rows.map((b) => {
    const doc = {
      id: b.id,
      docNo: b.bill_no,
      kind: b.visit_id ? 'visit' : 'retail',
      visitId: b.visit_id,
      linkedVisitId: b.linked_visit_id ?? null, // products bought during that visit
      at: b.bill_at,
      items: itemNames(db, b.id),
      status: b.payment_status,
      customerId: b.customer_id,
      customerName: b.customer_name
    }
    if (withFinancials) {
      const paid = paidAmount(db, b.id)
      Object.assign(doc, { totalMinor: b.total_minor, paidMinor: paid, dueMinor: b.total_minor - paid, discountMinor: b.discount_minor })
    }
    return doc
  })
}

/**
 * Every outstanding bill (unpaid or partly paid, not void, something still due), one entry per
 * bill, oldest first — for the Dashboard's "Outstanding payments" section.
 *
 * Each entry: customer, visit/sale date, services and products on the bill, Unpaid / Partly paid.
 * Amounts (bill total, paid so far, balance, and the grand total outstanding) are included ONLY
 * with `withFinancials` (finance.view). Admin gets the same list without any amount — the amount
 * to collect is shown to Admin only by checkout:quote once a bill is opened for payment (audited).
 */
export function outstandingBills(db, { withFinancials }) {
  const rows = db
    .prepare(
      `SELECT b.id, b.bill_no, b.bill_at, b.visit_id, b.linked_visit_id, b.customer_id, b.total_minor, b.subtotal_minor, b.discount_minor,
              COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.bill_id = b.id AND p.is_void = 0), 0) AS paid,
              c.full_name AS customer_name, c.phone, c.deleted_at
         FROM bills b LEFT JOIN customers c ON c.id = b.customer_id
        WHERE b.is_void = 0 AND b.payment_status <> 'paid'
        ORDER BY b.bill_at, b.id`
    )
    .all()
  const lineStmt = db.prepare(
    `SELECT bl.line_type, bl.description, bl.quantity_milli, p.unit, p.tracking_type
       FROM bill_lines bl LEFT JOIN products p ON p.id = bl.product_id WHERE bl.bill_id = ? ORDER BY bl.id`
  )
  const entries = []
  let dueTotal = 0
  for (const r of rows) {
    const due = r.total_minor - r.paid
    if (due <= 0) continue // a fully paid bill is never listed, whatever its stored status says
    const lines = lineStmt.all(r.id)
    // Key names follow listOpenBills (id / docNo): Admin responses carry no money-like fields at all.
    const entry = {
      id: r.id,
      docNo: r.bill_no,
      kind: r.visit_id ? 'visit' : 'retail',
      visitId: r.visit_id,
      linkedVisitId: r.linked_visit_id ?? null,
      at: r.bill_at,
      customerId: r.customer_id,
      customerName: r.customer_id ? r.customer_name : null,
      phone: r.phone ?? null,
      customerDeleted: !!r.deleted_at,
      services: lines.filter((l) => l.line_type === 'service').map((l) => l.description),
      products: lines
        .filter((l) => l.line_type !== 'service')
        .map((l) => ({ name: l.description, quantityMilli: l.quantity_milli, unit: l.unit, measured: l.tracking_type === 'measured' })),
      // Derived from the amounts, never typed in: any valid payment => partly paid.
      status: r.paid > 0 ? 'partial' : 'unpaid'
    }
    if (withFinancials) Object.assign(entry, { totalMinor: r.total_minor, paidMinor: r.paid, dueMinor: due, discountMinor: r.discount_minor })
    dueTotal += due
    entries.push(entry)
  }
  const result = {
    entries,
    counts: { open: entries.length, customers: new Set(entries.map((b) => b.customerId ?? 'walk-in')).size }
  }
  if (withFinancials) result.totalDueMinor = dueTotal
  return result
}

/** Number of open bills (an operational counter — no amounts). */
export const openBillCount = (db) =>
  db.prepare("SELECT COUNT(*) AS n FROM bills WHERE is_void = 0 AND payment_status <> 'paid'").get().n

/**
 * Validate a selection of bills for one checkout. Messages never contain amounts.
 * @returns bills ordered oldest first
 */
function resolveBills(db, rawIds) {
  if (!Array.isArray(rawIds) || rawIds.length === 0) throw validationError('Select at least one bill.')
  if (rawIds.length > MAX_BILLS_PER_COLLECTION) throw validationError(`Select at most ${MAX_BILLS_PER_COLLECTION} bills.`)
  const ids = rawIds.map((v, i) => validId(v, { label: `Bill ${i + 1}` }))
  if (new Set(ids).size !== ids.length) throw validationError('A bill was selected twice.')
  const bills = ids.map((id) => {
    const b = db.prepare('SELECT * FROM bills WHERE id = ?').get(id)
    if (!b) throw notFound('One of the selected bills does not exist.')
    if (b.is_void) throw conflict(`${b.bill_no} has been cancelled and cannot be paid.`)
    if (b.payment_status === 'paid' || outstandingOf(db, b) <= 0) throw conflict(`${b.bill_no} is already fully paid.`)
    return b
  })
  const customers = new Set(bills.map((b) => b.customer_id))
  if (customers.size > 1) throw validationError('All selected bills must belong to the same customer.')
  if (bills[0].customer_id === null && bills.length > 1) throw validationError('Walk-in sales are paid one at a time.')
  return bills.sort((a, b) => (a.bill_at < b.bill_at ? -1 : a.bill_at > b.bill_at ? 1 : a.id - b.id))
}

/**
 * Amount due for the bills selected in the checkout in progress. For users without finance
 * access this is the ONLY amount they can obtain, and each request is audited.
 */
export function quote(db, actor, payload, { withFinancials }) {
  const p = fields(payload, ['billIds'])
  const bills = resolveBills(db, p.billIds)
  const amountDueMinor = bills.reduce((s, b) => s + outstandingOf(db, b), 0)
  if (!withFinancials) {
    audit(db, actor, 'checkout.amount_viewed', {
      entityType: 'bill',
      entityId: bills.map((b) => b.id).join(','),
      details: { bills: bills.map((b) => b.bill_no) }
    })
  }
  return { amountDueMinor }
}

// ---------------------------------------------------------------- collecting

function parseTenders(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw validationError('Enter at least one payment amount.')
  if (raw.length > METHODS.length) throw validationError('Each payment method can be used once per collection.')
  const tenders = raw.map((t, i) => {
    const x = fields(t, ['method', 'amount', 'reference'])
    const method = oneOf(x.method, METHODS, { label: 'Payment method' })
    const amountMinor = parseMoney(x.amount, { label: `${method[0].toUpperCase()}${method.slice(1)} amount` })
    if (amountMinor <= 0) throw validationError(`The ${method} amount must be more than zero.`)
    const reference = text(x.reference, { label: 'Reference', max: 80, optional: true })
    if (method === 'cash' && reference) throw validationError('Cash payments do not take a reference.')
    return { method, amountMinor, reference, order: i }
  })
  if (new Set(tenders.map((t) => t.method)).size !== tenders.length) {
    throw validationError('Each payment method can be used once per collection.')
  }
  return tenders
}

/**
 * Record a collection. Runs inside the caller's transaction when given `replacesReceiptId`.
 * @returns {{ receiptId, receiptNo, collectedMinor, remainingMinor, changeMinor, documents }}
 */
function collectTx(db, actor, p, { replaces = null } = {}) {
  const tenders = parseTenders(p.tenders)
  const notes = text(p.notes, { label: 'Notes', max: 500, optional: true })
  const cash = tenders.find((t) => t.method === 'cash')
  let cashReceivedMinor = null
  if (p.cashReceived !== undefined && p.cashReceived !== null && p.cashReceived !== '') {
    if (!cash) throw validationError('Cash received can only be entered with a cash payment.')
    cashReceivedMinor = parseMoney(p.cashReceived, { label: 'Cash received' })
    if (cashReceivedMinor < cash.amountMinor) throw validationError('Cash received is less than the cash amount being paid.')
  }

  const bills = resolveBills(db, p.billIds)
  if (replaces && bills[0].customer_id !== replaces.customer_id) {
    throw validationError('A corrected collection must be for the same customer. Void it and record a new collection instead.')
  }
  const dueMinor = bills.reduce((s, b) => s + outstandingOf(db, b), 0)
  const collectedMinor = tenders.reduce((s, t) => s + t.amountMinor, 0)
  if (collectedMinor > dueMinor) {
    throw conflict('The amount entered is more than the amount due. Overpayments and advances are not accepted.')
  }

  const now = nowIso()
  const receiptNo = nextReceiptNo(db)
  const changeMinor = cashReceivedMinor === null ? 0 : cashReceivedMinor - cash.amountMinor
  const receiptId = db
    .prepare(
      `INSERT INTO payment_receipts (receipt_no, customer_id, received_at, received_by, amount_minor, cash_received_minor,
                                     change_minor, notes, replaces_receipt_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(receiptNo, bills[0].customer_id, now, actor.id, collectedMinor, cashReceivedMinor, changeMinor, notes, replaces?.id ?? null)
    .lastInsertRowid

  // Allocate: oldest bill first; tenders in the order entered.
  const ins = db.prepare(
    `INSERT INTO payments (bill_id, method, amount_minor, received_at, received_by, reference, receipt_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const left = tenders.map((t) => ({ ...t, left: t.amountMinor }))
  const applied = []
  let ti = 0
  for (const b of bills) {
    let need = outstandingOf(db, b)
    let appliedHere = 0
    while (need > 0 && ti < left.length) {
      const t = left[ti]
      const take = Math.min(need, t.left)
      ins.run(b.id, t.method, take, now, actor.id, t.reference, receiptId)
      t.left -= take
      need -= take
      appliedHere += take
      if (t.left === 0) ti++
    }
    if (appliedHere > 0) applied.push({ bill: b, appliedMinor: appliedHere })
  }
  const documents = bills.map((b) => ({ docNo: b.bill_no, status: refreshPaymentStatus(db, b.id) }))

  audit(db, actor, replaces ? 'payment.correct' : 'payment.collect', {
    entityType: 'payment_receipt',
    entityId: receiptId,
    details: {
      receiptNo,
      replaces: replaces ? replaces.receipt_no : undefined,
      customerId: bills[0].customer_id,
      bills: applied.map((a) => ({ billNo: a.bill.bill_no, appliedMinor: a.appliedMinor })),
      tenders: tenders.map((t) => ({ method: t.method, amountMinor: t.amountMinor, reference: t.reference })),
      cashReceivedMinor,
      changeMinor
    }
  })
  return { receiptId, receiptNo, collectedMinor, remainingMinor: dueMinor - collectedMinor, changeMinor, documents }
}

export function collect(db, actor, payload) {
  const p = fields(payload, ['billIds', 'tenders', 'cashReceived', 'notes'])
  return db.transaction(() => collectTx(db, actor, p))()
}

// ---------------------------------------------------------------- void / correct (Super Admin)

function voidTx(db, actor, receipt, reason) {
  if (receipt.is_void) throw conflict('This collection is already void.')
  const now = nowIso()
  db.prepare('UPDATE payment_receipts SET is_void = 1, voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?').run(now, actor.id, reason, receipt.id)
  db.prepare('UPDATE payments SET is_void = 1, voided_at = ?, voided_by = ?, void_reason = ? WHERE receipt_id = ? AND is_void = 0').run(
    now, actor.id, reason, receipt.id
  )
  const billIds = db.prepare('SELECT DISTINCT bill_id FROM payments WHERE receipt_id = ?').all(receipt.id).map((r) => r.bill_id)
  for (const id of billIds) refreshPaymentStatus(db, id)
  return billIds
}

const loadReceipt = (db, id) => {
  const r = db.prepare('SELECT * FROM payment_receipts WHERE id = ?').get(id)
  if (!r) throw notFound('Collection not found.')
  return r
}

export function voidReceipt(db, actor, payload) {
  const p = fields(payload, ['id', 'reason'])
  const id = validId(p.id, { label: 'Collection' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  db.transaction(() => {
    const r = loadReceipt(db, id)
    const billIds = voidTx(db, actor, r, reason)
    audit(db, actor, 'payment.void', {
      entityType: 'payment_receipt',
      entityId: id,
      details: { receiptNo: r.receipt_no, amountMinor: r.amount_minor, reason, bills: billIds }
    })
  })()
  return getReceipt(db, id)
}

/** Void a collection and record the corrected one in the same transaction. */
export function correctReceipt(db, actor, payload) {
  const p = fields(payload, ['id', 'reason', 'billIds', 'tenders', 'cashReceived', 'notes'])
  const id = validId(p.id, { label: 'Collection' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  const result = db.transaction(() => {
    const r = loadReceipt(db, id)
    voidTx(db, actor, r, `Corrected: ${reason}`)
    audit(db, actor, 'payment.void', {
      entityType: 'payment_receipt',
      entityId: id,
      details: { receiptNo: r.receipt_no, amountMinor: r.amount_minor, reason: `Corrected: ${reason}` }
    })
    return collectTx(db, actor, p, { replaces: r })
  })()
  return getReceipt(db, result.receiptId)
}

// ---------------------------------------------------------------- reading (Super Admin)

const RECEIPT_SELECT = `
  SELECT r.*, c.full_name AS customer_name, u.display_name AS received_by_name, vu.display_name AS voided_by_name,
         orig.receipt_no AS replaces_receipt_no,
         (SELECT x.receipt_no FROM payment_receipts x WHERE x.replaces_receipt_id = r.id) AS replaced_by_receipt_no
    FROM payment_receipts r
    LEFT JOIN customers c ON c.id = r.customer_id
    LEFT JOIN users u ON u.id = r.received_by
    LEFT JOIN users vu ON vu.id = r.voided_by
    LEFT JOIN payment_receipts orig ON orig.id = r.replaces_receipt_id`

function toReceipt(db, r) {
  const lines = db
    .prepare(
      `SELECT p.*, b.bill_no, b.visit_id FROM payments p JOIN bills b ON b.id = p.bill_id WHERE p.receipt_id = ? ORDER BY p.id`
    )
    .all(r.id)
  const methods = {}
  for (const l of lines) methods[l.method] = (methods[l.method] ?? 0) + l.amount_minor
  return {
    id: r.id,
    receiptNo: r.receipt_no,
    receivedAt: r.received_at,
    receivedBy: r.received_by_name,
    customerId: r.customer_id,
    customerName: r.customer_name,
    amountMinor: r.amount_minor,
    cashReceivedMinor: r.cash_received_minor,
    changeMinor: r.change_minor,
    notes: r.notes,
    methods: METHODS.filter((m) => methods[m]).map((m) => ({ method: m, amountMinor: methods[m] })),
    allocations: lines.map((l) => ({
      billId: l.bill_id,
      billNo: l.bill_no,
      kind: l.visit_id ? 'visit' : 'retail',
      method: l.method,
      reference: l.reference,
      amountMinor: l.amount_minor
    })),
    isVoid: r.is_void === 1,
    voidReason: r.void_reason,
    voidedBy: r.voided_by_name,
    voidedAt: r.voided_at,
    replacesReceiptNo: r.replaces_receipt_no,
    replacedByReceiptNo: r.replaced_by_receipt_no
  }
}

export function getReceipt(db, id) {
  const r = db.prepare(`${RECEIPT_SELECT} WHERE r.id = ?`).get(id)
  if (!r) throw notFound('Collection not found.')
  return toReceipt(db, r)
}

/** Collection history with filters. Dates are Pakistan local dates (inclusive). */
export function listReceipts(db, payload) {
  const p = fields(payload, ['from', 'to', 'method', 'customerId', 'status', 'query', 'limit', 'offset'])
  const where = []
  const params = []
  if (p.from || p.to) {
    const b = periodBounds(p.from, p.to)
    where.push('r.received_at >= ? AND r.received_at < ?')
    params.push(b.startIso, b.endIso)
  }
  if (p.method) {
    oneOf(p.method, METHODS, { label: 'Method' })
    where.push('EXISTS (SELECT 1 FROM payments x WHERE x.receipt_id = r.id AND x.method = ?)')
    params.push(p.method)
  }
  const customerId = validId(p.customerId, { label: 'Customer', optional: true })
  if (customerId) (where.push('r.customer_id = ?'), params.push(customerId))
  const status = p.status ?? 'all'
  oneOf(status, ['all', 'valid', 'void'], { label: 'Status' })
  if (status !== 'all') where.push(status === 'void' ? 'r.is_void = 1' : 'r.is_void = 0')
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : ''
  if (q) {
    const parts = [`r.receipt_no LIKE ? ESCAPE '\\'`, `c.full_name LIKE ? ESCAPE '\\'`,
      `EXISTS (SELECT 1 FROM payments x JOIN bills xb ON xb.id = x.bill_id WHERE x.receipt_id = r.id AND xb.bill_no LIKE ? ESCAPE '\\')`]
    params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`, `%${escapeLike(q)}%`)
    const nk = nameKey(q)
    if (nk) (parts.push(`c.name_key LIKE ? ESCAPE '\\'`), params.push(`%${escapeLike(nk)}%`))
    for (const d of phoneSearchVariants(q)) (parts.push(`c.phone_digits LIKE ? ESCAPE '\\'`), params.push(`%${escapeLike(d)}%`))
    where.push(`(${parts.join(' OR ')})`)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200)
  const offset = Math.max(Number(p.offset) || 0, 0)
  const count = db.prepare(`SELECT COUNT(*) AS n FROM payment_receipts r LEFT JOIN customers c ON c.id = r.customer_id ${whereSql}`).get(...params).n
  const totals = db
    .prepare(`SELECT COALESCE(SUM(CASE WHEN r.is_void = 0 THEN r.amount_minor END), 0) AS s FROM payment_receipts r LEFT JOIN customers c ON c.id = r.customer_id ${whereSql}`)
    .get(...params).s
  const rows = db
    .prepare(`${RECEIPT_SELECT} ${whereSql} ORDER BY r.received_at DESC, r.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map((r) => toReceipt(db, r))
  return { rows, count, validAmountMinor: totals }
}

/** Full bill with lines, payments and discount history (Super Admin). */
export function getBill(db, billId) {
  const b = db
    .prepare(
      `SELECT b.*, c.full_name AS customer_name, u.display_name AS created_by_name, vu.display_name AS voided_by_name
         FROM bills b LEFT JOIN customers c ON c.id = b.customer_id
         LEFT JOIN users u ON u.id = b.created_by LEFT JOIN users vu ON vu.id = b.voided_by
        WHERE b.id = ?`
    )
    .get(billId)
  if (!b) throw notFound('Bill not found.')
  const lines = db
    .prepare(
      `SELECT bl.*, s.full_name AS staff_name FROM bill_lines bl LEFT JOIN staff s ON s.id = bl.staff_id WHERE bl.bill_id = ? ORDER BY bl.id`
    )
    .all(billId)
    .map((l) => ({
      description: l.description,
      type: l.line_type,
      staffName: l.staff_name,
      quantityMilli: l.quantity_milli,
      unitPriceMinor: l.unit_price_minor,
      lineTotalMinor: l.line_total_minor
    }))
  const payments = db
    .prepare(
      `SELECT p.*, r.receipt_no, u.display_name AS received_by_name FROM payments p
         JOIN payment_receipts r ON r.id = p.receipt_id LEFT JOIN users u ON u.id = p.received_by
        WHERE p.bill_id = ? ORDER BY p.id`
    )
    .all(billId)
    .map((p) => ({
      receiptId: p.receipt_id,
      receiptNo: p.receipt_no,
      method: p.method,
      amountMinor: p.amount_minor,
      reference: p.reference,
      receivedAt: p.received_at,
      receivedBy: p.received_by_name,
      isVoid: p.is_void === 1,
      voidReason: p.void_reason
    }))
  const discounts = db
    .prepare(
      `SELECT d.*, u.display_name AS changed_by_name FROM bill_discounts d LEFT JOIN users u ON u.id = d.changed_by
        WHERE d.bill_id = ? ORDER BY d.id`
    )
    .all(billId)
    .map((d) => ({
      before: { type: d.before_type, value: d.before_value, amountMinor: d.before_minor },
      after: { type: d.after_type, value: d.after_value, amountMinor: d.after_minor },
      reason: d.reason,
      changedBy: d.changed_by_name,
      changedAt: d.changed_at
    }))
  const paid = paidAmount(db, billId)
  return {
    id: b.id,
    billNo: b.bill_no,
    kind: b.visit_id ? 'visit' : 'retail',
    visitId: b.visit_id,
    linkedVisitId: b.linked_visit_id ?? null,
    customerId: b.customer_id,
    customerName: b.customer_name,
    billAt: b.bill_at,
    createdBy: b.created_by_name,
    subtotalMinor: b.subtotal_minor,
    discountType: b.discount_type,
    discountValue: b.discount_value,
    discountMinor: b.discount_minor,
    discountReason: b.discount_reason,
    taxRateBp: b.tax_rate_bp,
    taxMinor: b.tax_minor,
    totalMinor: b.total_minor,
    paidMinor: paid,
    dueMinor: b.is_void ? 0 : b.total_minor - paid,
    paymentStatus: b.payment_status,
    isVoid: b.is_void === 1,
    voidReason: b.void_reason,
    voidedBy: b.voided_by_name,
    notes: b.notes,
    lines,
    payments,
    discounts
  }
}

/** Customers with unpaid balances, oldest first, with ageing (Super Admin). */
export function outstanding(db, { now = Date.now() } = {}) {
  const rows = db
    .prepare(
      `SELECT b.id, b.customer_id, b.bill_at, b.total_minor,
              COALESCE((SELECT SUM(amount_minor) FROM payments p WHERE p.bill_id = b.id AND p.is_void = 0), 0) AS paid,
              c.full_name, c.phone, c.deleted_at
         FROM bills b LEFT JOIN customers c ON c.id = b.customer_id
        WHERE b.is_void = 0 AND b.payment_status <> 'paid'`
    )
    .all()
  const groups = new Map()
  const totals = { dueMinor: 0, d0_7: 0, d8_30: 0, d31: 0, bills: 0 }
  for (const r of rows) {
    const due = r.total_minor - r.paid
    if (due <= 0) continue
    const key = r.customer_id ?? 'walk-in'
    let g = groups.get(key)
    if (!g) {
      g = {
        customerId: r.customer_id,
        customerName: r.customer_id ? r.full_name : 'Walk-in sales',
        phone: r.phone ?? null,
        customerDeleted: !!r.deleted_at,
        billCount: 0,
        dueMinor: 0,
        oldestAt: r.bill_at,
        aging: { d0_7: 0, d8_30: 0, d31: 0 }
      }
      groups.set(key, g)
    }
    const age = Math.floor((now - Date.parse(r.bill_at)) / 864e5)
    const bucket = age <= 7 ? 'd0_7' : age <= 30 ? 'd8_30' : 'd31'
    g.billCount++
    g.dueMinor += due
    g.aging[bucket] += due
    if (r.bill_at < g.oldestAt) g.oldestAt = r.bill_at
    totals.dueMinor += due
    totals[bucket] += due
    totals.bills++
  }
  const customers = [...groups.values()].sort((a, b) => (a.oldestAt < b.oldestAt ? -1 : 1))
  return { customers, totals }
}
