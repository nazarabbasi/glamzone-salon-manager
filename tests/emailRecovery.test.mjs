/**
 * First-run setup with email verification, email password recovery, registered-email changes,
 * the sending account, the recovery-key file and reset links — through the real router.
 *
 * SMTP is replaced by a recording stand-in, except in the last group, where the REAL nodemailer
 * talks SMTP to a small local test server (proves the sending code end to end, on this computer).
 * Delivery through Gmail itself can only be proven by the owner with a real account (see report).
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { readFileSync } from 'node:fs'
import nodemailer from 'nodemailer'
import { createTestApp, ok, codeFromEmail, resetTokenFromEmail, setupOwnerCall, TEST_OWNER_EMAIL, TEST_SENDER, createAdminAccount } from './helpers.mjs'
import { RESET_REQUEST_REPLY, canonicalCode, generateCode, hashCode, maskEmail, hashResetCode } from '../src/main/services/emailAuth.js'
import { resetCodeFromArgs } from '../src/main/security/resetLink.js'
import { verifyRecoveryKey } from '../src/main/security/recoveryKey.js'

const OWNER = 1
const ADMIN = 2
const OTHER = 3
const DETAILS = { username: 'nazar', displayName: 'Nazar Abbasi', password: 'Glamzone2026' }
const MIN = 60_000
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res.data)}`), res.error)
/** The text of a received SMTP message, with quoted-printable soft breaks and escapes decoded. */
const decodeQp = (s) => s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
const auditRows = (db, action) => db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id').all(action)
const dbText = (db) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n')

/** Owner set up (email verified), one employee with a CNIC, owner signed in on window OWNER. */
async function ownerApp(opts) {
  const app = await createTestApp(opts)
  const setup = ok(await setupOwnerCall(app, OWNER, DETAILS))
  const cat = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
  ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: cat, price: '1500' }))
  const roles = ok(await app.call(OWNER, 'jobRoles:list', {}))
  const roleId = (roles.find((r) => r.name === 'Stylist') ?? ok(await app.call(OWNER, 'jobRoles:create', { name: 'Stylist' }))).id
  const services = ok(await app.call(OWNER, 'catalog:listServices', {})).map((s) => s.id)
  const hina = ok(await app.call(OWNER, 'staff:create', { fullName: 'Hina', cnic: '35202-1234567-1', jobRoleId: roleId, serviceIds: services }))
  app.outbox.length = 0
  return { app, recoveryKey: setup.recoveryKey, hina }
}

async function requestCode(app, email = TEST_OWNER_EMAIL) {
  const before = app.outbox.length
  ok(await app.call(OTHER, 'auth:requestPasswordReset', { email }))
  await app.emailAuth.idle()
  return app.outbox.length > before ? codeFromEmail(app.outbox, email) : null
}

// ---------------------------------------------------------------------------------------------

