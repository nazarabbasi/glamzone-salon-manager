/**
 * Admin account management (Super Admin only — enforced by the router).
 *
 * Rules:
 *  - New accounts are always role 'admin'. There is no API that sets or changes a role.
 *  - These functions only operate on Admin accounts; the Super Admin manages their
 *    own account through "change my password".
 *  - Temporary passwords (new account, reset) are generated here: 12 random characters, returned
 *    once to the Super Admin, never stored in readable form or logged, never derived from a name
 *    or CNIC. The Admin must choose a new password at next sign-in.
 *  - A login linked to a deactivated employee cannot be enabled (reactivate the employee first).
 */
import { conflict, notFound, forbidden, validationError } from '../lib/errors.js'
import { fields, text, id as validId, bool } from '../lib/validate.js'
import { parseDecimal } from '../lib/decimal.js'
import { hashPassword, generateTemporaryPassword } from '../security/password.js'
import { ROLES } from '../security/permissions.js'
import { USERNAME_RULE, getUserById } from './auth.js'
import { audit } from './audit.js'
import { employeeDiscountLimitBp, employeeMaxDiscountBp } from './discounts.js'

const nowIso = () => new Date().toISOString()

function toAccount(row, maxBp) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    staffId: row.staff_id,
    staffName: row.staff_name ?? null,
    // Lower per-account discount limit set by the owner (null = the employee limit from Settings). Owner-only screen.
    discountLimitPercent: row.discount_limit_bp ? row.discount_limit_bp / 100 : null,
    // The owner switched discounts off for this employee (no discount permission at all).
    discountsDisabled: row.discounts_disabled === 1,
    effectiveDiscountPercent: row.role === 'admin' && row.discounts_disabled !== 1 ? employeeDiscountLimitBp(row.discount_limit_bp, maxBp) / 100 : null,
    isActive: row.is_active === 1,
    isLocked: !!row.locked_until && row.locked_until > nowIso(),
    mustChangePassword: row.must_change_password === 1,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at
  }
}

export function listUsers(db) {
  const maxBp = employeeMaxDiscountBp(db)
  return db
    .prepare(
      `SELECT u.*, s.full_name AS staff_name
         FROM users u LEFT JOIN staff s ON s.id = u.staff_id
        ORDER BY (u.role = 'super_admin') DESC, u.is_active DESC, u.display_name COLLATE NOCASE`
    )
    .all()
    .map((row) => toAccount(row, maxBp))
}

/** Load a target account and make sure it is an Admin (never the Super Admin). */
function getManagedAdmin(db, userId) {
  const row = getUserById(db, userId)
  if (!row) throw notFound('Account not found.')
  if (row.role !== ROLES.ADMIN) throw forbidden('The owner account cannot be changed here.')
  return row
}

/**
 * Discount permission of an Admin account:
 *   'none'          = no discounts at all (owner switched them off)
 *   '' / null       = the employee discount limit set in Settings (default 15%)
 *   a percentage    = a LOWER per-account limit, up to 2 decimals, 0 < x <= the employee limit.
 * An account can never be allowed more than the employee limit.
 * @returns {{ bp: number|null, disabled: 0|1 }}
 */
function parseDiscountPermission(db, v) {
  if (typeof v === 'string' && v.trim().toLowerCase() === 'none') return { bp: null, disabled: 1 }
  return { bp: parseDiscountLimit(db, v), disabled: 0 }
}

function parseDiscountLimit(db, v) {
  if (v === undefined || v === null || v === '') return null
  const bp = parseDecimal(v, 2, { label: 'Discount limit' })
  const maxBp = employeeMaxDiscountBp(db)
  const max = maxBp / 100
  if (maxBp === 0) throw validationError('The employee discount limit in Settings is 0%, so no account can be given a discount limit.')
  if (bp <= 0 || bp > maxBp) throw validationError(`Discount limit must be more than 0% and at most ${max}% — the employee discount limit set in Settings.`)
  return bp
}

function validateStaffLink(db, staffId, exceptUserId = null) {
  if (staffId === null) return null
  const staff = db.prepare('SELECT id, full_name, is_active FROM staff WHERE id = ?').get(staffId)
  if (!staff) throw validationError('Selected staff profile does not exist.')
  // A login is never newly linked to a deactivated employee (an existing link may stay).
  const alreadyLinked = exceptUserId !== null && db.prepare('SELECT 1 FROM users WHERE id = ? AND staff_id = ?').get(exceptUserId, staffId)
  if (!staff.is_active && !alreadyLinked) throw validationError(`${staff.full_name} is a deactivated employee. Reactivate the employee first.`)
  const taken = db.prepare('SELECT id FROM users WHERE staff_id = ? AND id IS NOT ?').get(staffId, exceptUserId)
  if (taken) throw conflict('That staff profile is already linked to another login.')
  return staffId
}

