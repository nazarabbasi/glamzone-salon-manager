/**
 * Customer records.
 *
 * Duplicate protection: creating (or editing into) a customer that looks like an existing
 * one is refused with a DUPLICATE error listing the matches, unless the caller explicitly
 * confirms with `allowDuplicate: true` ("this is a different person"). Phone numbers are
 * NOT unique — family members may share one — so a shared phone is a warning, not a block.
 *
 * Deletion (Super Admin only) is a soft delete: the customer disappears from lists and
 * searches, but their visit history and bills are kept intact.
 */
import { AppError, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, bool } from '../lib/validate.js'
import { nameKey, phoneKey, phoneSearchVariants, sortedTokens, editDistance, escapeLike } from '../lib/normalize.js'
import { audit } from './audit.js'
import { diff } from './staff.js'

const nowIso = () => new Date().toISOString()

const PHONE_RULE = {
  label: 'Phone',
  max: 30,
  optional: true,
  pattern: /^[0-9+\-() ]+$/,
  patternMessage: 'Phone may contain only digits, spaces and + - ( ).'
}
const EMAIL_RULE = {
  label: 'Email',
  max: 120,
  optional: true,
  pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  patternMessage: 'Enter a valid email address.'
}

function readCustomerInput(p) {
  const c = {
    fullName: text(p.fullName, { label: 'Customer name', max: 120 }),
    phone: text(p.phone, PHONE_RULE),
    email: text(p.email, EMAIL_RULE),
    address: text(p.address, { label: 'Address', max: 300, optional: true }),
    notes: text(p.notes, { label: 'Notes', max: 2000, optional: true, trim: false })
  }
  if (c.notes !== null) c.notes = c.notes.trim() || null
  if (c.phone && (phoneKey(c.phone)?.length ?? 0) < 7) throw validationError('Phone number looks too short.')
  return c
}

// ---------------------------------------------------------------- duplicate detection

/**
 * Find existing customers that may be the same person.
 * @returns {Array<{ id, fullName, phone, reasons: string[], visitCount, lastVisitAt }>}
 */
export function findDuplicates(db, { fullName, phone, excludeId = null }) {
  const nk = nameKey(fullName)
  const pk = phoneKey(phone)
  if (!nk && !pk) return []
  const nkSorted = sortedTokens(nk)
  const maxDist = nk.length >= 10 ? 2 : nk.length >= 5 ? 1 : 0

  const candidates = db
    .prepare(
      `SELECT id, full_name, phone, phone_digits, name_key FROM customers
        WHERE deleted_at IS NULL AND id IS NOT ?`
    )
    .all(excludeId)

  const matches = []
  for (const c of candidates) {
    const reasons = []
    if (pk && c.phone_digits && c.phone_digits === pk) reasons.push('Same phone number')
    if (nk) {
      if (c.name_key === nk || sortedTokens(c.name_key) === nkSorted) reasons.push('Same name')
      else if (maxDist > 0 && editDistance(c.name_key, nk, maxDist) <= maxDist) reasons.push('Similar name')
    }
    if (reasons.length) matches.push({ c, reasons })
  }

  // Strongest first: same phone + name, then same phone, then same name, then similar.
  const score = (r) => (r.includes('Same phone number') ? 4 : 0) + (r.includes('Same name') ? 2 : 0) + (r.includes('Similar name') ? 1 : 0)
  matches.sort((a, b) => score(b.reasons) - score(a.reasons))

  const stats = db.prepare(
    `SELECT COUNT(*) AS visit_count, MAX(visit_at) AS last_visit_at FROM visits WHERE customer_id = ? AND status = 'completed'`
  )
  return matches.slice(0, 5).map(({ c, reasons }) => {
    const s = stats.get(c.id)
    return { id: c.id, fullName: c.full_name, phone: c.phone, reasons, visitCount: s.visit_count, lastVisitAt: s.last_visit_at }
  })
}

function assertNoDuplicates(db, c, { excludeId = null, allowDuplicate }) {
  if (allowDuplicate) return
  const dups = findDuplicates(db, { fullName: c.fullName, phone: c.phone, excludeId })
  if (dups.length) {
    throw new AppError('DUPLICATE', 'A similar customer already exists. Use the existing record, or confirm this is a different person.', {
      matches: dups
    })
  }
}

// ---------------------------------------------------------------- queries

const BASE_SELECT = `
  SELECT c.*, COALESCE(v.visit_count, 0) AS visit_count, v.last_visit_at
    FROM customers c
    LEFT JOIN (SELECT customer_id, COUNT(*) AS visit_count, MAX(visit_at) AS last_visit_at
                 FROM visits WHERE status = 'completed' GROUP BY customer_id) v ON v.customer_id = c.id`

