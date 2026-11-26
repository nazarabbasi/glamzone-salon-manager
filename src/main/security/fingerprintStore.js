/**
 * Encrypted fingerprint template store (see docs/fingerprint-attendance.md §4–5).
 *
 *  - One local file, separate from the database and never part of a backup.
 *  - Each enrolled finger gets its own random 256-bit key. Its templates (the SourceAFIS feature data
 *    of every enrolment impression) are encrypted with AES-256-GCM under that key, and the key itself
 *    is protected by Windows (DPAPI via Electron safeStorage) — so the file is useless on another
 *    computer or Windows account.
 *  - Removing a finger deletes its entry: the encrypted templates and the key are gone together.
 *  - No fingerprint images are ever stored here (or anywhere).
 *
 * The file is written atomically (temporary file + rename) so a power cut cannot leave half an entry.
 * This module has no Electron dependency: the protector is injected (safeStorage in the app, a test
 * stand-in in tests).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const FORMAT = 1
const REF_RE = /^[a-f0-9]{32}$/

/**
 * @param {{ file: string, protector: { isAvailable(): boolean, encrypt(buf: Buffer): Buffer, decrypt(buf: Buffer): Buffer }, logger?: Console }} deps
 */
export function createFingerprintStore({ file, protector, logger = console }) {
  function read() {
    if (!existsSync(file)) return { format: FORMAT, entries: {} }
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (data?.format !== FORMAT || typeof data.entries !== 'object' || !data.entries) throw new Error('unknown format')
      return data
    } catch (err) {
      // Never overwrite a file we cannot read: keep it aside so nothing is silently lost.
      const aside = `${file}.unreadable-${Date.now()}`
      try {
        renameSync(file, aside)
      } catch {
        /* ignore */
      }
      logger.error('[fingerprints] template store unreadable, moved aside:', err.message)
      return { format: FORMAT, entries: {} }
    }
  }

  function write(data) {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data))
    renameSync(tmp, file)
  }

  return {
    /** Windows protection must be available, otherwise nothing is stored at all. */
    isAvailable: () => {
      try {
        return protector.isAvailable()
      } catch {
        return false
      }
    },

    /**
     * Store the templates of one enrolled finger.
     * @param {Buffer[]} templates SourceAFIS templates (one per enrolment impression)
     * @returns {string} opaque reference saved in the database
     */
    put(templates) {
      if (!this.isAvailable()) throw new Error('Windows data protection is not available on this computer.')
      if (!Array.isArray(templates) || !templates.length) throw new Error('No templates to store.')
      const key = randomBytes(32)
      const iv = randomBytes(12)
      const ref = randomBytes(16).toString('hex')
      const c = createCipheriv('aes-256-gcm', key, iv)
      c.setAAD(Buffer.from(`glamzone-fingerprint-v${FORMAT}|${ref}`))
      const plain = Buffer.from(JSON.stringify(templates.map((t) => Buffer.from(t).toString('base64'))))
      const ct = Buffer.concat([c.update(plain), c.final()])
      plain.fill(0)
      const wrapped = protector.encrypt(key)
      key.fill(0)
      const data = read()
      data.entries[ref] = {
        key: Buffer.from(wrapped).toString('base64'),
        iv: iv.toString('base64'),
        tag: c.getAuthTag().toString('base64'),
        ct: ct.toString('base64'),
        createdAt: new Date().toISOString()
      }
      write(data)
      return ref
    },

    /**
     * @returns {Buffer[] | null} the finger's templates, or null when this computer cannot open them
     *   (missing entry, another computer/Windows account, or damaged)
     */
    get(ref) {
      if (!REF_RE.test(String(ref))) return null
      const e = read().entries[ref]
      if (!e) return null
      let key = null
      try {
        key = protector.decrypt(Buffer.from(e.key, 'base64'))
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(e.iv, 'base64'))
        d.setAAD(Buffer.from(`glamzone-fingerprint-v${FORMAT}|${ref}`))
        d.setAuthTag(Buffer.from(e.tag, 'base64'))
        const plain = Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()])
        const list = JSON.parse(plain.toString('utf8')).map((b) => Buffer.from(b, 'base64'))
        plain.fill(0)
        return list
      } catch {
        return null
      } finally {
        key?.fill(0)
      }
    },

    has(ref) {
      return REF_RE.test(String(ref)) && Boolean(read().entries[ref])
    },

    /** Delete a finger's encrypted templates together with its key. */
    remove(ref) {
      const data = read()
      if (!data.entries[ref]) return false
      delete data.entries[ref]
      write(data)
      return true
    },

    refs() {
      return Object.keys(read().entries)
    },

    /**
     * Delete every entry the database no longer refers to (e.g. after a backup restore brought back
     * an older database). @returns {number} entries deleted
     */
    removeUnreferenced(validRefs) {
      const keep = new Set(validRefs)
      const data = read()
      let n = 0
      for (const ref of Object.keys(data.entries)) {
        if (!keep.has(ref)) {
          delete data.entries[ref]
          n++
        }
      }
      if (n) write(data)
      return n
    },

    /** Remove the file entirely (all fingerprints on this computer). */
    destroyAll() {
      rmSync(file, { force: true })
      rmSync(`${file}.tmp`, { force: true })
    }
  }
}
