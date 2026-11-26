import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, closeDatabase } from '../src/main/db/database.js'
import { createRouter } from '../src/main/ipc/router.js'
import { registerAllRoutes } from '../src/main/ipc/routes/index.js'
import { createSessionStore } from '../src/main/security/sessions.js'
import { idleTimeoutMs } from '../src/main/services/settings.js'
import { createBackupManager } from '../src/main/backup/manager.js'
import { MIGRATIONS } from '../src/main/db/migrations/index.js'
import { runMigrations } from '../src/main/db/migrate.js'
import Database from 'better-sqlite3'
import { verifyPassword, hashPassword } from '../src/main/security/password.js'
import { createCnicKeyring } from '../src/main/security/cnic.js'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { createFingerprintStore } from '../src/main/security/fingerprintStore.js'
import { createFingerprintService } from '../src/main/services/fingerprints.js'
import { createSimMatcher, simDecodePng } from './fingerprintSim.mjs'
import { createMailSettingsStore } from '../src/main/security/mailSettings.js'
import { createMailer } from '../src/main/services/mailer.js'
import { createEmailAuth } from '../src/main/services/emailAuth.js'

/** The owner email used by tests unless a test passes its own. */
export const TEST_OWNER_EMAIL = 'owner@glamzone-salon.test'
export const TEST_SENDER = { address: 'glamzone.sender@gmail.com', appPassword: 'abcd efgh ijkl mnop' }

/**
 * Stand-in for nodemailer: records every email instead of sending it. `control.fail` makes sending
 * fail like an unreachable server; the App Password "wrong-password" is refused like Gmail does.
 */
export function recordingTransport(outbox, control = {}) {
  return (opts) => ({
    async verify() {
      if (control.fail) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      if (opts.auth?.pass === 'wrongpassword') throw Object.assign(new Error('535 5.7.8 Username and Password not accepted'), { code: 'EAUTH' })
      return true
    },
    async sendMail(msg) {
      if (control.fail) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      outbox.push({ ...msg, via: { host: opts.host, user: opts.auth?.user } })
      return { messageId: `<test-${outbox.length}@glamzone>` }
    },
    close() {}
  })
}

/** The six-digit code in the newest email to `to` (or null): shown on its own indented line. */
export function codeFromEmail(outbox, to) {
  const msg = [...outbox].reverse().find((m) => m.to === to)
  return msg ? (/^ {4}(\d{6})$/m.exec(msg.text)?.[1] ?? null) : null
}

/** The one-time token of the glamzone://reset link in the newest email to `to` (or null). */
export function resetTokenFromEmail(outbox, to) {
  const msg = [...outbox].reverse().find((m) => m.to === to)
  return msg ? (/glamzone:\/\/reset\?token=([A-Za-z0-9_-]{43})/.exec(msg.text)?.[1] ?? null) : null
}

/**
 * First-run owner setup through the real routes: details + email → emailed code → verified account.
 * Returns the final router response (so tests can use ok()/err() on it as before).
 */
export async function setupOwnerCall(app, sender, { email = TEST_OWNER_EMAIL, ...details }) {
  const start = await app.call(sender, 'auth:setupStart', { ...details, email })
  if (!start.ok) return start
  return app.call(sender, 'auth:setupOwner', { code: codeFromEmail(app.outbox, email) })
}

/**
 * Creates a fresh, migrated database in a temporary folder. Call cleanup() when done.
 * legacy: { upTo, seed(db) } — first build the database as an older version of Glamzone left it
 * (migrations 1..upTo, then seed() adds that version's data), then open it like the app does,
 * which applies the newer migrations.
 */
export async function createTestDb({ legacy } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'glamzone-test-'))
  const file = join(dir, 'test.db')
  if (legacy) {
    const old = new Database(file)
    old.pragma('foreign_keys = ON')
    runMigrations(old, MIGRATIONS.slice(0, legacy.upTo))
    legacy.seed?.(old)
    old.close()
  }
  const result = await openDatabase(file, { backupDir: join(dir, 'backups') })
  return {
    ...result,
    dir,
    file,
    cleanup() {
      closeDatabase(this.db) // `db` may have been replaced by a test that reopened the file
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) // Windows may hold a just-written file briefly
    }
  }
}

/**
 * Stand-in for Windows DPAPI (Electron safeStorage): data protected by one "computer" can only be
 * opened by that same computer. Different names = different computers.
 */
