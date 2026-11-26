/**
 * Authentication: first-run owner setup, login with lockout, password change.
 */
import { AppError, conflict, validationError } from '../lib/errors.js'
import { text, secret } from '../lib/validate.js'
import { hashPassword, verifyPassword, burnVerifyTime, assertPasswordPolicy } from '../security/password.js'
import { ROLES } from '../security/permissions.js'
import { audit } from './audit.js'
import { generateRecoveryKey, hashRecoveryKey, verifyRecoveryKey } from '../security/recoveryKey.js'

export const MAX_FAILED_ATTEMPTS = 5
export const LOCKOUT_MINUTES = 15

const nowIso = () => new Date().toISOString()

export const USERNAME_RULE = {
  label: 'Username',
  min: 3,
  max: 40,
  pattern: /^[A-Za-z0-9._-]+$/,
  patternMessage: 'Username may contain only letters, numbers, dots, dashes and underscores.'
}

/** Shape of a user as returned to the UI (never includes the password hash). */
export function toPublicUser(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    staffId: row.staff_id,
    mustChangePassword: row.must_change_password === 1
  }
}

export const getUserById = (db, id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id)

/** True until the first account (the owner) has been created. */
export function needsSetup(db) {
  return db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0
}

/**
 * One-time creation of the Super Admin. Refused once any account exists.
 * Also creates the CNIC encryption key, sealed with the new recovery key (see security/cnic.js).
 * @param {{ cnicKeys?: ReturnType<import('../security/cnic.js').createCnicKeyring> }} deps
 */
export async function setupOwner(db, { username, displayName, password }, { cnicKeys } = {}) {
  const { uname, name, pw } = validateOwnerSetup(db, { username, displayName, password })
  // Slow hashing is done outside the transaction.
  return createOwnerAccount(db, { uname, name, passwordHash: await hashPassword(pw) }, { cnicKeys })
}

/** Check the first-run owner details (refused once setup is done). */
export function validateOwnerSetup(db, { username, displayName, password }) {
  // Refuse before looking at the input at all once setup is done.
  if (!needsSetup(db)) throw conflict('Setup has already been completed.')
  const uname = text(username, USERNAME_RULE)
  const name = text(displayName, { label: 'Full name', max: 120 })
  const pw = secret(password)
  assertPasswordPolicy(pw, { username: uname })
  return { uname, name, pw }
}

/**
 * Create the Super Admin from already-validated details (the password is already hashed).
 * email: the verified owner email (first-run wizard), stored with its verification time.
 */