describe('first-run setup: sending account and email verification', () => {
  test('nothing can be set up until the sending email account is connected and checked', async () => {
    const app = await createTestApp({ mail: 'unconfigured' })
    try {
      assert.deepEqual(ok(await app.call(OWNER, 'auth:mailStatus')).configured, false)
      assert.equal(err(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL })).code, 'EMAIL_NOT_CONFIGURED')

      // Gmail refuses a wrong App Password: nothing is saved.
      const bad = err(await app.call(OWNER, 'auth:setupMailAccount', { address: TEST_SENDER.address, appPassword: 'wrongpassword' }))
      assert.equal(bad.code, 'EMAIL_FAILED')
      assert.match(bad.message, /App Password/)
      assert.equal(ok(await app.call(OWNER, 'auth:mailStatus')).configured, false)

      // Correct: saved, protected by Windows (the file never contains the App Password).
      const st = ok(await app.call(OWNER, 'auth:setupMailAccount', TEST_SENDER))
      assert.equal(st.configured, true)
      assert.equal(st.address, TEST_SENDER.address)
      const file = readFileSync(`${app.dir}/mail-settings.json`, 'utf8')
      assert.ok(!file.includes('abcdefghijklmnop') && !file.includes('abcd efgh'), 'App Password must not be readable in the file')
      assert.ok(!dbText(app.db).includes('abcdefgh'), 'nothing about the App Password is in the database')
    } finally {
      app.cleanup()
    }
  })

  test('the owner account exists only after the emailed code is entered', async () => {
    const app = await createTestApp()
    try {
      const sent = ok(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: '  Nazar.Owner@Gmail.com ' }))
      assert.equal(sent.sentTo, maskEmail('nazar.owner@gmail.com'))
      assert.equal(app.db.prepare('SELECT COUNT(*) c FROM users').get().c, 0, 'no account before verification')
      assert.deepEqual(ok(await app.call(OWNER, 'auth:getSetupState')), { needsSetup: true })
      const code = codeFromEmail(app.outbox, 'nazar.owner@gmail.com')
      assert.ok(code)
      assert.match(code, /^\d{6}$/, 'six-digit verification code')
      assert.ok(!dbText(app.db).includes(code), 'the code is never stored')

      // Wrong code, and a code from another window, do not work.
      assert.equal(err(await app.call(OWNER, 'auth:setupOwner', { code: 'AAAAA-BBBBB' })).code, 'UNAUTHENTICATED')
      assert.equal(err(await app.call(OTHER, 'auth:setupOwner', { code })).code, 'EXPIRED')

      const res = ok(await app.call(OWNER, 'auth:setupOwner', { code: code.toLowerCase().replace('-', ' ') })) // typed loosely
      assert.equal(res.user.role, 'super_admin')
      assert.match(res.recoveryKey, /^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){7}$/)
      const row = app.db.prepare('SELECT * FROM users WHERE username = ?').get('nazar')
      assert.equal(row.email, 'nazar.owner@gmail.com')
      assert.ok(row.email_verified_at)
      assert.equal(row.is_active, 1)
      // Setup is over: the same code, or a new attempt, is refused.
      assert.equal(err(await app.call(OWNER, 'auth:setupOwner', { code })).code, 'CONFLICT')
      assert.equal(err(await app.call(OTHER, 'auth:setupStart', { ...DETAILS, username: 'intruder', email: 'x@y.com' })).code, 'CONFLICT')
      assert.equal(err(await app.call(OTHER, 'auth:setupMailAccount', TEST_SENDER)).code, 'CONFLICT')
      // After setup, the public status no longer shows the sending address.
      assert.deepEqual(ok(await app.call(OTHER, 'auth:mailStatus')), { configured: true })
      assert.equal(auditRows(app.db, 'auth.setup_owner').length, 1)
    } finally {
      app.cleanup()
    }
  })

  test('setup code: expires after 20 minutes, and 5 wrong codes cancel it', async () => {
    const app = await createTestApp()
    try {
      ok(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL }))
      const code = codeFromEmail(app.outbox, TEST_OWNER_EMAIL)
      app.clock.advance(21 * MIN)
      assert.equal(err(await app.call(OWNER, 'auth:setupOwner', { code })).code, 'EXPIRED')
      assert.equal(app.db.prepare('SELECT COUNT(*) c FROM users').get().c, 0)

      ok(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL }))
      const code2 = codeFromEmail(app.outbox, TEST_OWNER_EMAIL)
      for (let i = 0; i < 4; i++) assert.equal(err(await app.call(OWNER, 'auth:setupOwner', { code: 'AAAAA-BBBBB' })).code, 'UNAUTHENTICATED')
      assert.match(err(await app.call(OWNER, 'auth:setupOwner', { code: 'AAAAA-BBBBB' })).message, /Too many incorrect codes/)
      assert.equal(err(await app.call(OWNER, 'auth:setupOwner', { code: code2 })).code, 'EXPIRED', 'the right code no longer works either')
      assert.equal(app.db.prepare('SELECT COUNT(*) c FROM users').get().c, 0)
    } finally {
      app.cleanup()
    }
  })

  test('setup validation still applies, and a failed email send creates nothing', async () => {
    const app = await createTestApp()
    try {
      assert.equal(err(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, password: 'password', email: TEST_OWNER_EMAIL })).code, 'VALIDATION')
      assert.equal(err(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: 'not-an-email' })).code, 'VALIDATION')
      assert.equal(err(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL, role: 'admin' })).code, 'VALIDATION')
      assert.equal(err(await app.call(OWNER, 'auth:setupOwner', { ...DETAILS })).code, 'VALIDATION', 'the old one-step setup is gone')
      app.mailControl.fail = true
      const e = err(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL }))
      assert.equal(e.code, 'EMAIL_FAILED')
      assert.match(e.message, /internet/)
      assert.equal(app.db.prepare('SELECT COUNT(*) c FROM users').get().c, 0)
    } finally {
      app.cleanup()
    }
  })
})