export function computerProtector(name = 'computer-A') {
  const key = createHash('sha256').update('test-dpapi:' + name).digest()
  return {
    isAvailable: () => true,
    encrypt(buf) {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const ct = Buffer.concat([c.update(buf), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), ct])
    },
    decrypt(buf) {
      const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
      d.setAuthTag(buf.subarray(12, 28))
      return Buffer.concat([d.update(buf.subarray(28)), d.final()])
    }
  }
}

/**
 * A complete backend (database + sessions + router with all real routes), without Electron.
 * `call(senderId, channel, payload)` goes through exactly the same router as the app's IPC.
 * The session clock is controllable via `clock.advance(ms)`.
 */
export async function createTestApp({ backupOptions = {}, computer = 'computer-A', legacy, mail = 'configured', createTransport } = {}) {
  const t = await createTestDb({ legacy })
  // CNIC key ring, exactly as in the app; only Windows DPAPI is replaced by computerProtector().
  const cnicKeys = createCnicKeyring({ protector: computerProtector(computer), keyFile: join(t.dir, 'cnic-keys.json'), logger: { error() {} } })
  let offset = 0
  const clock = { now: () => Date.now() + offset, advance: (ms) => (offset += ms) }
  let current = t.db
  const sessions = createSessionStore({ now: clock.now, getIdleTimeoutMs: () => idleTimeoutMs(current) }) // same wiring as the app
  const silent = { error() {} }
  const savedFiles = []
  const printed = [] // receipts sent to the (stand-in) printer
  const previews = []
  // Stand-ins for the Windows folder/file dialogs: tests set what the user "chose".
  const dialogs = { folder: null, file: null }
  let router
  const backups = createBackupManager({
    getDb: () => current,
    dbFile: t.file,
    localDir: join(t.dir, 'backups'),
    workDir: join(t.dir, 'restore-work'),
    appVersion: 'test',
    maxSchemaVersion: MIGRATIONS.length,
    openDatabase: (file) => openDatabase(file, { backupDir: join(t.dir, 'backups') }),
    closeDatabase,
    onDatabaseReplaced: (next) => {
      current = next
      router.setDatabase(next)
      fingerprints.onDatabaseReplaced(next)
    },
    sessions,
    setMaintenance: (msg) => router.setMaintenance(msg),
    verifyPassword,
    ...backupOptions
  })
  // Fingerprint attendance: the real service and encrypted template store; only the reader's PNG and
  // the SourceAFIS matcher are simulated (tests/fingerprintSim.mjs).
  const simMatcher = createSimMatcher()
  const templateFile = join(t.dir, 'fingerprint-templates.json')
  const fingerprints = createFingerprintService({
    store: createFingerprintStore({ file: templateFile, protector: computerProtector(computer), logger: silent }),
    matcher: simMatcher,
    decodePng: simDecodePng,
    now: clock.now,
    logger: silent
  })
  // Account emails: the real settings store (Windows protection simulated), mailer and email
  // service; only SMTP is replaced (recording stand-in, or a local SMTP server via createTransport).
  const outbox = []
  const mailControl = { fail: false }
  const mailSettings = createMailSettingsStore({
    file: join(t.dir, 'mail-settings.json'),
    protector: computerProtector(computer),
    logger: silent,
    ...(typeof mail === 'object' ? { server: mail } : {})
  })
  if (mail === 'configured') mailSettings.save(TEST_SENDER.address, TEST_SENDER.appPassword.replace(/\s+/g, ''))
  const emailAuth = createEmailAuth({
    settings: mailSettings,
    mailer: createMailer({ settings: mailSettings, createTransport: createTransport ?? recordingTransport(outbox, mailControl) }),
    now: clock.now,
    logger: silent
  })
  const savedKeyFiles = []
  let resetLink = null
  const printers = [{ name: 'POS-80 Thermal', displayName: 'POS-80 Thermal', description: '' }, { name: 'Jammed Printer', displayName: 'Jammed Printer', description: '' }]
  router = createRouter({
    db: t.db,
    sessions,
    logger: silent,
    env: {
      getAppInfo: () => ({ version: 'test', database: { file: t.file, schemaVersion: t.schemaVersion } }),
      // Stands in for the Windows save dialog: records what would have been written.
      // Stand-ins for Windows printing (see src/main/ipc/index.js for the real ones).
      listPrinters: async () => printers,
      printHtml: async ({ html, printerName, copies, widthMm }) => {
        if (!printers.some((p) => p.name === printerName)) throw new Error(`the printer "${printerName}" is not installed on this computer.`)
        if (printerName === 'Jammed Printer') throw new Error('Windows reported: failed.')
        printed.push({ html, printerName, copies, widthMm })
      },
      previewHtml: async ({ html, title }) => previews.push({ html, title }),
      saveTextFile: async ({ defaultName, content }) => {
        savedFiles.push({ defaultName, content })
        return { saved: true, fileName: defaultName }
      },
      emailAuth,
      saveRecoveryKeyFile: async ({ defaultName, content }) => {
        savedKeyFiles.push({ defaultName, content })
        return { saved: true, fileName: defaultName }
      },
      takeResetLink: () => {
        const code = resetLink
        resetLink = null
        return code
      },
      backups,
      cnicKeys,
      fingerprints,
      chooseFolder: async () => dialogs.folder,
      chooseBackupFile: async () => dialogs.file
    }
  })
  registerAllRoutes(router)
  return {
    ...t,
    // The open database (a restore replaces it).
    get db() {
      return current
    },
    set db(v) {
      current = v
    },
    backups,
    cnicKeys,
    fingerprints,
    simMatcher,
    templateFile,
    dialogs,
    router,
    sessions,
    clock,
    savedFiles,
    printed,
    previews,
    outbox,
    mailControl,
    mailSettings,
    emailAuth,
    savedKeyFiles,
    /** Simulate a glamzone://reset link opened on this computer (main/index.js hands it over). */
    openResetLink: (code) => (resetLink = code),
    call: (senderId, channel, payload) => router.dispatch(senderId, channel, payload)
  }
}

