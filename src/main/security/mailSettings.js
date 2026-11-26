/**
 * The email account Glamzone sends from (owner decision: a dedicated Gmail account with an App
 * Password, sent over SMTP from the main process).
 *
 * Where it lives: one file on this computer, <userData>/data/mail-settings.json. The App Password is
 * protected by Windows (DPAPI via Electron safeStorage), so the file is useless on another computer
 * or Windows account. It is deliberately NOT in the database, so it never travels with a backup, and
 * it is never in source code, the installer, Git or the UI (the UI can only send a new one).
 *
 * Without Windows protection nothing is saved at all.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const FORMAT = 1

/** Gmail's SMTP server (implicit TLS). */
export const GMAIL_SMTP = { host: 'smtp.gmail.com', port: 465, secure: true }

/**
 * @param {{ file: string, protector: { isAvailable(): boolean, encrypt(buf: Buffer): Buffer, decrypt(buf: Buffer): Buffer },
 *           server?: { host: string, port: number, secure: boolean, ignoreTLS?: boolean }, logger?: Console }} deps
 *   server: Gmail in the app; automated tests point it at a local test SMTP server.
 */
export function createMailSettingsStore({ file, protector, server = GMAIL_SMTP, logger = console }) {
  function read() {
    if (!existsSync(file)) return null
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'))
      if (j?.format !== FORMAT || typeof j.address !== 'string' || typeof j.secret !== 'string') throw new Error('unknown format')
      return j
    } catch (err) {
      logger.error?.('[mail] settings file unreadable', err?.message)
      return null
    }
  }

  const available = () => {
    try {
      return protector.isAvailable()
    } catch {
      return false
    }
  }

  return {
    /** What may be shown: the sending address only (never the password). */
    status() {
      const j = read()
      return { configured: !!j, address: j?.address ?? null, savedAt: j?.savedAt ?? null, protectedByWindows: available() }
    },

    /** Full SMTP options for the transport (main process only). null when not set up or unreadable here. */
    transportOptions() {
      const j = read()
      if (!j || !available()) return null
      try {
        const pass = protector.decrypt(Buffer.from(j.secret, 'base64')).toString('utf8')
        return { ...server, auth: { user: j.address, pass }, from: j.address }
      } catch {
        return null // protected on another computer / Windows account
      }
    },

    /** Options for a not-yet-saved account (to test the login before saving). */
    candidateOptions(address, password) {
      return { ...server, auth: { user: address, pass: password }, from: address }
    },

    save(address, password) {
      if (!available()) throw new Error('Windows data protection is not available on this computer.')
      const secret = Buffer.from(protector.encrypt(Buffer.from(password, 'utf8'))).toString('base64')
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.partial`
      writeFileSync(tmp, JSON.stringify({ format: FORMAT, address, secret, savedAt: new Date().toISOString() }, null, 2))
      renameSync(tmp, file)
    },

    clear() {
      rmSync(file, { force: true })
    }
  }
}
