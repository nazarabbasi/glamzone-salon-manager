/**
 * Customer phone-number privacy (owner decision 2026-11-23).
 *
 * Only accounts with the `customers.phone` permission (the Super Admin) receive customers' full phone
 * numbers. For everyone else the IPC router replaces every customer phone in every response with a
 * masked form that keeps only the last two digits ("••••••••67"), so a front-desk user can still tell
 * two customers with the same name apart but can never read, copy or export a number — not in the UI,
 * the developer tools, the app state or a direct IPC call. Searching by phone digits works for every
 * role (owner decision 2026-11-23): the matching happens in the main process and the results are masked
 * like any other response.
 *
 * The stored records are never changed by this; it only filters what leaves the main process.
 */
import { hasPermission, P } from './permissions.js'

/** Response keys that carry a CUSTOMER's phone number. */
const PHONE_KEYS = new Set(['phone', 'customerPhone', 'customer_phone'])

/**
 * Channels whose `phone` fields are NOT customers' numbers (staff mobiles, emergency contacts, the
 * salon's own receipt telephone), so they are left as they are. Every other channel is filtered.
 */
const EXEMPT_CHANNEL = /^(staff|users|jobRoles|attendance|fingerprints|settings|auth|app):/

export const MASK_CHAR = '•'

export const canSeeCustomerPhones = (user) => !!user && hasPermission(user.role, P.CUSTOMERS_PHONE)

/** "0300-1234567" → "••••••••67". Empty stays empty. */
export function maskPhone(value) {
  if (value === null || value === undefined || value === '') return value
  const digits = String(value).replace(/\D/g, '')
  return MASK_CHAR.repeat(8) + digits.slice(-2)
}

/** True for a value produced by maskPhone (sent back unchanged by an edit form). */
export const isMaskedPhone = (value) => typeof value === 'string' && value.includes(MASK_CHAR)

/** Deep copy of `data` with every customer phone masked. */
export function maskCustomerPhones(data) {
  if (Array.isArray(data)) return data.map(maskCustomerPhones)
  if (data === null || typeof data !== 'object' || data instanceof Date || Buffer.isBuffer?.(data)) return data
  const out = {}
  for (const [k, v] of Object.entries(data)) out[k] = PHONE_KEYS.has(k) && (typeof v === 'string' || v === null) ? maskPhone(v) : maskCustomerPhones(v)
  return out
}

/** Router hook: filter a route's response for the signed-in user (or nobody: public routes are masked too). */
export function filterResponse(channel, user, data) {
  if (canSeeCustomerPhones(user) || EXEMPT_CHANNEL.test(channel)) return data
  return maskCustomerPhones(data)
}