export async function createOwnerAccount(db, { uname, name, passwordHash: hash, email = null }, { cnicKeys } = {}) {
  if (!needsSetup(db)) throw conflict('Setup has already been completed.')
  const recoveryKey = generateRecoveryKey()
  const recoveryHash = await hashRecoveryKey(recoveryKey)
  const cnicSeal = cnicKeys ? await cnicKeys.prepareSeal(db, recoveryKey) : null

  // Re-check inside the transaction so two simultaneous setup requests cannot both succeed.
  const create = db.transaction(() => {
    if (!needsSetup(db)) throw conflict('Setup has already been completed.')
    cnicSeal?.write(db)
    const id = db
      .prepare(
        'INSERT INTO users (username, display_name, password_hash, role, recovery_key_hash, email, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(uname, name, hash, ROLES.SUPER_ADMIN, recoveryHash, email, email ? nowIso() : null).lastInsertRowid
    const user = getUserById(db, id)
    audit(db, user, 'auth.setup_owner', { entityType: 'user', entityId: id, details: { username: uname, emailVerified: !!email } })
    if (cnicSeal?.created) audit(db, user, 'cnic.storage_created', {})
    return user
  })
  // The plain recovery key is returned exactly once, here, and never stored or logged.
  return { user: toPublicUser(create()), recoveryKey }
}

const getOwner = (db) => db.prepare("SELECT * FROM users WHERE role = 'super_admin'").get()

/**
 * Owner password recovery using the recovery key.
 * On success: sets the new password, clears any lockout, and REPLACES the recovery key
 * (a used key is never valid again). Returns the new key to show once.
 * @param {{ blockedMinutes(): number, fail(): void, reset(): void }} limiter
 */
export async function recoverOwner(db, { recoveryKey, newPassword }, limiter, { cnicKeys } = {}) {
  const blocked = limiter.blockedMinutes()
  if (blocked) {
    throw new AppError('LOCKED', `Too many incorrect recovery keys. Try again in ${blocked} minute${blocked === 1 ? '' : 's'}.`)
  }
  const key = secret(recoveryKey, { label: 'Recovery key' })
  const pw = secret(newPassword, { label: 'New password' })
  const owner = getOwner(db)
  if (!owner) throw conflict('Setup has not been completed yet.')
  assertPasswordPolicy(pw, { username: owner.username })

  const ok = await verifyRecoveryKey(key, owner.recovery_key_hash)
  if (!ok) {
    limiter.fail()
    audit(db, null, 'auth.recovery_failed', { entityType: 'user', entityId: owner.id })
    throw new AppError('UNAUTHENTICATED', 'That recovery key is not correct.')
  }
  limiter.reset()

  const hash = await hashPassword(pw)
  const nextKey = generateRecoveryKey()
  const nextKeyHash = await hashRecoveryKey(nextKey)
  // The CNIC key moves to the new recovery key (opened with the one just used, if needed).
  const cnicSeal = cnicKeys ? await cnicKeys.prepareSeal(db, nextKey, { currentRecoveryKey: key }) : null
  db.transaction(() => {
    db.prepare(
      `UPDATE users SET password_hash = ?, recovery_key_hash = ?, failed_login_count = 0, locked_until = NULL,
              must_change_password = 0, is_active = 1, updated_at = ? WHERE id = ?`
    ).run(hash, nextKeyHash, nowIso(), owner.id)
    cnicSeal?.write(db)
    audit(db, owner, 'auth.owner_recovered', { entityType: 'user', entityId: owner.id })
    if (cnicSeal?.created) audit(db, owner, 'cnic.storage_created', {})
  })()
  return { user: toPublicUser(getUserById(db, owner.id)), recoveryKey: nextKey }
}

/**
 * Owner replaces their recovery key (e.g. if the printed copy was lost). Requires current password.
 * The CNIC key is sealed with the new recovery key — or created, the first time after the update
 * that added CNIC storage. The CNIC key itself does not change, so earlier backups stay readable
 * (see security/cnic.js).
 *
 * While CNIC access is locked on this computer the request is refused (unlock first) — unless the
 * owner confirmed that the recovery key protecting it is lost (`startNewCnicKey`). Then a NEW
 * CNIC key is started for new CNICs; CNICs under the earlier key are kept, encrypted, with their
 * earlier seal, and open again whenever that key is unlocked. Nothing is deleted.
 */
export async function regenerateRecoveryKey(db, user, { currentPassword, startNewCnicKey = false }, { cnicKeys } = {}) {
  if (user.role !== ROLES.SUPER_ADMIN) throw new AppError('FORBIDDEN', 'Only the owner has a recovery key.')
  const current = secret(currentPassword, { label: 'Current password' })
  if (!(await verifyPassword(current, user.password_hash))) {
    audit(db, user, 'auth.recovery_key_regenerate_failed', { entityType: 'user', entityId: user.id })
    throw validationError('Current password is incorrect.')
  }
  const cnicBefore = cnicKeys ? cnicKeys.status(db) : null
  if (startNewCnicKey && cnicBefore?.state !== 'locked') throw validationError('CNIC access is not locked, so no new CNIC key is needed.')
  const key = generateRecoveryKey()
  const hash = await hashRecoveryKey(key)
  const cnicSeal = cnicKeys ? await cnicKeys.prepareSeal(db, key, { startNewKey: startNewCnicKey }) : null
  if (cnicKeys && !cnicSeal) {
    throw new AppError(
      'CNIC_LOCKED',
      'CNIC access is locked on this computer. Unlock it first (Staff & Accounts → Employees, CNIC security), then create a new recovery key. If that recovery key is lost, choose “I no longer have that recovery key” there.'
    )
  }
  db.transaction(() => {
    db.prepare('UPDATE users SET recovery_key_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), user.id)
    cnicSeal?.write(db)
    audit(db, user, 'auth.recovery_key_regenerated', { entityType: 'user', entityId: user.id })
    if (cnicSeal?.created) audit(db, user, 'cnic.storage_created', {})
    if (cnicSeal?.startedNewKey) audit(db, user, 'cnic.new_key_started', { details: { lockedRecords: cnicBefore.lockedRecords } })
  })()
  return { recoveryKey: key, createdAt: nowIso() }
}

export const ownerHasRecoveryKey = (db) => !!getOwner(db)?.recovery_key_hash

/**
 * Verify credentials. Throws a generic error for any failure so an attacker cannot
 * tell whether a username exists. Locks the account after repeated failures.
 * @returns {Promise<object>} public user
 */
export async function login(db, { username, password }) {
  const invalid = () => new AppError('UNAUTHENTICATED', 'Invalid username or password.')
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    throw validationError('Enter your username and password.')
  }
  const uname = username.trim().slice(0, 60)
  const pw = password.slice(0, 256)
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(uname)

  if (!row) {
    await burnVerifyTime(pw)
    audit(db, null, 'auth.login_failed', { details: { username: uname, reason: 'unknown_user' } })
    throw invalid()
  }

  if (row.locked_until && row.locked_until > nowIso()) {
    audit(db, row, 'auth.login_blocked', { entityType: 'user', entityId: row.id, details: { reason: 'locked' } })
    throw lockedError(row.locked_until)
  }

  const ok = await verifyPassword(pw, row.password_hash)

  if (!ok) {
    const lockedUntil = db.transaction(() => {
      const { failed_login_count: count } = db
        .prepare(
          'UPDATE users SET failed_login_count = failed_login_count + 1 WHERE id = ? RETURNING failed_login_count'
        )
        .get(row.id)
      if (count >= MAX_FAILED_ATTEMPTS) {
        const until = new Date(Date.now() + LOCKOUT_MINUTES * 60_000).toISOString()
        db.prepare('UPDATE users SET locked_until = ?, failed_login_count = 0 WHERE id = ?').run(until, row.id)
        audit(db, row, 'auth.account_locked', {
          entityType: 'user',
          entityId: row.id,
          details: { failedAttempts: count, lockedUntil: until }
        })
        return until
      }
      audit(db, row, 'auth.login_failed', { entityType: 'user', entityId: row.id, details: { attempt: count } })
      return null
    })()
    if (lockedUntil) throw lockedError(lockedUntil)
    throw invalid()
  }

  // Correct password. Check "disabled" only now, so guessers learn nothing about account state.
  if (!row.is_active) {
    audit(db, row, 'auth.login_blocked', { entityType: 'user', entityId: row.id, details: { reason: 'inactive' } })
    throw new AppError('FORBIDDEN', 'This account has been disabled. Please contact the salon owner.')
  }

  db.prepare(
    'UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = ? WHERE id = ?'
  ).run(nowIso(), row.id)
  audit(db, row, 'auth.login', { entityType: 'user', entityId: row.id })
  return toPublicUser(getUserById(db, row.id))
}

function lockedError(untilIso) {
  const minutes = Math.max(1, Math.ceil((new Date(untilIso).getTime() - Date.now()) / 60_000))
  return new AppError(
    'LOCKED',
    `Too many failed attempts. This account is locked for ${minutes} more minute${minutes === 1 ? '' : 's'}.`
  )
}

/** Change one's own password (also used for the forced change after a reset). */
export async function changeOwnPassword(db, user, { currentPassword, newPassword }) {
  const current = secret(currentPassword, { label: 'Current password' })
  const next = secret(newPassword, { label: 'New password' })
  assertPasswordPolicy(next, { username: user.username })
  if (current === next) throw validationError('The new password must be different from the current one.')

  const row = getUserById(db, user.id)
  if (!(await verifyPassword(current, row.password_hash))) {
    audit(db, row, 'auth.password_change_failed', { entityType: 'user', entityId: row.id })
    throw validationError('Current password is incorrect.')
  }
  const hash = await hashPassword(next)
  db.transaction(() => {
    db.prepare(
      'UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?'
    ).run(hash, nowIso(), row.id)
    audit(db, row, 'auth.password_changed', { entityType: 'user', entityId: row.id })
  })()
  return toPublicUser(getUserById(db, row.id))
}
