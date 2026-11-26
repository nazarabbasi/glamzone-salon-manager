/**
 * Operating expenses (Super Admin only — enforced by the router).
 *
 * - Inventory purchases are NOT expenses: they are recorded through stock receipts and reach
 *   profit only when stock is sold, used or lost (see costing.js). Expense categories that
 *   look like inventory purchases are refused (here and by a database trigger).
 * - Every create / edit / delete is kept in the permanent expense_revisions table with the
 *   previous values, new values, user, time and reason, and in the audit log.
 * - Deleting needs a reason and only hides the expense; it can never be changed afterwards.
 */
import { conflict, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, bool, oneOf } from '../lib/validate.js'
import { parseMoney } from '../lib/decimal.js'
import { escapeLike } from '../lib/normalize.js'
import { assertLocalDate, localDate, periodBounds } from '../lib/localTime.js'
import { audit } from './audit.js'

const nowIso = () => new Date().toISOString()
export const EXPENSE_METHODS = ['cash', 'card', 'online', 'bank']
const INVENTORY_NAME = /inventory|stock|product.*purchase|purchase.*product/i

// ---------------------------------------------------------------- categories

export function listExpenseCategories(db, { includeInactive = false } = {}) {
  return db
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id AND e.deleted_at IS NULL) AS n
         FROM expense_categories c ${includeInactive ? '' : 'WHERE c.is_active = 1'} ORDER BY c.name COLLATE NOCASE`
    )
    .all()
    .map((c) => ({ id: c.id, name: c.name, isActive: c.is_active === 1, expenseCount: c.n }))
}

function categoryName(v) {
  const name = text(v, { label: 'Category name', max: 80 })
  if (INVENTORY_NAME.test(name)) {
    throw validationError('Inventory purchases are recorded through Receive stock, not as expenses, so they are not counted twice.')
  }
  return name
}

export function createExpenseCategory(db, actor, payload) {
  const p = fields(payload, ['name'])
  const name = categoryName(p.name)
  if (db.prepare('SELECT 1 FROM expense_categories WHERE name = ?').get(name)) throw conflict('A category with this name already exists.')
  const id = db.transaction(() => {
    const id = db.prepare('INSERT INTO expense_categories (name) VALUES (?)').run(name).lastInsertRowid
    audit(db, actor, 'expense_category.create', { entityType: 'expense_category', entityId: id, details: { name } })
    return id
  })()
  return listExpenseCategories(db, { includeInactive: true }).find((c) => c.id === id)
}

export function updateExpenseCategory(db, actor, payload) {
  const p = fields(payload, ['id', 'name', 'isActive'])
  const id = validId(p.id, { label: 'Category' })
  const name = categoryName(p.name)
  const isActive = bool(p.isActive, { label: 'Active' })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM expense_categories WHERE id = ?').get(id)
    if (!before) throw notFound('Category not found.')
    if (db.prepare('SELECT 1 FROM expense_categories WHERE name = ? AND id <> ?').get(name, id)) throw conflict('A category with this name already exists.')
    db.prepare('UPDATE expense_categories SET name = ?, is_active = ?, updated_at = ? WHERE id = ?').run(name, isActive ? 1 : 0, nowIso(), id)
    audit(db, actor, 'expense_category.update', {
      entityType: 'expense_category',
      entityId: id,
      details: { before: { name: before.name, isActive: before.is_active === 1 }, after: { name, isActive } }
    })
  })()
  return listExpenseCategories(db, { includeInactive: true }).find((c) => c.id === id)
}

// ---------------------------------------------------------------- expenses

function readExpenseInput(db, p, { existing = null } = {}) {
  const categoryId = validId(p.categoryId, { label: 'Category' })
  const cat = db.prepare('SELECT * FROM expense_categories WHERE id = ?').get(categoryId)
  if (!cat) throw validationError('Selected category does not exist.')
  // An inactive category may stay on an existing expense but cannot be chosen for a new one.
  if (!cat.is_active && existing?.category_id !== categoryId) throw validationError('Selected category is inactive.')
  const amountMinor = parseMoney(p.amount, { label: 'Amount' })
  if (amountMinor <= 0) throw validationError('Amount must be more than zero.')
  const expenseDate = assertLocalDate(p.date, 'Date')
  if (expenseDate > localDate()) throw validationError('The date cannot be in the future.')
  if (expenseDate < '2000-01-01') throw validationError('The date is not valid.')
  const paymentMethod = p.paymentMethod === undefined || p.paymentMethod === null || p.paymentMethod === ''
    ? null
    : oneOf(p.paymentMethod, EXPENSE_METHODS, { label: 'Payment method' })
  const staffId = validId(p.staffId, { label: 'Staff member', optional: true })
  if (staffId && !db.prepare('SELECT 1 FROM staff WHERE id = ?').get(staffId)) throw validationError('Selected staff member does not exist.')
  return {
    category_id: categoryId,
    amount_minor: amountMinor,
    expense_date: expenseDate,
    description: text(p.description, { label: 'Description', max: 500 }),
    payment_method: paymentMethod,
    payee: text(p.payee, { label: 'Paid to', max: 120, optional: true }),
    reference: text(p.reference, { label: 'Reference', max: 60, optional: true }),
    notes: text(p.notes, { label: 'Notes', max: 1000, optional: true }),
    staff_id: staffId
  }
}

const SNAPSHOT_KEYS = ['category_id', 'amount_minor', 'expense_date', 'description', 'payment_method', 'payee', 'reference', 'notes', 'staff_id']
const snapshot = (row) => Object.fromEntries(SNAPSHOT_KEYS.map((k) => [k, row[k] ?? null]))

function revision(db, expenseId, action, before, after, reason, actor) {
  db.prepare(
    'INSERT INTO expense_revisions (expense_id, action, before_json, after_json, reason, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(expenseId, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, reason, actor.id, nowIso())
}

const EXPENSE_SELECT = `
  SELECT e.*, c.name AS category_name, s.full_name AS staff_name, u.display_name AS created_by_name,
         du.display_name AS deleted_by_name,
         (SELECT COUNT(*) FROM expense_revisions r WHERE r.expense_id = e.id AND r.action = 'edit') AS edit_count
    FROM expenses e
    JOIN expense_categories c ON c.id = e.category_id
    LEFT JOIN staff s ON s.id = e.staff_id
    LEFT JOIN users u ON u.id = e.created_by
    LEFT JOIN users du ON du.id = e.deleted_by`

function toExpense(r) {
  return {
    id: r.id,
    categoryId: r.category_id,
    categoryName: r.category_name,
    amountMinor: r.amount_minor,
    date: r.expense_date,
    description: r.description,
    paymentMethod: r.payment_method,
    payee: r.payee,
    reference: r.reference,
    notes: r.notes,
    staffId: r.staff_id,
    staffName: r.staff_name,
    createdBy: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    editCount: r.edit_count,
    isDeleted: !!r.deleted_at,
    deletedAt: r.deleted_at,
    deletedBy: r.deleted_by_name,
    deleteReason: r.delete_reason
  }
}

export function getExpense(db, id) {
  const r = db.prepare(`${EXPENSE_SELECT} WHERE e.id = ?`).get(id)
  if (!r) throw notFound('Expense not found.')
  const names = {
    category: new Map(db.prepare('SELECT id, name FROM expense_categories').all().map((c) => [c.id, c.name])),
    staff: new Map(db.prepare('SELECT id, full_name FROM staff').all().map((s) => [s.id, s.full_name]))
  }
  const readable = (json) => {
    if (!json) return null
    const o = JSON.parse(json)
    return {
      category: names.category.get(o.category_id) ?? null,
      amountMinor: o.amount_minor,
      date: o.expense_date,
      description: o.description,
      paymentMethod: o.payment_method,
      payee: o.payee,
      reference: o.reference,
      notes: o.notes,
      staff: o.staff_id ? names.staff.get(o.staff_id) ?? null : null
    }
  }
  const history = db
    .prepare(
      `SELECT r.*, u.display_name AS by_name FROM expense_revisions r LEFT JOIN users u ON u.id = r.changed_by
        WHERE r.expense_id = ? ORDER BY r.id`
    )
    .all(id)
    .map((h) => ({ action: h.action, at: h.changed_at, by: h.by_name, reason: h.reason, before: readable(h.before_json), after: readable(h.after_json) }))
  return { ...toExpense(r), history }
}

export function listExpenses(db, payload) {
  const p = fields(payload, ['from', 'to', 'categoryId', 'query', 'includeDeleted', 'limit', 'offset'])
  const where = []
  const params = []
  if (p.from || p.to) {
    const b = periodBounds(p.from, p.to)
    where.push('e.expense_date >= ? AND e.expense_date <= ?')
    params.push(b.from, b.to)
  }
  const categoryId = validId(p.categoryId, { label: 'Category', optional: true })
  if (categoryId) (where.push('e.category_id = ?'), params.push(categoryId))
  if (p.includeDeleted !== true) where.push('e.deleted_at IS NULL')
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : ''
  if (q) {
    where.push(`(e.description LIKE ? ESCAPE '\\' OR e.payee LIKE ? ESCAPE '\\' OR e.reference LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')`)
    for (let i = 0; i < 4; i++) params.push(`%${escapeLike(q)}%`)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(p.limit) || 100, 1), 500)
  const offset = Math.max(Number(p.offset) || 0, 0)
  const agg = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN e.deleted_at IS NULL THEN e.amount_minor END), 0) AS s
         FROM expenses e JOIN expense_categories c ON c.id = e.category_id ${whereSql}`
    )
    .get(...params)
  const rows = db
    .prepare(`${EXPENSE_SELECT} ${whereSql} ORDER BY e.expense_date DESC, e.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map(toExpense)
  return { rows, count: agg.n, amountMinor: agg.s }
}

