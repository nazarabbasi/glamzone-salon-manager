/** Authentication routes: first-run setup, login/logout, current user, own password, owner recovery. */
import { PUBLIC, AUTHENTICATED } from '../router.js'
import { fields } from '../../lib/validate.js'
import { AppError } from '../../lib/errors.js'
import { userPermissions, P, ROLES } from '../../security/permissions.js'
import {
  needsSetup,
  login,
  changeOwnPassword,
  toPublicUser,
  recoverOwner,
  regenerateRecoveryKey,
  ownerHasRecoveryKey,
  getUserById
} from '../../services/auth.js'
import { audit } from '../../services/audit.js'
import { idleTimeoutMs } from '../../services/settings.js'
import { employeeMaxDiscountBp } from '../../services/discounts.js'
import { canonicalRecoveryKey, verifyRecoveryKey } from '../../security/recoveryKey.js'
import { recoveryKeyDocumentHtml, formatRecoveryKey } from '../../services/recoveryKeyDoc.js'

function emailAuth(env) {
  if (!env.emailAuth) throw new AppError('INTERNAL', 'Email is not available.')
  return env.emailAuth
}

/** The text file the owner may save (Windows line endings, so Notepad shows it properly). */
function recoveryKeyFileText(key, username) {
  return [
    'GLAMZONE SALON MANAGER - OWNER RECOVERY KEY',
    '',
    `Owner username: ${username}`,
    `Recovery key:   ${key}`,
    `Created:        ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' })} (Pakistan time)`,
    '',
    'What it does: resets the owner (Super Admin) password if you forget it and email recovery',
    'is not available, and unlocks encrypted CNIC records after restoring a backup on another computer.',
    '',
    'Keep it safe:',
    ' - Print it or copy this file to a USB drive kept somewhere private, then DELETE this file',
    '   from the computer (and empty the Recycle Bin).',
    ' - Do not email it, upload it to cloud storage or keep it next to the salon computer.',
    ' - Anyone with this key can reset the owner password.',
    ' - Glamzone keeps only a scrambled (hashed) form and cannot show this key again.'
  ].join('\r\n')
}

/** What the UI receives about the signed-in user. */
function sessionView(db, user, env = {}) {
  const row = db.prepare('SELECT role, discount_limit_bp, discounts_disabled FROM users WHERE id = ?').get(user.id)
  const view = { user, permissions: userPermissions(row ?? user, { employeeDiscountMaxBp: employeeMaxDiscountBp(db) }) }
  if (user.role === ROLES.SUPER_ADMIN) {
    view.recoveryKeyMissing = !ownerHasRecoveryKey(db)
    // 'setup-needed': the owner must create a new recovery key so CNICs can be stored;
    // 'locked': after restoring on another computer, the recovery key unlocks CNIC access.
    view.cnicKeyState = env.cnicKeys ? env.cnicKeys.status(db).state : null
  }
  return view
}

