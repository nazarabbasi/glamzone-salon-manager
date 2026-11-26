/**
 * Owner recovery key.
 *
 * 160 random bits, shown to the owner exactly once, formatted for easy copying:
 *   e.g.  K7QM-3XRA-9VNP-W2HD-6TFB-JC4E-8YGS-5ZLU
 * Alphabet excludes look-alike characters (0/O, 1/I). Only a scrypt hash is stored,
 * so a copy of the database file cannot be used to recover the key.
 */
import { randomBytes } from 'node:crypto'
import { hashPassword, verifyPassword } from './password.js'

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' // 32 symbols = 5 bits each
const GROUPS = 8
const GROUP_LEN = 4

export function generateRecoveryKey() {
  const bytes = randomBytes(GROUPS * GROUP_LEN) // one byte per char; 256 % 32 === 0, so no bias
  const chars = [...bytes].map((b) => ALPHABET[b % 32])
  const groups = []
  for (let i = 0; i < GROUPS; i++) groups.push(chars.slice(i * GROUP_LEN, (i + 1) * GROUP_LEN).join(''))
  return groups.join('-')
}

/** Accepts the key with or without dashes/spaces, in any case. Returns null if it cannot be a valid key. */
export function canonicalRecoveryKey(input) {
  if (typeof input !== 'string') return null
  const s = input.toUpperCase().replace(/[\s-]/g, '')
  if (s.length !== GROUPS * GROUP_LEN) return null
  for (const ch of s) if (!ALPHABET.includes(ch)) return null
  return s
}

export async function hashRecoveryKey(key) {
  const canon = canonicalRecoveryKey(key)
  if (!canon) throw new Error('invalid recovery key format')
  return hashPassword('recovery:' + canon)
}

export async function verifyRecoveryKey(input, storedHash) {
  const canon = canonicalRecoveryKey(input)
  if (!canon || !storedHash) return false
  return verifyPassword('recovery:' + canon, storedHash)
}