function toCustomer(r) {
  return {
    id: r.id,
    fullName: r.full_name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    notes: r.notes,
    visitCount: r.visit_count,
    lastVisitAt: r.last_visit_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

const SORTS = {
  recent: 'v.last_visit_at IS NULL, v.last_visit_at DESC, c.id DESC',
  name: 'c.full_name COLLATE NOCASE, c.id',
  newest: 'c.id DESC',
  visits: 'visit_count DESC, c.full_name COLLATE NOCASE'
}

/**
 * Search by name (any part) or phone (any digits).
 * @returns {{ rows: object[], count: number }}  count = number of matching customers (for paging)
 */
export function searchCustomers(db, payload) {
  const p = fields(payload, ['query', 'sort', 'limit', 'offset'])
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : ''
  const sort = SORTS[p.sort] ? p.sort : 'recent'
  const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200)
  const offset = Math.max(Number(p.offset) || 0, 0)

  const where = ['c.deleted_at IS NULL']
  const params = []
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
  const whereSql = where.join(' AND ')
  const count = db.prepare(`SELECT COUNT(*) AS n FROM customers c WHERE ${whereSql}`).get(...params).n
  const rows = db
    .prepare(`${BASE_SELECT} WHERE ${whereSql} ORDER BY ${SORTS[sort]} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map(toCustomer)
  return { rows, count }
}

/**
 * @param {{ withFinancials: boolean }} opts
 */
export function getCustomer(db, customerId, { withFinancials }) {
  const r = db.prepare(`${BASE_SELECT} WHERE c.id = ? AND c.deleted_at IS NULL`).get(customerId)
  if (!r) throw notFound('Customer not found.')
  const c = toCustomer(r)
  if (withFinancials) {
    c.totalBilledMinor = db
      .prepare('SELECT COALESCE(SUM(total_minor), 0) AS t FROM bills WHERE customer_id = ? AND is_void = 0')
      .get(customerId).t
  }
  return c
}

// ---------------------------------------------------------------- changes

export function createCustomer(db, actor, payload) {
  const p = fields(payload, ['fullName', 'phone', 'email', 'address', 'notes', 'allowDuplicate'])
  const c = readCustomerInput(p)
  const allowDuplicate = p.allowDuplicate === undefined ? false : bool(p.allowDuplicate, { label: 'allowDuplicate' })

  const id = db.transaction(() => {
    assertNoDuplicates(db, c, { allowDuplicate })
    const newId = db
      .prepare(
        `INSERT INTO customers (full_name, name_key, phone, phone_digits, email, address, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(c.fullName, nameKey(c.fullName), c.phone, phoneKey(c.phone), c.email, c.address, c.notes, actor.id)
      .lastInsertRowid
    audit(db, actor, 'customer.create', {
      entityType: 'customer',
      entityId: newId,
      details: { ...c, duplicateWarningOverridden: allowDuplicate || undefined }
    })
    return newId
  })()
  return getCustomer(db, id, { withFinancials: false })
}

export function updateCustomer(db, actor, payload) {
  const p = fields(payload, ['id', 'fullName', 'phone', 'email', 'address', 'notes', 'allowDuplicate'])
  const customerId = validId(p.id, { label: 'Customer' })
  const c = readCustomerInput(p)
  const allowDuplicate = p.allowDuplicate === undefined ? false : bool(p.allowDuplicate, { label: 'allowDuplicate' })

  db.transaction(() => {
    const before = db.prepare('SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL').get(customerId)
    if (!before) throw notFound('Customer not found.')
    const identityChanged = nameKey(before.full_name) !== nameKey(c.fullName) || phoneKey(before.phone) !== phoneKey(c.phone)
    if (identityChanged) assertNoDuplicates(db, c, { excludeId: customerId, allowDuplicate })

    const changes = diff(
      { fullName: before.full_name, phone: before.phone, email: before.email, address: before.address, notes: before.notes },
      c
    )
    if (!Object.keys(changes.after).length) return
    db.prepare(
      `UPDATE customers SET full_name = ?, name_key = ?, phone = ?, phone_digits = ?, email = ?, address = ?, notes = ?,
              updated_at = ? WHERE id = ?`
    ).run(c.fullName, nameKey(c.fullName), c.phone, phoneKey(c.phone), c.email, c.address, c.notes, nowIso(), customerId)
    audit(db, actor, 'customer.update', { entityType: 'customer', entityId: customerId, details: changes })
  })()
  return getCustomer(db, customerId, { withFinancials: false })
}

export function deleteCustomer(db, actor, payload) {
  const p = fields(payload, ['id', 'reason'])
  const customerId = validId(p.id, { label: 'Customer' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL').get(customerId)
    if (!before) throw notFound('Customer not found.')
    db.prepare('UPDATE customers SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?').run(
      nowIso(), actor.id, nowIso(), customerId
    )
    audit(db, actor, 'customer.delete', {
      entityType: 'customer',
      entityId: customerId,
      details: { reason, customer: { fullName: before.full_name, phone: before.phone, email: before.email } }
    })
  })()
  return true
}