// ---------------------------------------------------------------------------------------------

describe('forgot password by email', () => {
  test('same reply for registered and unknown addresses; only the registered one gets an email', async () => {
    const { app } = await ownerApp()
    try {
      const unknown = ok(await app.call(OTHER, 'auth:requestPasswordReset', { email: 'stranger@gmail.com' }))
      const known = ok(await app.call(OTHER, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL.toUpperCase() }))
      assert.deepEqual(unknown, known)
      assert.equal(known.message, RESET_REQUEST_REPLY)
      await app.emailAuth.idle()
      assert.equal(app.outbox.length, 1)
      const mail = app.outbox[0]
      assert.equal(mail.to, TEST_OWNER_EMAIL)
      const code = codeFromEmail(app.outbox, TEST_OWNER_EMAIL)
      assert.match(code, /^\d{6}$/, 'a six-digit code to type')
      // No link or button (owner decision 2026-11-23: Gmail disables glamzone:// links).
      assert.equal(resetTokenFromEmail(app.outbox, TEST_OWNER_EMAIL), null, 'no glamzone:// link in the email')
      assert.doesNotMatch(mail.text + mail.html, /glamzone:|<a\s|href=/i, 'no link or button at all')
      assert.ok(mail.html.includes('Reset your password') && mail.html.includes(code), 'branded HTML version with the code')
      assert.match(mail.text, /expires in 20 minutes/)
      assert.match(mail.text, /does not change your recovery key/)
      // Only hashes are stored (the never-sent token's hash; the code hash is salted with it).
      const token = app.db.prepare('SELECT * FROM password_reset_tokens').get()
      assert.match(token.token_hash, /^[0-9a-f]{64}$/)
      assert.equal(token.code_hash, hashResetCode(token.token_hash, code))
      assert.equal(Date.parse(token.expires_at) - Date.parse(token.created_at), 20 * MIN)
      // The Activity Log does not record the typed address.
      assert.ok(!dbText(app.db).includes('stranger@gmail.com'))
    } finally {
      app.cleanup()
    }
  })

  test('a reset changes ONLY the password: sessions end, recovery key and CNIC key stay, CNICs still open', async () => {
    const { app, recoveryKey, hina } = await ownerApp()
    try {
      const before = app.db.prepare('SELECT recovery_key_hash, email FROM users WHERE id = 1').get()
      const cnicKeyBefore = app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value
      const localKeysBefore = readFileSync(`${app.dir}/cnic-keys.json`, 'utf8')
      assert.ok(ok(await app.call(OWNER, 'auth:me')), 'owner signed in')
      // An Admin account exists too; it must be untouched.
      await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk' })

      const code = await requestCode(app)
      const res = ok(await app.call(OTHER, 'auth:resetPassword', { code, newPassword: 'NewSecret2027' }))
      assert.equal(res.username, 'nazar')

      assert.equal(ok(await app.call(OWNER, 'auth:me')), null, 'the owner’s existing session ended')
      assert.equal(err(await app.call(OWNER, 'auth:login', { username: 'nazar', password: 'Glamzone2026' })).code, 'UNAUTHENTICATED')
      ok(await app.call(OWNER, 'auth:login', { username: 'nazar', password: 'NewSecret2027' }))

      const after = app.db.prepare('SELECT recovery_key_hash, email FROM users WHERE id = 1').get()
      assert.deepEqual(after, before, 'recovery key and email unchanged')
      assert.equal(await verifyRecoveryKey(recoveryKey, after.recovery_key_hash), true, 'the recovery key still works')
      assert.equal(app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value, cnicKeyBefore, 'CNIC seal unchanged')
      assert.equal(readFileSync(`${app.dir}/cnic-keys.json`, 'utf8'), localKeysBefore, 'CNIC key on this computer unchanged')
      assert.equal(ok(await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: 'NewSecret2027' })).cnic, '35202-1234567-1')
      assert.equal(ok(await app.call(OWNER, 'staff:cnicStatus', {})).state, 'ready')

      assert.equal(auditRows(app.db, 'auth.password_reset_email').length, 1)
      await app.emailAuth.idle()
      assert.ok(app.outbox.some((m) => m.subject === 'Your Glamzone password was changed' && m.to === TEST_OWNER_EMAIL), 'security notice sent')
    } finally {
      app.cleanup()
    }
  })

  test('codes are single-use, expire after 20 minutes, and only the newest one works', async () => {
    const { app } = await ownerApp()
    try {
      const first = await requestCode(app)
      ok(await app.call(OTHER, 'auth:resetPassword', { code: first, newPassword: 'NewSecret2027' }))
      // Reused.
      assert.match(err(await app.call(OTHER, 'auth:resetPassword', { code: first, newPassword: 'Another2028' })).message, /already been used/)

      // Expired (manual entry, typed without the dash in lower case).
      const second = await requestCode(app)
      app.clock.advance(20 * MIN + 1000)
      assert.match(err(await app.call(OTHER, 'auth:resetPassword', { code: second.replace('-', '').toLowerCase(), newPassword: 'Another2028' })).message, /expired/)

      // Superseded: a newer email cancels the older one. A typed code is only ever compared with the
      // newest email, so the older email's code is simply "not correct".
      const third = await requestCode(app)
      const fourth = await requestCode(app)
      assert.notEqual(third, fourth)
      if (third !== fourth) assert.match(err(await app.call(OTHER, 'auth:resetPassword', { code: third, newPassword: 'Another2028' })).message, /not correct/)
      // Manual entry of the newest code, as typed from a phone: works.
      ok(await app.call(OTHER, 'auth:resetPassword', { code: ` ${fourth.toLowerCase()} `, newPassword: 'Another2028' }))
      ok(await app.call(OWNER, 'auth:login', { username: 'nazar', password: 'Another2028' }))
      // Password rules still apply.
      const fifth = await requestCode(app)
      assert.equal(err(await app.call(OTHER, 'auth:resetPassword', { code: fifth, newPassword: 'short' })).code, 'VALIDATION')
      const reasons = auditRows(app.db, 'auth.password_reset_failed').map((r) => JSON.parse(r.details).reason)
      assert.deepEqual(reasons, ['already_used', 'expired', 'wrong_code'])
    } finally {
      app.cleanup()
    }
  })

  test('rate limits: 3 requests per 15 minutes; 5 wrong codes lock and cancel outstanding codes', async () => {
    const { app } = await ownerApp()
    try {
      for (let i = 0; i < 3; i++) ok(await app.call(OTHER, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL }))
      assert.equal(err(await app.call(OTHER, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL })).code, 'LOCKED')
      assert.equal(err(await app.call(OTHER, 'auth:requestPasswordReset', { email: 'other@x.com' })).code, 'LOCKED', 'the limit is not per address')
      app.clock.advance(16 * MIN)
      const code = await requestCode(app)
      for (let i = 0; i < 5; i++) {
        const e = err(await app.call(OTHER, 'auth:resetPassword', { code: generateCode(), newPassword: 'NewSecret2027' }))
        assert.equal(e.code, 'UNAUTHENTICATED')
      }
      assert.equal(err(await app.call(OTHER, 'auth:resetPassword', { code, newPassword: 'NewSecret2027' })).code, 'LOCKED')
      app.clock.advance(16 * MIN)
      assert.match(err(await app.call(OTHER, 'auth:resetPassword', { code, newPassword: 'NewSecret2027' })).message, /no longer valid/, 'cancelled after too many attempts')
      ok(await app.call(OWNER, 'auth:login', { username: 'nazar', password: 'Glamzone2026' }))
    } finally {
      app.cleanup()
    }
  })

  test('at most 5 reset emails per hour are sent (counted in the database)', async () => {
    const { app } = await ownerApp()
    try {
      let sent = 0
      for (let i = 0; i < 7; i++) {
        if (await requestCode(app)) sent++ // requests at minute 0, 6, 12 … 36
        app.clock.advance(6 * MIN) // stays under the 3-per-15-minutes request limit
      }
      assert.equal(sent, 5, 'five within the hour; the 6th and 7th are not sent')
      assert.equal(auditRows(app.db, 'auth.password_reset_requested').filter((r) => JSON.parse(r.details).reason === 'hourly_limit').length, 2)
      app.clock.advance(19 * MIN) // minute 61: the first email is now more than an hour old
      assert.ok(await requestCode(app), 'sending resumes as the hour moves on')
    } finally {
      app.cleanup()
    }
  })

  test('a reset clears a login lockout; email is unavailable when not set up (recovery key still works)', async () => {
    const { app, recoveryKey } = await ownerApp()
    try {
      for (let i = 0; i < 5; i++) await app.call(OTHER, 'auth:login', { username: 'nazar', password: 'Wrong12345' })
      assert.equal(err(await app.call(OTHER, 'auth:login', { username: 'nazar', password: 'Glamzone2026' })).code, 'LOCKED')
      const code = await requestCode(app)
      ok(await app.call(OTHER, 'auth:resetPassword', { code, newPassword: 'NewSecret2027' }))
      ok(await app.call(OTHER, 'auth:login', { username: 'nazar', password: 'NewSecret2027' }))

      // Email account removed from this computer (e.g. restored on a new PC): the recovery key is the fallback.
      app.mailSettings.clear()
      assert.equal(err(await app.call(ADMIN, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL })).code, 'EMAIL_NOT_CONFIGURED')
      const rec = ok(await app.call(ADMIN, 'auth:recoverOwner', { recoveryKey, newPassword: 'ViaKey2028' }))
      assert.ok(rec.recoveryKey && rec.recoveryKey !== recoveryKey, 'a used recovery key is replaced (unchanged behaviour)')
      ok(await app.call(OTHER, 'auth:login', { username: 'nazar', password: 'ViaKey2028' }))
    } finally {
      app.cleanup()
    }
  })

  test('changing the login password leaves the recovery key and CNIC key alone', async () => {
    const { app, recoveryKey, hina } = await ownerApp()
    try {
      const cnicKeyBefore = app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value
      ok(await app.call(OWNER, 'auth:changePassword', { currentPassword: 'Glamzone2026', newPassword: 'Changed2027' }))
      assert.equal(await verifyRecoveryKey(recoveryKey, app.db.prepare('SELECT recovery_key_hash h FROM users WHERE id = 1').get().h), true)
      assert.equal(app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value, cnicKeyBefore)
      assert.equal(ok(await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: 'Changed2027' })).cnic, '35202-1234567-1')
    } finally {
      app.cleanup()
    }
  })
})

