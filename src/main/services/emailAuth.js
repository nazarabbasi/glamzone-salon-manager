/**
 * Email-based account security for the Super Admin (owner decisions 2026-11-22):
 *
 *  - First-run setup: the owner account is created only after the owner proves the email address
 *    with a one-time code sent to it. Until then nothing is written to the database (the pending
 *    setup, with the already-hashed password, lives in memory for 20 minutes).
 *  - Forgot password: the reset email carries a six-digit code, typed on Glamzone's "Forgot password"
 *    screen. It works once, for 20 minutes. Each reset also has a one-time 256-bit token, which is never
 *    sent (owner decision 2026-11-23: Gmail disables glamzone:// links, so the email has no link); it
 *    salts the code's hash and still serves glamzone:// links from older emails. Only hashes are stored, wrong codes are rate-limited (5, then a 15-minute
 *    block that also cancels outstanding resets), and the reply never reveals whether an address is
 *    registered. A reset changes ONLY the password: the recovery key and the CNIC key are untouched,
 *    and every session of that user ends.
 *  - Verification codes (setup, email change) are six digits, held only in memory, 5 attempts.
 *  - Changing the registered email: current password + a code sent to the NEW address; the OLD
 *    address is told about the change. Outstanding reset codes are cancelled.
 *  - Sending account (Gmail + App Password): checked by signing in to the mail server before saving;
 *    stored on this computer only (security/mailSettings.js).
 *
 * Admins have no email: the owner resets their passwords (temporary password), as before.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { isResetToken } from '../security/resetLink.js'
import { AppError, validationError, conflict } from '../lib/errors.js'
import { secret } from '../lib/validate.js'
import { hashPassword, verifyPassword, assertPasswordPolicy } from '../security/password.js'
import { createAttemptLimiter } from '../security/limiter.js'
import { ROLES } from '../security/permissions.js'
import { audit } from './audit.js'
import { needsSetup, validateOwnerSetup, createOwnerAccount, getUserById, toPublicUser } from './auth.js'

export const CODE_TTL_MINUTES = 20
const CODE_TTL_MS = CODE_TTL_MINUTES * 60_000
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' // no 0/O, 1/I
const CODE_LEN = 10
/** Reset emails per user per hour, counted in the database (survives restarts). */
const MAX_RESET_EMAILS_PER_HOUR = 5
export const RESET_REQUEST_REPLY = 'If that email address is registered, a password-reset email is on its way. It expires in 20 minutes. Check your spam folder too.'

// ------------------------------------------------------------------ codes and addresses

/** XXXXX-XXXXX from 50 random bits (256 % 32 === 0, so no bias). */
export function generateCode() {
  const chars = [...randomBytes(CODE_LEN)].map((b) => ALPHABET[b % 32]).join('')
  return `${chars.slice(0, 5)}-${chars.slice(5)}`
}

/** Six random digits (uniform), e.g. "048213". */
export const generateSixDigit = () => String(randomInt(0, 1_000_000)).padStart(6, '0')

/** "048 213", " 048213 " -> "048213"; null if it cannot be a six-digit code. */
export function canonicalSixDigit(input) {
  if (typeof input !== 'string') return null
  const s = input.replace(/[\s-]/g, '')
  return /^\d{6}$/.test(s) ? s : null
}

/** One-time link token: 256 random bits, URL-safe (43 characters). */
export const generateResetToken = () => randomBytes(32).toString('base64url')
export const hashResetToken = (token) => createHash('sha256').update('glamzone-reset-token:' + token).digest('hex')
/** The six-digit code's hash is salted with its own reset row's token hash (unique per email). */
export const hashResetCode = (tokenHash, code) => createHash('sha256').update(`glamzone-reset-code:${tokenHash}:${code}`).digest('hex')

/** Older ten-character codes (kept so codes issued before this version still validate). */
export function canonicalCode(input) {
  if (typeof input !== 'string') return null
  const s = input.toUpperCase().replace(/[\s-]/g, '')
  if (s.length !== CODE_LEN || [...s].some((c) => !ALPHABET.includes(c))) return null
  return s
}

export const hashCode = (canon) => createHash('sha256').update('glamzone-email-code:' + canon).digest('hex')

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/

