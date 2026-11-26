/**
 * Password hashing with scrypt (built into Node.js — no third-party crypto).
 *
 * scrypt is deliberately slow and memory-hard, which makes offline guessing
 * expensive even if someone copies the database file. Each password gets a
 * random 16-byte salt. Stored format (self-describing, so parameters can be
 * raised later without breaking existing hashes):
 *
 *   scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>
 */
import { scrypt as scryptCb, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { validationError } from '../lib/errors.js'

const N = 2 ** 15 // CPU/memory cost (~32 MB, ~50-100 ms per hash on a laptop)
const R = 8
const P = 1
const KEY_LEN = 64
const SALT_LEN = 16

function scrypt(password, salt, n, r, p) {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, KEY_LEN, { N: n, r, p, maxmem: 256 * n * r }, (err, key) =>
      err ? reject(err) : resolve(key)
    )
  })
}

/** Unicode-normalise so the same visible password always hashes the same way. */
const normalise = (pw) => pw.normalize('NFKC')

export async function hashPassword(password) {
  if (typeof password !== 'string' || !password) throw new TypeError('password must be a non-empty string')
  const salt = randomBytes(SALT_LEN)
  const key = await scrypt(normalise(password), salt, N, R, P)
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`
}

/** @returns {Promise<boolean>} never throws for a malformed hash; just returns false */
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [n, r, p] = parts.slice(1, 4).map(Number)
  if (![n, r, p].every(Number.isSafeInteger) || n > 2 ** 20) return false
  const salt = Buffer.from(parts[4], 'base64')
  const expected = Buffer.from(parts[5], 'base64')
  if (expected.length !== KEY_LEN) return false
  const actual = await scrypt(normalise(password), salt, n, r, p)
  return timingSafeEqual(actual, expected)
}

let dummyHash = null
/**
 * Spend the same time as a real check when the username does not exist,
 * so response timing does not reveal which usernames are valid.
 */
export async function burnVerifyTime(password) {
  dummyHash ??= await hashPassword('timing-equaliser-' + randomBytes(8).toString('hex'))
  await verifyPassword(String(password ?? ''), dummyHash)
}

export const PASSWORD_RULES = 'At least 8 characters, including at least one letter and one number.'

/** Throws a VALIDATION error if the password does not meet the policy. */
export function assertPasswordPolicy(password, { username } = {}) {
  if (typeof password !== 'string' || password.length < 8) {
    throw validationError('Password must be at least 8 characters.')
  }
  if (password.length > 128) throw validationError('Password must be at most 128 characters.')
  if (!/\p{L}/u.test(password) || !/\p{N}/u.test(password)) {
    throw validationError('Password must include at least one letter and one number.')
  }
  if (/^(.)\1+$/.test(password)) throw validationError('Password is too simple.')
  if (username && password.toLowerCase().includes(String(username).toLowerCase())) {
    throw validationError('Password must not contain the username.')
  }
}

// Temporary passwords for Admin accounts (new account, or a reset by the owner).
// Always generated here — never typed by the owner, never derived from a name or a CNIC.
// 12 characters without look-alikes (0/O, 1/l/I), always with upper case, lower case and digits.
const TEMP_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const TEMP_LOWER = 'abcdefghijkmnpqrstuvwxyz'
const TEMP_DIGIT = '23456789'
const TEMP_ALL = TEMP_UPPER + TEMP_LOWER + TEMP_DIGIT
export const TEMP_PASSWORD_LENGTH = 12

export function generateTemporaryPassword({ username } = {}) {
  for (;;) {
    const chars = Array.from({ length: TEMP_PASSWORD_LENGTH }, () => TEMP_ALL[randomInt(TEMP_ALL.length)])
    const pw = chars.join('')
    if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw)) continue
    try {
      assertPasswordPolicy(pw, { username })
    } catch {
      continue
    }
    return pw
  }
}