export async function createAdmin(db, actor, payload) {
  const p = fields(payload, ['username', 'displayName', 'staffId', 'discountLimit'])
  const username = text(p.username, USERNAME_RULE)
  const displayName = text(p.displayName, { label: 'Full name', max: 120 })
  const password = generateTemporaryPassword({ username })
  const staffId = validId(p.staffId, { label: 'Staff profile', optional: true })
  const { bp: discountLimitBp, disabled: discountsDisabled } = parseDiscountPermission(db, p.discountLimit)

  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    throw conflict('That username is already taken.')
  }
  const hash = await hashPassword(password)

  const newId = db.transaction(() => {
    validateStaffLink(db, staffId)
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw conflict('That username is already taken.')
    }
    const id = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, staff_id, must_change_password, created_by, discount_limit_bp, discounts_disabled)
         VALUES (?, ?, ?, 'admin', ?, 1, ?, ?, ?)`
      )
      .run(username, displayName, hash, staffId, actor.id, discountLimitBp, discountsDisabled).lastInsertRowid
    audit(db, actor, 'user.create', {
      entityType: 'user',
      entityId: id,
      details: { username, displayName, role: 'admin', staffId, discountLimitBp, discountsDisabled: discountsDisabled === 1 }
    })
    return id
  })()
  // The temporary password is returned exactly once, here.
  return { ...listUsers(db).find((u) => u.id === newId), temporaryPassword: password }
}

export function updateAdmin(db, actor, payload) {
  const p = fields(payload, ['id', 'displayName', 'staffId', 'discountLimit'])
  const userId = validId(p.id, { label: 'Account' })
  const displayName = text(p.displayName, { label: 'Full name', max: 120 })
  const staffId = validId(p.staffId, { label: 'Staff profile', optional: true })
  const { bp: discountLimitBp, disabled: discountsDisabled } = parseDiscountPermission(db, p.discountLimit)

  db.transaction(() => {
    const before = getManagedAdmin(db, userId)
    validateStaffLink(db, staffId, userId)
    db.prepare('UPDATE users SET display_name = ?, staff_id = ?, discount_limit_bp = ?, discounts_disabled = ?, updated_at = ? WHERE id = ?').run(
      displayName,
      staffId,
      discountLimitBp,
      discountsDisabled,
      nowIso(),
      userId
    )
    audit(db, actor, 'user.update', {
      entityType: 'user',
      entityId: userId,
      details: {
        before: { displayName: before.display_name, staffId: before.staff_id, discountLimitBp: before.discount_limit_bp, discountsDisabled: before.discounts_disabled === 1 },
        after: { displayName, staffId, discountLimitBp, discountsDisabled: discountsDisabled === 1 }
      }
    })
  })()
  return listUsers(db).find((u) => u.id === userId)
}

/** @returns {{ account: object, signOut: boolean }} */
export function setAdminActive(db, actor, payload) {
  const p = fields(payload, ['id', 'active'])
  const userId = validId(p.id, { label: 'Account' })
  const active = bool(p.active, { label: 'Active' })
  if (userId === actor.id) throw forbidden('You cannot deactivate your own account.')

  db.transaction(() => {
    const before = getManagedAdmin(db, userId)
    if ((before.is_active === 1) === active) return
    if (active && before.staff_id) {
      const st = db.prepare('SELECT full_name, is_active FROM staff WHERE id = ?').get(before.staff_id)
      if (st && !st.is_active) throw validationError(`${st.full_name} is a deactivated employee. Reactivate the employee first.`)
    }
    db.prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, nowIso(), userId)
    audit(db, actor, active ? 'user.activate' : 'user.deactivate', { entityType: 'user', entityId: userId })
  })()
  return { account: listUsers(db).find((u) => u.id === userId), signOut: !active }
}

export async function resetAdminPassword(db, actor, payload) {
  const p = fields(payload, ['id'])
  const userId = validId(p.id, { label: 'Account' })
  const target = getManagedAdmin(db, userId)
  const password = generateTemporaryPassword({ username: target.username })
  const hash = await hashPassword(password)

  db.transaction(() => {
    getManagedAdmin(db, userId)
    db.prepare(
      `UPDATE users SET password_hash = ?, must_change_password = 1, failed_login_count = 0,
              locked_until = NULL, updated_at = ? WHERE id = ?`
    ).run(hash, nowIso(), userId)
    audit(db, actor, 'user.password_reset', { entityType: 'user', entityId: userId })
  })()
  return { ...listUsers(db).find((u) => u.id === userId), temporaryPassword: password }
}

export function unlockAdmin(db, actor, payload) {
  const p = fields(payload, ['id'])
  const userId = validId(p.id, { label: 'Account' })
  db.transaction(() => {
    getManagedAdmin(db, userId)
    db.prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(
      nowIso(),
      userId
    )
    audit(db, actor, 'user.unlock', { entityType: 'user', entityId: userId })
  })()
  return listUsers(db).find((u) => u.id === userId)
}

/** Employee profiles available for linking to a login. */
export function listStaffOptions(db) {
  return db
    .prepare(
      `SELECT s.id, s.full_name AS fullName, r.name AS jobRole, s.is_active AS isActive,
              u.id AS linkedUserId
         FROM staff s LEFT JOIN users u ON u.staff_id = s.id LEFT JOIN job_roles r ON r.id = s.job_role_id
        ORDER BY s.full_name COLLATE NOCASE`
    )
    .all()
    .map((r) => ({ ...r, isActive: r.isActive === 1 }))
}