// ---------------------------------------------------------------------------------------------

describe('registered email, sending account, recovery-key file and links', () => {
  test('changing the registered email: password + code to the new address; old address told; old codes cancelled', async () => {
    const { app } = await ownerApp()
    try {
      const pending = await requestCode(app)
      assert.equal(err(await app.call(OWNER, 'auth:startEmailChange', { currentPassword: 'nope', newEmail: 'new@gmail.com' })).code, 'VALIDATION')
      assert.equal(auditRows(app.db, 'auth.email_change_failed').length, 1)
      ok(await app.call(OWNER, 'auth:startEmailChange', { currentPassword: 'Glamzone2026', newEmail: 'New.Owner@gmail.com' }))
      const code = codeFromEmail(app.outbox, 'new.owner@gmail.com')
      assert.equal(err(await app.call(OWNER, 'auth:confirmEmailChange', { code: 'AAAAA-BBBBB' })).code, 'UNAUTHENTICATED')
      assert.equal(ok(await app.call(OWNER, 'auth:recoveryEmail')).email, TEST_OWNER_EMAIL, 'unchanged until confirmed')
      ok(await app.call(OWNER, 'auth:confirmEmailChange', { code }))
      assert.equal(ok(await app.call(OWNER, 'auth:recoveryEmail')).email, 'new.owner@gmail.com')
      await app.emailAuth.idle()
      assert.ok(app.outbox.some((m) => m.to === TEST_OWNER_EMAIL && /email address was changed/.test(m.subject)), 'old address notified')
      assert.match(err(await app.call(OTHER, 'auth:resetPassword', { code: pending, newPassword: 'NewSecret2027' })).message, /no longer valid/)
      // The old address no longer gets reset emails; the new one does.
      app.clock.advance(16 * MIN)
      assert.equal(await requestCode(app, TEST_OWNER_EMAIL), null)
      assert.ok(await requestCode(app, 'new.owner@gmail.com'))
      const log = auditRows(app.db, 'auth.email_changed')
      assert.equal(log.length, 1)
      assert.ok(!log[0].details.includes('new.owner@gmail.com'), 'addresses are masked in the log')
    } finally {
      app.cleanup()
    }
  })

  test('owner can change the sending account (password + mail-server check) and send a test email; Admins cannot', async () => {
    const { app } = await ownerApp()
    try {
      assert.equal(err(await app.call(OWNER, 'auth:changeMailAccount', { currentPassword: 'Glamzone2026', address: 'other@gmail.com', appPassword: 'wrongpassword' })).code, 'EMAIL_FAILED')
      assert.equal(ok(await app.call(OWNER, 'auth:recoveryEmail')).mail.address, TEST_SENDER.address, 'unchanged after a failed check')
      ok(await app.call(OWNER, 'auth:changeMailAccount', { currentPassword: 'Glamzone2026', address: 'other@gmail.com', appPassword: 'qrst uvwx yzab cdef' }))
      assert.equal(ok(await app.call(OWNER, 'auth:recoveryEmail')).mail.address, 'other@gmail.com')
      const test = ok(await app.call(OWNER, 'auth:sendTestEmail'))
      assert.equal(test.sentTo, maskEmail(TEST_OWNER_EMAIL))
      assert.equal(app.outbox.at(-1).via.user, 'other@gmail.com')

      await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
      ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
      ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Desk2026safe' }))
      for (const ch of ['auth:recoveryEmail', 'auth:startEmailChange', 'auth:confirmEmailChange', 'auth:changeMailAccount', 'auth:sendTestEmail', 'auth:saveRecoveryKeyFile']) {
        assert.equal(err(await app.call(ADMIN, ch, {})).code, 'FORBIDDEN', ch)
      }
    } finally {
      app.cleanup()
    }
  })

  test('recovery-key file: only the current key can be saved; the file explains safe storage', async () => {
    const { app, recoveryKey } = await ownerApp()
    try {
      assert.equal(err(await app.call(OWNER, 'auth:saveRecoveryKeyFile', { recoveryKey: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH' })).code, 'VALIDATION')
      assert.equal(err(await app.call(OWNER, 'auth:saveRecoveryKeyFile', { recoveryKey: 'just some text' })).code, 'VALIDATION')
      assert.equal(app.savedKeyFiles.length, 0)
      const res = ok(await app.call(OWNER, 'auth:saveRecoveryKeyFile', { recoveryKey }))
      assert.equal(res.saved, true)
      const file = app.savedKeyFiles[0]
      assert.match(file.defaultName, /^Glamzone-recovery-key-\d{4}-\d{2}-\d{2}\.txt$/)
      assert.ok(file.content.includes(recoveryKey))
      assert.match(file.content, /DELETE this file/)
      assert.equal(auditRows(app.db, 'auth.recovery_key_file_saved').length, 1)
      assert.ok(!dbText(app.db).includes(recoveryKey), 'the key is not in the database or log')
    } finally {
      app.cleanup()
    }
  })

  // Reset emails no longer contain a link (owner decision 2026-11-23); glamzone:// links from older
  // emails are still read safely, so the link parsing and the one-time hand-over stay tested.
  test('reset links from older emails: only glamzone://reset?token=… (or ?code=…) is accepted, and it is handed over once', async () => {
    const T = 'a'.repeat(21) + '_-' + 'B9'.repeat(10)
    assert.equal(resetCodeFromArgs(['electron.exe', 'C:\\app', `glamzone://reset?token=${T}`]), T)
    assert.equal(resetCodeFromArgs([`glamzone://reset/?token=${T}/`]), T)
    assert.equal(resetCodeFromArgs(['glamzone://reset?code=ABCDE-FGH23']), 'ABCDE-FGH23', 'older links still read')
    for (const bad of ['glamzone://reset?token=short', `glamzone://evil?token=${T}`, `https://x.com/?token=${T}`, `glamzone://reset?token=${T}&x=<script>`, 'glamzone://reset?code=ABC']) {
      assert.equal(resetCodeFromArgs([bad]), null, bad)
    }
    const { app } = await ownerApp()
    try {
      app.openResetLink(resetCodeFromArgs([`glamzone://reset?token=${T}`]))
      const fromLink = ok(await app.call(OTHER, 'auth:takeResetLink'))
      assert.equal(fromLink, T)
      assert.equal(ok(await app.call(OTHER, 'auth:takeResetLink')), null, 'only once')
      // A token that does not belong to a current reset email is refused.
      assert.match(err(await app.call(OTHER, 'auth:resetPassword', { token: fromLink, newPassword: 'NewSecret2027' })).message, /no longer valid|not correct|expired/)
    } finally {
      app.cleanup()
    }
  })
})

// ---------------------------------------------------------------------------------------------

/**
 * A tiny SMTP server on 127.0.0.1 (no TLS) that accepts AUTH PLAIN/LOGIN for one account and keeps
 * received messages — so the REAL nodemailer code path is exercised over a real socket.
 */
function startSmtpSink({ user, pass }) {
  const received = []
  const server = createServer((sock) => {
    sock.setEncoding('utf8')
    let buf = ''
    let mode = 'cmd'
    let data = ''
    let msg = { rcpt: [] }
    let loginStep = null
    let loginUser = null
    const say = (l) => sock.write(l + '\r\n')
    say('220 glamzone-test ESMTP')
    sock.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (mode === 'data') {
          if (line === '.') {
            received.push({ ...msg, data })
            msg = { rcpt: [] }
            data = ''
            mode = 'cmd'
            say('250 OK queued')
          } else data += (line.startsWith('..') ? line.slice(1) : line) + '\n'
          continue
        }
        if (loginStep === 'user') {
          loginUser = Buffer.from(line, 'base64').toString()
          loginStep = 'pass'
          say('334 UGFzc3dvcmQ6')
          continue
        }
        if (loginStep === 'pass') {
          loginStep = null
          say(loginUser === user && Buffer.from(line, 'base64').toString() === pass ? '235 Authenticated' : '535 5.7.8 Username and Password not accepted')
          continue
        }
        const [verb, ...rest] = line.split(' ')
        const arg = rest.join(' ')
        switch (verb.toUpperCase()) {
          case 'EHLO':
            say('250-glamzone-test')
            say('250 AUTH PLAIN LOGIN')
            break
          case 'AUTH': {
            const [mech, initial] = arg.split(' ')
            if (mech.toUpperCase() === 'PLAIN') {
              const [, u, p] = Buffer.from(initial, 'base64').toString().split('\0')
              say(u === user && p === pass ? '235 Authenticated' : '535 5.7.8 Username and Password not accepted')
            } else {
              loginStep = 'user'
              say('334 VXNlcm5hbWU6')
            }
            break
          }
          case 'MAIL':
            msg.from = arg
            say('250 OK')
            break
          case 'RCPT':
            msg.rcpt.push(arg)
            say('250 OK')
            break
          case 'DATA':
            mode = 'data'
            say('354 End data with <CR><LF>.<CR><LF>')
            break
          case 'RSET':
          case 'NOOP':
            say('250 OK')
            break
          case 'QUIT':
            say('221 Bye')
            sock.end()
            break
          default:
            say('502 Command not implemented')
        }
      }
    })
    sock.on('error', () => {})
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, received, close: () => new Promise((r) => server.close(r)) })))
}