export function createExpense(db, actor, payload) {
  const p = fields(payload, ['categoryId', 'amount', 'date', 'description', 'paymentMethod', 'payee', 'reference', 'notes', 'staffId'])
  const id = db.transaction(() => {
    const e = readExpenseInput(db, p)
    const id = db
      .prepare(
        `INSERT INTO expenses (category_id, amount_minor, expense_date, description, payment_method, payee, reference, notes, staff_id, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(e.category_id, e.amount_minor, e.expense_date, e.description, e.payment_method, e.payee, e.reference, e.notes, e.staff_id, actor.id)
      .lastInsertRowid
    revision(db, id, 'create', null, snapshot(e), null, actor)
    audit(db, actor, 'expense.create', { entityType: 'expense', entityId: id, details: snapshot(e) })
    return id
  })()
  return getExpense(db, id)
}

export function updateExpense(db, actor, payload) {
  const p = fields(payload, ['id', 'reason', 'categoryId', 'amount', 'date', 'description', 'paymentMethod', 'payee', 'reference', 'notes', 'staffId'])
  const id = validId(p.id, { label: 'Expense' })
  const reason = text(p.reason, { label: 'Reason for the change', max: 300 })
  db.transaction(() => {
    const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)
    if (!row) throw notFound('Expense not found.')
    if (row.deleted_at) throw conflict('A deleted expense cannot be changed.')
    const e = readExpenseInput(db, p, { existing: row })
    const before = snapshot(row)
    const after = snapshot(e)
    const changed = SNAPSHOT_KEYS.filter((k) => before[k] !== after[k])
    if (!changed.length) throw validationError('Nothing has changed.')
    db.prepare(
      `UPDATE expenses SET category_id = ?, amount_minor = ?, expense_date = ?, description = ?, payment_method = ?, payee = ?,
                           reference = ?, notes = ?, staff_id = ?, updated_at = ? WHERE id = ?`
    ).run(e.category_id, e.amount_minor, e.expense_date, e.description, e.payment_method, e.payee, e.reference, e.notes, e.staff_id, nowIso(), id)
    revision(db, id, 'edit', before, after, reason, actor)
    audit(db, actor, 'expense.update', {
      entityType: 'expense',
      entityId: id,
      details: {
        reason,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, after[k]]))
      }
    })
  })()
  return getExpense(db, id)
}

export function deleteExpense(db, actor, payload) {
  const p = fields(payload, ['id', 'reason'])
  const id = validId(p.id, { label: 'Expense' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  db.transaction(() => {
    const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)
    if (!row) throw notFound('Expense not found.')
    if (row.deleted_at) throw conflict('This expense is already deleted.')
    const now = nowIso()
    db.prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ?, delete_reason = ?, updated_at = ? WHERE id = ?').run(now, actor.id, reason, now, id)
    revision(db, id, 'delete', snapshot(row), null, reason, actor)
    audit(db, actor, 'expense.delete', { entityType: 'expense', entityId: id, details: { reason, expense: snapshot(row) } })
  })()
  return getExpense(db, id)
}
