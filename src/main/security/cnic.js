/**
 * CNIC protection (owner decision C1).
 *
 * Each CNIC is encrypted with AES-256-GCM under a random 256-bit data key ("CNIC key"). Every
 * encrypted CNIC names the key it was encrypted with (its key id), so several CNIC keys can exist
 * side by side. A CNIC key is never stored in readable form; it exists in two protected copies:
 *
 *  1. On this computer: protected by Windows in <userData>/data/cnic-keys.json, through Electron
 *     safeStorage (AES-256-GCM under a key that Windows DPAPI protects, kept in this data folder's
 *     "Local State"). Only this Windows account, with this Glamzone data folder, can open it.
 *     Keys are only ever added to this file, never removed. It is not part of backups.
 *  2. Inside the database (setting `cnic_key`): "sealed" with a key derived (scrypt) from the
 *     owner's recovery key. It travels with backups, so after restoring on another computer the
 *     owner enters the recovery key once. The recovery key itself is only stored as a hash.
 *
 * Recovery-key changes: creating a new recovery key does NOT change the CNIC key; it only seals
 * the same key again, with the new recovery key. Consequences:
 *   - a backup made before the change is opened with the recovery key in use when it was made
 *     (each seal records when it was made, so Glamzone can tell the owner which key that is);
 *   - or, with today's recovery key, by unlocking from a newer backup (same CNIC key, newer seal);
 *   - and on any computer that has opened the CNIC key once, it opens by itself.
 *
 * A lost recovery key never destroys CNICs: the owner can start a NEW CNIC key for new entries.
 * The earlier key's seal stays in the database (as an "earlier" seal), so CNICs recorded under it
 * stay encrypted and become readable again as soon as that key is opened — with the old recovery
 * key, a backup sealed with a key the owner still has, or on a computer that still holds it.
 *
 * Duplicate CNICs are refused through a keyed fingerprint (HMAC-SHA256), so the number is not
 * stored in readable form even for the uniqueness check.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID, scrypt as scryptCb } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { AppError, validationError } from '../lib/errors.js'
import { canonicalRecoveryKey } from './recoveryKey.js'

export const CNIC_KEY_SETTING = 'cnic_key'
const RECORD_VERSION = 2
const SCRYPT = { N: 2 ** 15, r: 8, p: 1 }

// ------------------------------------------------------------------ the CNIC number itself

const CNIC_PATTERN = /^(\d{5})-?(\d{7})-?(\d)$/

/**
 * Validates a Pakistani CNIC: 13 digits written XXXXX-XXXXXXX-X (dashes optional when typed).
 * @returns {string} the 13 digits
 */
export function parseCnic(input) {
  if (typeof input !== 'string') throw validationError('CNIC is required.')
  const s = input.trim().replace(/\s+/g, '')
  if (!s) throw validationError('CNIC is required.')
  const m = CNIC_PATTERN.exec(s)
  if (!m) throw validationError('CNIC must be 13 digits in the format XXXXX-XXXXXXX-X.')
  const digits = m[1] + m[2] + m[3]
  if (/^(\d)\1{12}$/.test(digits)) throw validationError('That is not a valid CNIC number.')
  return digits
}

export const formatCnic = (digits) => `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`
/** What the Super Admin sees in lists: only the last four digits. */
export const maskCnic = (last4) => (last4 ? `*****-****${last4.slice(0, 3)}-${last4.slice(3)}` : null)
/** The id of the CNIC key an encrypted CNIC was made with. */
export const kidOfCipher = (cipher) => /^v1\.([^.]+)\./.exec(cipher ?? '')?.[1] ?? null

// ------------------------------------------------------------------ helpers

const b64 = (buf) => Buffer.from(buf).toString('base64')
const unb64 = (s) => Buffer.from(String(s), 'base64')

function gcmEncrypt(key, plain, aad) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.from(aad))
  const ct = Buffer.concat([c.update(plain), c.final()])
  return { iv, tag: c.getAuthTag(), ct }
}