/** Unwrap a successful router response or fail with the error. */
export function ok(res) {
  if (!res.ok) throw new Error(`Expected success, got ${res.error.code}: ${res.error.message}`)
  return res.data
}

/**
 * Low-level: record a payment row through a receipt, obeying every database rule.
 * Only for tests that need "a payment exists" without exercising the checkout flow.
 */
let rawReceiptSeq = 0
export function rawPayment(db, billId, amountMinor, userId, method = 'cash') {
  const receiptId = db
    .prepare("INSERT INTO payment_receipts (receipt_no, received_at, received_by, amount_minor) VALUES (?, 'now', ?, ?)")
    .run(`TEST-${++rawReceiptSeq}-${billId}`, userId, amountMinor).lastInsertRowid
  return db
    .prepare("INSERT INTO payments (bill_id, method, amount_minor, received_at, received_by, receipt_id) VALUES (?, ?, ?, 'now', ?, ?)")
    .run(billId, method, amountMinor, userId, receiptId).lastInsertRowid
}

// ------------------------------------------------------------------ fixtures used by many tests

let cnicSeq = 0
/** A valid, unique CNIC for test employees (format XXXXX-XXXXXXX-X). */
export function testCnic() {
  cnicSeq += 1
  const body = String(1000000 + cnicSeq).padStart(7, '0')
  return `35202-${body}-${cnicSeq % 10}`
}

/**
 * Add an employee through the real route. Defaults: job role "Stylist" (created if needed),
 * a unique CNIC, and every active service (pass serviceIds to choose).
 */
export async function addEmployee(app, sender, { fullName, serviceIds, jobRole = 'Stylist', ...rest }) {
  const roles = ok(await app.call(sender, 'jobRoles:list', {}))
  const role = roles.find((r) => r.name === jobRole) ?? ok(await app.call(sender, 'jobRoles:create', { name: jobRole }))
  const ids = serviceIds ?? ok(await app.call(sender, 'catalog:listServices', {})).map((s) => s.id)
  return ok(await app.call(sender, 'staff:create', { fullName, cnic: testCnic(), jobRoleId: role.id, serviceIds: ids, ...rest }))
}

/**
 * Create an Admin through the real route (which generates a random temporary password, tested in
 * staffAccounts.test.mjs), then give it a known temporary password so long test flows can sign in.
 * The account still has to change it at first sign-in.
 */
export async function createAdminAccount(app, sender, { password, ...payload }) {
  const account = ok(await app.call(sender, 'users:create', payload))
  if (password) app.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), account.id)
  return account
}