export function registerAuthRoutes(router) {
  // Genuine user activity (mouse, keyboard, touch) — the window reports it, throttled. This is
  // what keeps a signed-in person signed in while they work on a long form without saving.
  router.register('auth:activity', { access: AUTHENTICATED, duringPasswordChange: true }, () => true)

  // Background check for the inactivity warning. Never extends the session.
  router.register('auth:sessionStatus', { access: PUBLIC, touch: false }, (_p, { db, sessions, senderId, user }) => {
    const s = sessions.status(senderId)
    // The owner's chosen minutes, for the sign-out message (timeoutMs may be scaled in dev tests).
    const timeoutMinutes = idleTimeoutMs(db) / 60_000
    return user ? { ...s, timeoutMinutes } : { signedIn: false, timeoutMs: s.timeoutMs, timeoutMinutes }
  })

  router.register('auth:getSetupState', { access: PUBLIC, touch: false }, (_p, { db }) => ({
    needsSetup: needsSetup(db)
  }))

  // ---- First-run setup (owner email must be verified before the account exists) ----------------

  // Whether this computer can send email (no account details beyond the sending address).
  router.register('auth:mailStatus', { access: PUBLIC, touch: false }, (_p, { db, env }) => {
    const s = emailAuth(env).mailStatus()
    // The sending address is shown only during first-run setup (and to the owner in Settings).
    return needsSetup(db) ? s : { configured: s.configured }
  })

  router.register('auth:setupMailAccount', { access: PUBLIC }, async (payload, { db, env }) => {
    const p = fields(payload, ['address', 'appPassword'])
    return emailAuth(env).setupMailAccount(db, p)
  })

  // Step 1: details + email; sends the verification code. Nothing is stored in the database yet.
  router.register('auth:setupStart', { access: PUBLIC }, async (payload, { db, senderId, env }) => {
    const p = fields(payload, ['username', 'displayName', 'password', 'email'])
    return emailAuth(env).setupStart(db, senderId, p)
  })

  // Step 2: the emailed code. Creates the Super Admin and returns the recovery key ONCE; it is never
  // stored in plain text or logged.
  router.register('auth:setupOwner', { access: PUBLIC }, async (payload, { db, sessions, senderId, env }) => {
    const p = fields(payload, ['code'])
    const { user, recoveryKey } = await emailAuth(env).setupVerify(db, senderId, p, { cnicKeys: env.cnicKeys })
    sessions.create(senderId, user.id)
    return { ...sessionView(db, user, env), recoveryKey }
  })

  // ---- Forgot password (Super Admin, by email) ----------------------------------------------------

  // Same reply whether or not the address is registered.
  router.register('auth:requestPasswordReset', { access: PUBLIC }, (payload, { db, env }) => {
    const p = fields(payload, ['email'])
    return emailAuth(env).requestReset(db, p)
  })

  // Changes only the password; every session of that user ends. The person then signs in.
  router.register('auth:resetPassword', { access: PUBLIC }, async (payload, { db, sessions, senderId, env }) => {
    const p = fields(payload, ['token', 'code', 'newPassword'])
    const { user } = await emailAuth(env).completeReset(db, p)
    sessions.destroyUser(user.id)
    sessions.destroy(senderId)
    return { username: user.username }
  })

  // A glamzone://reset link opened on this computer (handed over once; it only fills in the code).
  router.register('auth:takeResetLink', { access: PUBLIC, touch: false }, (_p, { env }) => env.takeResetLink?.() ?? null)

  // ---- Owner: registered email, sending account, recovery-key file ------------------------------

  router.register('auth:recoveryEmail', { access: P.RECOVERY_KEY_MANAGE }, (_p, { db, user, env }) => emailAuth(env).ownerEmail(db, user))

  router.register('auth:startEmailChange', { access: P.RECOVERY_KEY_MANAGE }, async (payload, { db, user, env }) => {
    const p = fields(payload, ['currentPassword', 'newEmail'])
    return emailAuth(env).startEmailChange(db, user, p)
  })

  router.register('auth:confirmEmailChange', { access: P.RECOVERY_KEY_MANAGE }, (payload, { db, user, env }) => {
    const p = fields(payload, ['code'])
    return emailAuth(env).confirmEmailChange(db, user, p)
  })

  router.register('auth:changeMailAccount', { access: P.RECOVERY_KEY_MANAGE }, async (payload, { db, user, env }) => {
    const p = fields(payload, ['currentPassword', 'address', 'appPassword'])
    return emailAuth(env).changeMailAccount(db, user, p)
  })

  router.register('auth:sendTestEmail', { access: P.RECOVERY_KEY_MANAGE }, (_p, { db, user, env }) => emailAuth(env).sendTestEmail(db, user))

  // Save the recovery key just shown as a text file, where the owner chooses (Windows save dialog).
  // Only the CURRENT recovery key can be saved — the content cannot be anything else.
  router.register('auth:saveRecoveryKeyFile', { access: P.RECOVERY_KEY_MANAGE }, async (payload, { db, user, senderId, env }) => {
    const p = fields(payload, ['recoveryKey'])
    const key = canonicalRecoveryKey(p.recoveryKey)
    if (!key || !(await verifyRecoveryKey(p.recoveryKey, getUserById(db, user.id).recovery_key_hash))) {
      throw new AppError('VALIDATION', 'Only the recovery key that was just created can be saved.')
    }
    if (!env.saveRecoveryKeyFile) throw new AppError('INTERNAL', 'Saving files is not available.')
    const formatted = key.match(/.{4}/g).join('-')
    const day = new Date().toISOString().slice(0, 10)
    const result = await env.saveRecoveryKeyFile({ senderId, defaultName: `Glamzone-recovery-key-${day}.txt`, content: recoveryKeyFileText(formatted, user.username) })
    if (result.saved) audit(db, user, 'auth.recovery_key_file_saved', { entityType: 'user', entityId: user.id })
    return result
  })

  /** Only the CURRENT (just shown) recovery key may be turned into a document. */
  async function currentKeyOrRefuse(db, user, raw) {
    const key = canonicalRecoveryKey(raw)
    if (!key || !(await verifyRecoveryKey(raw, getUserById(db, user.id).recovery_key_hash))) {
      throw new AppError('VALIDATION', 'Only the recovery key that was just created can be saved or printed.')
    }
    return formatRecoveryKey(key)
  }

  // Save the recovery key as a branded PDF (Windows save dialog; the owner chooses where).
  router.register('auth:saveRecoveryKeyPdf', { access: P.RECOVERY_KEY_MANAGE }, async (payload, { db, user, senderId, env }) => {
    const p = fields(payload, ['recoveryKey'])
    const formatted = await currentKeyOrRefuse(db, user, p.recoveryKey)
    if (!env.saveRecoveryKeyPdf) throw new AppError('INTERNAL', 'Saving PDF files is not available.')
    const row = getUserById(db, user.id)
    const day = new Date().toISOString().slice(0, 10)
    const result = await env.saveRecoveryKeyPdf({ senderId, defaultName: `Glamzone-recovery-key-${day}.pdf`, html: recoveryKeyDocumentHtml({ key: formatted, username: row.username, displayName: row.display_name }) })
    if (result.saved) audit(db, user, 'auth.recovery_key_pdf_saved', { entityType: 'user', entityId: user.id })
    return result
  })

  // Open the print-friendly recovery-key document with the Windows print dialog (the owner picks the
  // printer and presses Print — nothing is printed automatically).
  router.register('auth:printRecoveryKey', { access: P.RECOVERY_KEY_MANAGE }, async (payload, { db, user, env }) => {
    const p = fields(payload, ['recoveryKey'])
    const formatted = await currentKeyOrRefuse(db, user, p.recoveryKey)
    if (!env.printDocument) throw new AppError('INTERNAL', 'Printing is not available.')
    const row = getUserById(db, user.id)
    const result = await env.printDocument({ html: recoveryKeyDocumentHtml({ key: formatted, username: row.username, displayName: row.display_name }), title: 'Glamzone owner recovery key' })
    if (result.printed) audit(db, user, 'auth.recovery_key_printed', { entityType: 'user', entityId: user.id })
    return result
  })

  router.register('auth:login', { access: PUBLIC }, async (payload, { db, sessions, senderId, user: current, env }) => {
    const p = fields(payload, ['username', 'password'])
    if (current) sessions.destroy(senderId) // switching accounts: drop the old session first
    const user = await login(db, p)
    sessions.create(senderId, user.id)
    return sessionView(db, user, env)
  })

  // Owner forgot their password: the recovery key authorises setting a new one.
  router.register('auth:recoverOwner', { access: PUBLIC }, async (payload, { db, sessions, senderId, limits, env }) => {
    const p = fields(payload, ['recoveryKey', 'newPassword'])
    const { user, recoveryKey } = await recoverOwner(db, p, limits.recovery, { cnicKeys: env.cnicKeys })
    sessions.destroyUser(user.id) // sign out any other owner session
    sessions.destroy(senderId)
    sessions.create(senderId, user.id)
    return { ...sessionView(db, user, env), recoveryKey }
  })

  router.register('auth:regenerateRecoveryKey', { access: P.RECOVERY_KEY_MANAGE }, async (payload, { db, user, env }) => {
    const p = fields(payload, ['currentPassword', 'startNewCnicKey'])
    return regenerateRecoveryKey(db, user, { currentPassword: p.currentPassword, startNewCnicKey: p.startNewCnicKey === true }, { cnicKeys: env.cnicKeys })
  })

  // Background check used by the UI; does not extend the idle timeout.
  router.register('auth:me', { access: PUBLIC, touch: false }, (_p, { db, user, env }) =>
    user ? sessionView(db, toPublicUser(user), env) : null
  )

  router.register('auth:logout', { access: AUTHENTICATED, duringPasswordChange: true }, (_p, ctx) => {
    audit(ctx.db, ctx.user, 'auth.logout', { entityType: 'user', entityId: ctx.user.id })
    ctx.sessions.destroy(ctx.senderId)
    return true
  })

  router.register('auth:changePassword', { access: AUTHENTICATED, duringPasswordChange: true }, async (payload, ctx) => {
    const p = fields(payload, ['currentPassword', 'newPassword'])
    if (!ctx.user) throw new AppError('UNAUTHENTICATED', 'Please sign in.')
    const user = await changeOwnPassword(ctx.db, ctx.user, p)
    return sessionView(ctx.db, user, ctx.env)
  })
}