/** @returns {Buffer|null} null if the key is wrong or the data was altered */
function gcmDecrypt(key, { iv, tag, ct }, aad) {
  try {
    const d = createDecipheriv('aes-256-gcm', key, iv)
    d.setAAD(Buffer.from(aad))
    d.setAuthTag(tag)
    return Buffer.concat([d.update(ct), d.final()])
  } catch {
    return null
  }
}

const scrypt = (secret, salt) =>
  new Promise((resolve, reject) =>
    scryptCb(secret, salt, 32, { ...SCRYPT, maxmem: 256 * SCRYPT.N * SCRYPT.r }, (err, key) => (err ? reject(err) : resolve(key)))
  )

/** Key-encryption key from the owner's recovery key. */
async function sealingKey(recoveryKey, salt) {
  const canon = canonicalRecoveryKey(recoveryKey)
  if (!canon) return null
  return scrypt('glamzone-cnic-seal:' + canon, salt)
}

const subKeys = (kid, dataKey) => ({
  kid,
  enc: Buffer.from(hkdfSync('sha256', dataKey, Buffer.alloc(0), 'glamzone-cnic-encrypt-v1', 32)),
  idx: Buffer.from(hkdfSync('sha256', dataKey, Buffer.alloc(0), 'glamzone-cnic-lookup-v1', 32))
})

const sealAad = (s) => (s.format === 1 ? `glamzone-cnic-key-v1|${s.kids[0]}` : `glamzone-cnic-keys-v2|${s.id}|${s.kids.join(',')}`)

const isSeal = (s) =>
  s && typeof s === 'object' && Array.isArray(s.kids) && s.kids.length > 0 && s.kids.every((k) => typeof k === 'string') &&
  typeof s.salt === 'string' && typeof s.iv === 'string' && typeof s.tag === 'string' && typeof s.ct === 'string'

/**
 * The stored record, normalised: { activeKid, seals: [{ kids, sealedAt, current, ... }] }.
 * Format 1 (early test builds): one key sealed directly. Unreadable → { damaged: raw text }.
 */
export function parseKeyRecord(text) {
  let r
  try {
    r = JSON.parse(text)
  } catch {
    return { activeKid: null, seals: [], damaged: String(text) }
  }
  if (r && r.version === RECORD_VERSION && Array.isArray(r.seals)) {
    return { activeKid: typeof r.activeKid === 'string' ? r.activeKid : null, seals: r.seals.filter(isSeal) }
  }
  if (r && typeof r.kid === 'string' && r.seal) {
    const s = { format: 1, id: 'v1', sealedAt: r.createdAt ?? null, current: true, kids: [r.kid], ...r.seal }
    return { activeKid: r.kid, seals: isSeal(s) ? [s] : [] }
  }
  return { activeKid: null, seals: [], damaged: String(text) }
}

function readRecord(db) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CNIC_KEY_SETTING)
  return row ? parseKeyRecord(row.value) : null
}

/** Key ids used by recorded CNICs, with how many CNICs use each. */
function kidsInUse(db) {
  const used = new Map()
  for (const r of db.prepare('SELECT cnic_cipher FROM staff WHERE cnic_cipher IS NOT NULL').all()) {
    const kid = kidOfCipher(r.cnic_cipher)
    if (kid) used.set(kid, (used.get(kid) ?? 0) + 1)
  }
  return used
}

// ------------------------------------------------------------------ the key ring

/**
 * @param {{
 *   protector: { isAvailable(): boolean, encrypt(buf: Buffer): Buffer, decrypt(buf: Buffer): Buffer },
 *   keyFile: string,
 *   logger?: Console
 * }} deps
 *   protector: Windows DPAPI in the app (Electron safeStorage); tests pass a stand-in "computer".
 */