describe('real SMTP path (nodemailer → local SMTP server)', () => {
  let smtp
  before(async () => (smtp = await startSmtpSink({ user: TEST_SENDER.address, pass: 'abcdefghijklmnop' })))
  after(() => smtp.close())

  test('connect account, verify setup email, reset password — all over real SMTP', async () => {
    const app = await createTestApp({
      mail: { host: '127.0.0.1', port: smtp.port, secure: false, ignoreTLS: true },
      createTransport: (opts) => nodemailer.createTransport(opts)
    })
    try {
      // Wrong App Password: the server refuses AUTH, Glamzone explains, nothing is saved.
      const bad = err(await app.call(OWNER, 'auth:setupMailAccount', { address: TEST_SENDER.address, appPassword: 'zzzzzzzzzzzzzzzz' }))
      assert.match(bad.message, /App Password/)
      assert.equal(ok(await app.call(OWNER, 'auth:mailStatus')).configured, false)
      ok(await app.call(OWNER, 'auth:setupMailAccount', TEST_SENDER))

      ok(await app.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL }))
      const setupMail = smtp.received.at(-1)
      assert.deepEqual(setupMail.rcpt, [`TO:<${TEST_OWNER_EMAIL}>`])
      assert.match(setupMail.from, new RegExp(TEST_SENDER.address.replace('.', '\\.')))
      const code = /^ {4}(\d{6})\s*$/m.exec(decodeQp(setupMail.data))[1]
      assert.match(setupMail.data, /Subject: Glamzone verification code/)
      ok(await app.call(OWNER, 'auth:setupOwner', { code }))

      ok(await app.call(OTHER, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL }))
      await app.emailAuth.idle()
      const resetMail = smtp.received.at(-1)
      assert.match(resetMail.data, /Subject: Reset your Glamzone password/)
      assert.doesNotMatch(decodeQp(resetMail.data), /glamzone:/, 'no link in the delivered email')
      const resetCode = /^ {4}(\d{6})\s*$/m.exec(decodeQp(resetMail.data))[1]
      ok(await app.call(OTHER, 'auth:resetPassword', { code: resetCode, newPassword: 'OverSmtp2027' }))
      ok(await app.call(OTHER, 'auth:login', { username: 'nazar', password: 'OverSmtp2027' }))
      await app.emailAuth.idle()
      assert.match(smtp.received.at(-1).data, /Subject: Your Glamzone password was changed/)
    } finally {
      app.cleanup()
    }
  })

  test('mail server unreachable: setup says so and creates nothing', async () => {
    const closed = await new Promise((r) => {
      const s = createServer().listen(0, '127.0.0.1', () => {
        const p = s.address().port
        s.close(() => r(p))
      })
    })
    const down = await createTestApp({ mail: { host: '127.0.0.1', port: closed, secure: false, ignoreTLS: true }, createTransport: (o) => nodemailer.createTransport(o) })
    try {
      down.mailSettings.save(TEST_SENDER.address, 'abcdefghijklmnop')
      const e = err(await down.call(OWNER, 'auth:setupStart', { ...DETAILS, email: TEST_OWNER_EMAIL }))
      assert.equal(e.code, 'EMAIL_FAILED')
      assert.match(e.message, /internet/)
      assert.equal(down.db.prepare('SELECT COUNT(*) c FROM users').get().c, 0)
    } finally {
      down.cleanup()
    }
  })
})

describe('reset email delivery failure', () => {
  test('same reply to the requester; the failure is recorded in the Activity Log', async () => {
    const { app } = await ownerApp()
    try {
      app.mailControl.fail = true
      const res = ok(await app.call(OTHER, 'auth:requestPasswordReset', { email: TEST_OWNER_EMAIL }))
      assert.equal(res.message, RESET_REQUEST_REPLY)
      await app.emailAuth.idle()
      const failed = auditRows(app.db, 'auth.password_reset_email_failed')
      assert.equal(failed.length, 1)
      assert.match(JSON.parse(failed[0].details).reason, /internet/)
    } finally {
      app.cleanup()
    }
  })
})