/** Lower-cased, trimmed email, or a VALIDATION error. */
export function normalizeEmail(input, label = 'Email address') {
  if (typeof input !== 'string' || !input.trim()) throw validationError(`${label} is required.`)
  const e = input.trim().toLowerCase()
  if (e.length > 254 || !EMAIL_RE.test(e)) throw validationError(`${label} is not a valid email address.`)
  return e
}

/** n***@gmail.com — for screens and the Activity Log. */
export function maskEmail(email) {
  if (!email) return null
  const [user, domain] = email.split('@')
  return `${user.slice(0, 1)}${'*'.repeat(Math.max(user.length - 1, 2))}@${domain}`
}

const pkTime = (ms) =>
  new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short', year: 'numeric' })

const getOwner = (db) => db.prepare("SELECT * FROM users WHERE role = 'super_admin'").get()

/**
 * At most `max` events in any `windowMs` (sliding window). Same interface as createAttemptLimiter:
 * fail() records an event, blockedMinutes() says how long until the next one is allowed.
 */
export function createWindowLimiter({ max, windowMs = 15 * 60_000, now = Date.now }) {
  let events = []
  const prune = () => (events = events.filter((t) => now() - t < windowMs))
  return {
    blockedMinutes() {
      prune()
      return events.length >= max ? Math.max(1, Math.ceil((events[0] + windowMs - now()) / 60_000)) : 0
    },
    fail() {
      prune()
      events.push(now())
    },
    reset() {
      events = []
    }
  }
}

// ------------------------------------------------------------------ the service

/**
 * @param {{ mailer: ReturnType<import('./mailer.js').createMailer>, settings: ReturnType<import('../security/mailSettings.js').createMailSettingsStore>,
 *           now?: () => number, logger?: Console }} deps
 */