export function createCnicKeyring({ protector, keyFile, logger = console }) {
  /** CNIC keys opened in this session, by key id */
  const open = new Map()

  function readLocal() {
    try {
      if (!existsSync(keyFile)) return {}
      const j = JSON.parse(readFileSync(keyFile, 'utf8'))
      return j && typeof j.keys === 'object' && j.keys ? j.keys : {}
    } catch (err) {
      logger.error?.('[cnic] could not read the local key file', err?.message)
      return {}
    }
  }

  /** Remember CNIC keys on this computer (Windows-protected). Written before the database changes. */
  function rememberLocally(keyMap) {
    for (const [kid, key] of keyMap) open.set(kid, key)
    if (!protector.isAvailable() || keyMap.size === 0) return false
    try {
      const keys = readLocal()
      for (const [kid, key] of keyMap) keys[kid] = b64(protector.encrypt(Buffer.from(b64(key))))
      mkdirSync(dirname(keyFile), { recursive: true })
      const tmp = keyFile + '.partial'
      writeFileSync(tmp, JSON.stringify({ version: 1, keys }, null, 2))
      renameSync(tmp, keyFile)
      return true
    } catch (err) {
      logger.error?.('[cnic] could not save the protected key on this computer', err?.message)
      return false
    }
  }

  /** A CNIC key, if this computer can open it. */
  function dataKeyFor(kid, local = null) {
    if (!kid) return null
    if (open.has(kid)) return open.get(kid)
    const blob = (local ?? readLocal())[kid]
    if (!blob || !protector.isAvailable()) return null
    try {
      const key = unb64(protector.decrypt(unb64(blob)).toString())
      if (key.length !== 32) return null
      open.set(kid, key)
      return key
    } catch {
      return null
    }
  }

  /** @returns {Promise<Map<string, Buffer>|null>} the keys in this seal, or null (wrong recovery key) */
  async function openSeal(s, recoveryKey) {
    const kek = await sealingKey(recoveryKey, unb64(s.salt))
    if (!kek) return null
    const plain = gcmDecrypt(kek, { iv: unb64(s.iv), tag: unb64(s.tag), ct: unb64(s.ct) }, sealAad(s))
    if (!plain) return null
    if (s.format === 1) return plain.length === 32 ? new Map([[s.kids[0], plain]]) : null
    try {
      const obj = JSON.parse(plain.toString())
      const out = new Map()
      for (const kid of s.kids) {
        const key = unb64(obj[kid] ?? '')
        if (key.length !== 32) return null
        out.set(kid, key)
      }
      return out
    } catch {
      return null
    }
  }

  async function sealKeys(keyMap, recoveryKey) {
    const kids = [...keyMap.keys()].sort()
    const s = { format: 2, id: randomUUID(), sealedAt: new Date().toISOString(), current: true, kids }
    const salt = randomBytes(16)
    const kek = await sealingKey(recoveryKey, salt)
    if (!kek) throw new Error('invalid recovery key')
    const payload = Buffer.from(JSON.stringify(Object.fromEntries(kids.map((k) => [k, b64(keyMap.get(k))]))))
    const { iv, tag, ct } = gcmEncrypt(kek, payload, sealAad(s))
    return { ...s, salt: b64(salt), iv: b64(iv), tag: b64(tag), ct: b64(ct) }
  }

  /** Every key id this database knows about. */
  function knownKids(db, record) {
    const kids = new Set(kidsInUse(db).keys())
    if (record?.activeKid) kids.add(record.activeKid)
    for (const s of record?.seals ?? []) for (const k of s.kids) kids.add(k)
    return kids
  }

  /** Try a recovery key on every seal of a record; keep only keys this database uses or knows. */
  async function openWithRecoveryKey(db, record, recoveryKey) {
    const wanted = knownKids(db, readRecord(db))
    let anySealOpened = false
    const found = new Map()
    for (const s of record.seals) {
      if (s.kids.every((k) => found.has(k))) continue
      const keys = await openSeal(s, recoveryKey)
      if (!keys) continue
      anySealOpened = true
      for (const [kid, key] of keys) if (wanted.has(kid)) found.set(kid, key)
    }
    return anySealOpened ? found : null
  }

  const ring = {
    /**
     * state 'setup-needed': no CNIC key yet (the owner must create a new recovery key);
     *       'ready':  new CNICs can be saved on this computer;
     *       'locked': this computer cannot open the current CNIC key (e.g. after restoring on
     *                 another computer) — the owner enters the recovery key once.
     * lockedRecords: CNICs that cannot be opened here right now (any key), with the dates of the
     * recovery keys that can open them.
     */
    status(db) {
      const record = readRecord(db)
      const local = readLocal()
      const used = kidsInUse(db)
      const isOpen = (kid) => !!dataKeyFor(kid, local)
      let lockedRecords = 0
      const lockedKids = new Set()
      for (const [kid, n] of used) {
        if (!isOpen(kid)) {
          lockedRecords += n
          lockedKids.add(kid)
        }
      }
      const state = !record?.activeKid ? 'setup-needed' : isOpen(record.activeKid) ? 'ready' : 'locked'
      if (state === 'locked') lockedKids.add(record.activeKid)
      // When was each recovery key that can open a locked key created? (newest first)
      const keyDates = [...new Set((record?.seals ?? []).filter((s) => s.kids.some((k) => lockedKids.has(k))).map((s) => s.sealedAt).filter(Boolean))]
        .sort()
        .reverse()
      return {
        state,
        rememberedOnThisComputer: protector.isAvailable(),
        recoveryKeyCreatedAt: record?.seals.find((s) => s.current)?.sealedAt ?? null,
        lockedRecords,
        lockedKeyDates: keyDates,
        // CNICs recorded under a key with no seal at all (should never happen; shown, not hidden)
        unrecoverableRecords: [...lockedKids].filter((k) => !(record?.seals ?? []).some((s) => s.kids.includes(k))).reduce((n, k) => n + (used.get(k) ?? 0), 0)
      }
    },

    /** The current CNIC key, for saving new CNICs. Throws if it cannot be used right now. */
    keys(db) {
      const record = readRecord(db)
      if (!record?.activeKid) throw new AppError('CNIC_SETUP', 'CNIC storage is not set up yet. The owner must first create a new recovery key (Dashboard).')
      const key = dataKeyFor(record.activeKid)
      if (!key) throw new AppError('CNIC_LOCKED', 'CNIC access is locked on this computer. The owner must unlock it with the recovery key (Staff & Accounts).')
      return subKeys(record.activeKid, key)
    },

    /** Keys for one key id (to open a CNIC recorded under it), or null if not open here. */
    keysFor(kid) {
      const key = dataKeyFor(kid)
      return key ? subKeys(kid, key) : null
    },

    /** Every CNIC key this computer can open that this database uses (duplicate checks). */
    openKeys(db) {
      const local = readLocal()
      const out = []
      for (const kid of knownKids(db, readRecord(db))) {
        const key = dataKeyFor(kid, local)
        if (key) out.push(subKeys(kid, key))
      }
      return out
    },

    /**
     * Prepare the database record that seals the CNIC keys with a NEW recovery key.
     *  - No CNIC key yet: one is created.
     *  - Otherwise every key this computer can open (or that `currentRecoveryKey` — the one being
     *    replaced — opens) is sealed with the new recovery key. Seals holding keys that cannot be
     *    opened are KEPT as earlier seals, so nothing becomes unrecoverable.
     *  - If the current CNIC key cannot be opened: returns null (nothing changes) — unless
     *    `startNewKey` (the owner confirmed the recovery key is lost): a new current key is
     *    created for new CNICs; CNICs under the earlier key stay encrypted, with their seal.
     * Call `write(db)` inside the same transaction that stores the new recovery-key hash.
     */
    async prepareSeal(db, newRecoveryKey, { currentRecoveryKey, startNewKey = false } = {}) {
      const record = readRecord(db)
      const local = readLocal()
      const keyMap = new Map()
      for (const kid of knownKids(db, record)) {
        const key = dataKeyFor(kid, local)
        if (key) keyMap.set(kid, key)
      }
      if (record && currentRecoveryKey) {
        const more = await openWithRecoveryKey(db, record, currentRecoveryKey)
        for (const [kid, key] of more ?? []) keyMap.set(kid, key)
      }

      let activeKid = record?.activeKid ?? null
      let created = false
      let startedNewKey = false
      if (!activeKid) {
        created = true
      } else if (!keyMap.has(activeKid)) {
        if (!startNewKey) return null
        startedNewKey = true
      }
      if (created || startedNewKey) {
        activeKid = randomUUID()
        keyMap.set(activeKid, randomBytes(32))
      }

      const current = await sealKeys(keyMap, newRecoveryKey)
      const earlier = (record?.seals ?? []).filter((s) => s.kids.some((k) => !keyMap.has(k))).map((s) => ({ ...s, current: false }))
      const next = { version: RECORD_VERSION, activeKid, seals: [current, ...earlier] }
      if (record?.damaged) next.damagedRecord = record.damaged // never silently dropped
      rememberLocally(keyMap) // before the database change: a crash in between loses nothing
      return {
        created,
        startedNewKey,
        write(txDb) {
          txDb.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = ?')
            .run(CNIC_KEY_SETTING, JSON.stringify(next), new Date().toISOString())
        }
      }
    },

    /**
     * Open locked CNIC keys with a recovery key: any seal in this database (current or earlier).
     * @returns {Promise<string[]|null>} key ids now open on this computer, or null (wrong key)
     */
    async unlock(db, recoveryKey) {
      const record = readRecord(db)
      if (!record || record.seals.length === 0) throw new AppError('CNIC_SETUP', 'There is no CNIC key to unlock.')
      const found = await openWithRecoveryKey(db, record, recoveryKey)
      if (!found) return null
      rememberLocally(found)
      return [...found.keys()]
    },

    /**
     * Open locked CNIC keys with the seals stored in ANOTHER database (a backup file), e.g. a newer
     * backup sealed with the owner's current recovery key. Only keys this database uses are kept.
     * @param {string} recordText the `cnic_key` setting of that backup
     * @returns {Promise<string[]|null>} key ids now open, or null (that recovery key does not open that backup)
     */
    async unlockFromBackupRecord(db, recordText, recoveryKey) {
      const record = parseKeyRecord(recordText)
      if (record.seals.length === 0) return null
      const found = await openWithRecoveryKey(db, record, recoveryKey)
      if (!found) return null
      rememberLocally(found)
      return [...found.keys()]
    },

    /** Forget keys opened in memory (tests: simulates restarting the app). */
    forgetOpenKeys() {
      open.clear()
    }
  }
  return ring
}

// ------------------------------------------------------------------ encrypting one CNIC

export const cnicLookup = (keys, digits) => createHmac('sha256', keys.idx).update(digits).digest('hex')

/**
 * @param {{ kid: string, enc: Buffer, idx: Buffer }} keys from keyring.keys(db)
 * @param {string} digits from parseCnic()
 */
export function protectCnic(keys, digits) {
  const lookup = cnicLookup(keys, digits)
  const { iv, tag, ct } = gcmEncrypt(keys.enc, Buffer.from(digits), `glamzone-cnic-v1|${keys.kid}|${lookup}`)
  return { cipher: `v1.${keys.kid}.${b64(Buffer.concat([iv, tag, ct]))}`, lookup, last4: digits.slice(-4) }
}

/** @returns {string|null} the 13 digits, or null if this record cannot be opened with these keys */
export function revealCnic(keys, cipher, lookup) {
  const m = /^v1\.([^.]+)\.(.+)$/.exec(cipher ?? '')
  if (!m || !keys || m[1] !== keys.kid) return null
  const raw = unb64(m[2])
  if (raw.length < 29) return null
  const plain = gcmDecrypt(keys.enc, { iv: raw.subarray(0, 12), tag: raw.subarray(12, 28), ct: raw.subarray(28) }, `glamzone-cnic-v1|${keys.kid}|${lookup}`)
  return plain ? plain.toString() : null
}