export function createEmailAuth({ mailer, settings, now = Date.now, logger = console }) {
  const iso = (ms = now()) => new Date(ms).toISOString()
  /** senderId → pending first-run setup */
  const pendingSetup = new Map()
  /** userId → pending email change */
  const pendingEmailChange = new Map()
  const limits = {
    // "At most N in any 15 minutes" (sliding window): emails sent / requests made.
    setupSend: createWindowLimiter({ max: 5, now }),
    resetRequest: createWindowLimiter({ max: 3, now }),
    emailChangeSend: createWindowLimiter({ max: 5, now }),
    mailTest: createWindowLimiter({ max: 5, now }),
    // Wrong reset codes: 5 in a row block for 15 minutes (same rule as recovery-key attempts).
    resetVerify: createAttemptLimiter({ max: 5, now })
  }
  /** Emails being sent in the background (tests wait for them with idle()). */
  const inFlight = new Set()

  function blocked(limiter, what) {
    const m = limiter.blockedMinutes()
    if (m) throw new AppError('LOCKED', `Too many ${what}. Try again in ${m} minute${m === 1 ? '' : 's'}.`)
  }

  function requireMail() {
    if (!mailer.isConfigured()) {
      throw new AppError('EMAIL_NOT_CONFIGURED', 'Email is not set up on this computer. Connect the salon’s sending email account first.')
    }
  }

  /** Send without making the caller wait (reply timing must not depend on the address). */
  function sendInBackground(db, msg, failureAction, entity = {}) {
    const p = mailer
      .send(msg)
      .catch((err) => {
        logger.error?.('[mail] sending failed:', err.message)
        try {
          audit(db, null, failureAction, { ...entity, details: { reason: err.message } })
        } catch {
          /* never let a failed audit crash the app */
        }
      })
      .finally(() => inFlight.delete(p))
    inFlight.add(p)
  }

  function checkPending(pending, code, onExhausted) {
    const canon = canonicalSixDigit(code)
    if (!pending) throw new AppError('EXPIRED', 'There is no code waiting for this step. Please request a new code.')
    if (now() > pending.expiresAt) {
      onExhausted()
      throw new AppError('EXPIRED', 'That code has expired. Please request a new one.')
    }
    if (!canon || hashCode(canon) !== pending.codeHash) {
      pending.attempts += 1
      if (pending.attempts >= 5) {
        onExhausted()
        throw new AppError('UNAUTHENTICATED', 'Too many incorrect codes. Please request a new code.')
      }
      throw new AppError('UNAUTHENTICATED', 'That code is not correct.')
    }
  }

  const svc = {
    // ---------------------------------------------------------------- sending account

    mailStatus: () => mailer.status(),

    /** First run only: connect the sending account (checked by signing in to the mail server). */
    async setupMailAccount(db, { address, appPassword }) {
      if (!needsSetup(db)) throw conflict('Setup has already been completed.')
      blocked(limits.mailTest, 'attempts to connect the email account')
      return saveAccount(address, appPassword)
    },

    /** Owner changes the sending account later: current password required. */
    async changeMailAccount(db, user, { currentPassword, address, appPassword }) {
      await requirePassword(db, user, currentPassword, 'auth.mail_account_change_failed')
      blocked(limits.mailTest, 'attempts to connect the email account')
      const status = await saveAccount(address, appPassword)
      audit(db, user, 'auth.mail_account_changed', { details: { address: maskEmail(status.address) } })
      return status
    },

    /** Owner: send a test email to the registered address (proves delivery end to end). */
    async sendTestEmail(db, user) {
      requireMail()
      blocked(limits.mailTest, 'test emails')
      limits.mailTest.fail()
      const owner = getUserById(db, user.id)
      if (!owner.email) throw validationError('No email address is registered yet.')
      await mailer.send({
        to: owner.email,
        subject: 'Glamzone test email',
        ...brandedEmail({
          title: 'Test email',
          intro: `This is a test email from Glamzone Salon Manager, sent ${pkTime(now())} (Pakistan time).`,
          notes: ['If you received it, password-reset emails will reach this address.', 'You can delete this email.']
        })
      }).catch((err) => {
        throw new AppError('EMAIL_FAILED', err.message)
      })
      audit(db, user, 'auth.test_email_sent', { details: { to: maskEmail(owner.email) } })
      return { sentTo: maskEmail(owner.email) }
    },

    // ---------------------------------------------------------------- first-run setup

    /**
     * Step 1: check the owner details and email the verification code. Nothing is stored in the
     * database yet. Calling again (new code) replaces the previous pending setup of this window.
     */
    async setupStart(db, senderId, { username, displayName, password, email }) {
      const { uname, name, pw } = validateOwnerSetup(db, { username, displayName, password })
      const address = normalizeEmail(email)
      requireMail()
      blocked(limits.setupSend, 'verification emails')
      const passwordHash = await hashPassword(pw)
      const code = generateSixDigit()
      limits.setupSend.fail() // counts emails sent, not failures
      try {
        await mailer.send({
          to: address,
          subject: `Glamzone verification code: ${code}`,
          ...brandedEmail({
            title: 'Verify your email address',
            intro: 'Enter this code in the Glamzone setup screen to finish creating the owner (Super Admin) account.',
            code,
            expiry: `The code expires in ${CODE_TTL_MINUTES} minutes (at ${pkTime(now() + CODE_TTL_MS)}, Pakistan time).`,
            notes: ['If you did not set up Glamzone Salon Manager, you can ignore this email.']
          })
        })
      } catch (err) {
        throw new AppError('EMAIL_FAILED', err.message)
      }
      pendingSetup.set(senderId, { uname, name, passwordHash, email: address, codeHash: hashCode(code), expiresAt: now() + CODE_TTL_MS, attempts: 0 })
      return { sentTo: maskEmail(address), expiresInMinutes: CODE_TTL_MINUTES }
    },

    /** Step 2: the code proves the address; only now is the Super Admin created. */
    async setupVerify(db, senderId, { code }, deps) {
      if (!needsSetup(db)) throw conflict('Setup has already been completed.')
      const pending = pendingSetup.get(senderId)
      checkPending(pending, code, () => pendingSetup.delete(senderId))
      const result = await createOwnerAccount(db, { uname: pending.uname, name: pending.name, passwordHash: pending.passwordHash, email: pending.email }, deps)
      pendingSetup.clear() // setup is done for every window
      return result
    },

    // ---------------------------------------------------------------- forgot password

    /**
     * Same reply whether or not the address is registered; the email is sent in the background so the
     * reply time does not depend on it either.
     */
    requestReset(db, { email }) {
      requireMail()
      blocked(limits.resetRequest, 'password-reset requests')
      let address
      try {
        address = normalizeEmail(email)
      } catch (err) {
        throw err // a malformed address reveals nothing about accounts
      }
      limits.resetRequest.fail()
      const owner = getOwner(db)
      const match = owner && owner.is_active === 1 && owner.email_verified_at && owner.email === address
      if (!match) {
        audit(db, null, 'auth.password_reset_requested', { details: { matched: false } })
        return { message: RESET_REQUEST_REPLY }
      }
      const since = iso(now() - 60 * 60_000)
      const recent = db.prepare('SELECT COUNT(*) c FROM password_reset_tokens WHERE user_id = ? AND created_at > ?').get(owner.id, since).c
      if (recent >= MAX_RESET_EMAILS_PER_HOUR) {
        audit(db, null, 'auth.password_reset_requested', { entityType: 'user', entityId: owner.id, details: { matched: true, sent: false, reason: 'hourly_limit' } })
        return { message: RESET_REQUEST_REPLY }
      }
      const token = generateResetToken()
      const code = generateSixDigit()
      const tokenHash = hashResetToken(token)
      const issued = now()
      const expires = issued + CODE_TTL_MS
      db.transaction(() => {
        // Only the newest email works: earlier unused links and codes are cancelled.
        db.prepare("UPDATE password_reset_tokens SET invalidated_at = ?, invalidated_reason = 'superseded' WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL").run(iso(issued), owner.id)
        db.prepare('INSERT INTO password_reset_tokens (user_id, token_hash, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(owner.id, tokenHash, hashResetCode(tokenHash, code), iso(issued), iso(expires))
        audit(db, null, 'auth.password_reset_requested', { entityType: 'user', entityId: owner.id, details: { matched: true, sent: true } })
      })()
      sendInBackground(
        db,
        {
          to: owner.email,
          subject: 'Reset your Glamzone password',
          ...brandedEmail({
            title: 'Reset your password',
            intro: `Someone (hopefully you) asked to reset the Glamzone Salon Manager password for the owner account "${owner.username}".`,
            // No link or button (owner decision 2026-11-23): Gmail disables glamzone:// links, so the
            // email carries only the code, typed on the salon computer.
            codeIntro: 'On the salon computer, type this six-digit code on Glamzone’s “Forgot password” screen:',
            code,
            expiry: `The code works once and expires in ${CODE_TTL_MINUTES} minutes (at ${pkTime(expires)}, Pakistan time).`,
            notes: [
              'Resetting your password does not change your recovery key or any encrypted records.',
              'Glamzone will never ask for this code by phone, WhatsApp or SMS. Do not share it.',
              'If you did not ask for this, ignore this email: your password stays the same.'
            ]
          })
        },
        'auth.password_reset_email_failed',
        { entityType: 'user', entityId: owner.id }
      )
      return { message: RESET_REQUEST_REPLY }
    },

    /**
     * Set a new password with an emailed code. Changes only the password (and clears a lockout):
     * recovery key and CNIC key are untouched. The caller ends the user's sessions.
     */
    async completeReset(db, { token, code, newPassword }) {
      blocked(limits.resetVerify, 'incorrect reset codes')
      const pw = secret(newPassword, { label: 'New password' })
      let row = null
      if (isResetToken(token)) {
        // From the emailed link.
        row = db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(hashResetToken(token))
      } else if (canonicalSixDigit(code)) {
        // Typed six-digit code: it can only match the newest reset email (earlier ones are cancelled).
        const latest = db.prepare('SELECT * FROM password_reset_tokens WHERE code_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get()
        if (latest && latest.code_hash === hashResetCode(latest.token_hash, canonicalSixDigit(code))) row = latest
      } else {
        // A ten-character code from an email sent by an earlier version.
        const legacy = canonicalCode(code ?? token)
        row = legacy ? db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(hashCode(legacy)) : null
      }
      const fail = (reason, message) => {
        limits.resetVerify.fail()
        audit(db, null, 'auth.password_reset_failed', { entityType: row ? 'user' : undefined, entityId: row?.user_id, details: { reason } })
        if (limits.resetVerify.blockedMinutes()) {
          // Too many wrong codes: cancel every outstanding code as well.
          db.prepare("UPDATE password_reset_tokens SET invalidated_at = ?, invalidated_reason = 'too_many_attempts' WHERE used_at IS NULL AND invalidated_at IS NULL").run(iso())
        }
        throw new AppError('UNAUTHENTICATED', message)
      }
      if (!row) fail('wrong_code', 'That reset code is not correct. Check the email, or request a new code.')
      if (row.used_at) fail('already_used', 'That reset code has already been used. Request a new code if you need to reset the password again.')
      if (row.invalidated_at) fail('cancelled', 'That reset code is no longer valid (a newer code was sent, or it was cancelled). Use the newest email, or request a new code.')
      if (iso() > row.expires_at) fail('expired', 'That reset code has expired. Please request a new one.')

      const user = getUserById(db, row.user_id)
      if (!user || user.role !== ROLES.SUPER_ADMIN || user.is_active !== 1) fail('account_unavailable', 'That reset code is not correct. Check the email, or request a new code.')
      assertPasswordPolicy(pw, { username: user.username })
      const hash = await hashPassword(pw)
      const done = db.transaction(() => {
        // Re-check inside the transaction: two simultaneous uses cannot both succeed.
        const claimed = db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL').run(iso(), row.id).changes
        if (!claimed) return false
        db.prepare("UPDATE password_reset_tokens SET invalidated_at = ?, invalidated_reason = 'password_reset' WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL").run(iso(), user.id)
        db.prepare('UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL, must_change_password = 0, updated_at = ? WHERE id = ?').run(hash, iso(), user.id)
        audit(db, user, 'auth.password_reset_email', { entityType: 'user', entityId: user.id })
        return true
      })()
      if (!done) fail('already_used', 'That reset code has already been used. Request a new code if you need to reset the password again.')
      limits.resetVerify.reset()
      sendInBackground(
        db,
        {
          to: user.email,
          subject: 'Your Glamzone password was changed',
          text: `The Glamzone Salon Manager password for "${user.username}" was reset with an emailed code at ${pkTime(now())} (Pakistan time).\n\nIf this was not you, sign in with your recovery key on the salon computer immediately and change the password.`
        },
        'auth.notice_email_failed',
        { entityType: 'user', entityId: user.id }
      )
      return { user: toPublicUser(getUserById(db, user.id)) }
    },

    // ---------------------------------------------------------------- registered email

    ownerEmail(db, user) {
      const row = getUserById(db, user.id)
      return { email: row.email, verifiedAt: row.email_verified_at, mail: mailer.status() }
    },

    async startEmailChange(db, user, { currentPassword, newEmail }) {
      await requirePassword(db, user, currentPassword, 'auth.email_change_failed')
      const address = normalizeEmail(newEmail, 'New email address')
      const row = getUserById(db, user.id)
      if (row.email === address) throw validationError('That is already your registered email address.')
      requireMail()
      blocked(limits.emailChangeSend, 'verification emails')
      limits.emailChangeSend.fail()
      const code = generateSixDigit()
      try {
        await mailer.send({
          to: address,
          subject: `Glamzone verification code: ${code}`,
          ...brandedEmail({
            title: 'Confirm your new email address',
            intro: 'Enter this code in Glamzone (Settings → Account recovery) to make this the owner’s registered recovery email.',
            code,
            expiry: `The code expires in ${CODE_TTL_MINUTES} minutes.`,
            notes: ['If you did not ask for this, ignore this email.']
          })
        })
      } catch (err) {
        throw new AppError('EMAIL_FAILED', err.message)
      }
      pendingEmailChange.set(user.id, { email: address, codeHash: hashCode(code), expiresAt: now() + CODE_TTL_MS, attempts: 0 })
      return { sentTo: maskEmail(address), expiresInMinutes: CODE_TTL_MINUTES }
    },

    confirmEmailChange(db, user, { code }) {
      const pending = pendingEmailChange.get(user.id)
      checkPending(pending, code, () => pendingEmailChange.delete(user.id))
      pendingEmailChange.delete(user.id)
      const old = getUserById(db, user.id).email
      db.transaction(() => {
        db.prepare('UPDATE users SET email = ?, email_verified_at = ?, updated_at = ? WHERE id = ?').run(pending.email, iso(), iso(), user.id)
        db.prepare("UPDATE password_reset_tokens SET invalidated_at = ?, invalidated_reason = 'email_changed' WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL").run(iso(), user.id)
        audit(db, user, 'auth.email_changed', { entityType: 'user', entityId: user.id, details: { from: maskEmail(old), to: maskEmail(pending.email) } })
      })()
      if (old) {
        sendInBackground(
          db,
          {
            to: old,
            subject: 'Your Glamzone email address was changed',
            text: `The registered email for the Glamzone Salon Manager owner account "${user.username}" was changed to ${maskEmail(pending.email)} at ${pkTime(now())} (Pakistan time).\n\nIf this was not you, sign in on the salon computer (use your recovery key if needed) and change it back.`
          },
          'auth.notice_email_failed',
          { entityType: 'user', entityId: user.id }
        )
      }
      return { email: pending.email }
    },

    /** Tests: wait for background emails. */
    idle: () => Promise.all([...inFlight]),
    /** Tests: the limiters, to show they reset. */
    limits
  }

  async function saveAccount(address, appPassword) {
    const addr = normalizeEmail(address, 'Sending email address')
    const pass = secret(appPassword, { label: 'App Password' }).replace(/\s+/g, '') // Google shows it in groups of 4
    if (pass.length < 8) throw validationError('The App Password is too short. Google App Passwords have 16 letters.')
    limits.mailTest.fail()
    try {
      await mailer.verifyAccount(addr, pass)
    } catch (err) {
      throw new AppError('EMAIL_FAILED', err.message)
    }
    limits.mailTest.reset()
    settings.save(addr, pass)
    return mailer.status()
  }

  async function requirePassword(db, user, currentPassword, failAction) {
    if (user.role !== ROLES.SUPER_ADMIN) throw new AppError('FORBIDDEN', 'Only the owner can change this.')
    const current = secret(currentPassword, { label: 'Current password' })
    if (!(await verifyPassword(current, getUserById(db, user.id).password_hash))) {
      audit(db, user, failAction, { entityType: 'user', entityId: user.id })
      throw validationError('Current password is incorrect.')
    }
  }

  return svc
}

// ------------------------------------------------------------------ branded emails

const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/**
 * A Glamzone-branded email: inline-styled HTML (no remote images, no tracking) plus the same content
 * as plain text for mail apps that show text only.
 * @returns {{ html: string, text: string }}
 */
export function brandedEmail({ title, intro, button = null, codeIntro = null, code = null, expiry = null, notes = [] }) {
  const text = [
    'GLAMZONE SALON MANAGER', '', title, '', intro, '',
    ...(button ? [`${button.label}:`, button.href, ''] : []),
    ...(code ? [codeIntro ?? 'Your code:', '', `    ${code}`, ''] : []),
    ...(expiry ? [expiry, ''] : []),
    ...notes.map((n) => `- ${n}`)
  ].join('\n')
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f8f5f1;font-family:Segoe UI,Arial,sans-serif;color:#231c25">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8f5f1;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e6e0e3">
<tr><td style="background:#342833;padding:22px 28px">
  <div style="font-size:20px;font-weight:700;color:#ffffff;letter-spacing:.02em">Glamzone</div>
  <div style="font-size:12px;color:#d9cbc5;letter-spacing:.08em;text-transform:uppercase">Salon Manager</div>
</td></tr>
<tr><td style="padding:28px">
  <h1 style="margin:0 0 12px;font-size:22px;color:#231c25">${escHtml(title)}</h1>
  <p style="margin:0 0 20px;font-size:15px;line-height:1.55;color:#4a4049">${escHtml(intro)}</p>
  ${button ? `<p style="margin:0 0 22px"><a href="${escHtml(button.href)}" style="display:inline-block;background:#342833;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:9px">${escHtml(button.label)}</a></p>` : ''}
  ${code ? `<p style="margin:0 0 8px;font-size:14px;color:#4a4049">${escHtml(codeIntro ?? 'Your code:')}</p>
  <div style="font-size:32px;font-weight:700;letter-spacing:.35em;color:#231c25;background:#f7f2f5;border:1px solid #e9dbe3;border-radius:10px;padding:14px 18px;display:inline-block;font-family:Consolas,monospace">${escHtml(code)}</div>` : ''}
  ${expiry ? `<p style="margin:20px 0 0;font-size:14px;color:#231c25"><strong>${escHtml(expiry)}</strong></p>` : ''}
  ${notes.length ? `<ul style="margin:18px 0 0;padding-left:18px;font-size:13px;line-height:1.6;color:#6b6069">${notes.map((n) => `<li>${escHtml(n)}</li>`).join('')}</ul>` : ''}
</td></tr>
<tr><td style="padding:16px 28px;background:#faf7f8;border-top:1px solid #efe7eb;font-size:12px;color:#8a7f88">Sent by Glamzone Salon Manager from the salon computer. This mailbox is not monitored.</td></tr>
</table></td></tr></table></body></html>`
  return { html, text }
}
