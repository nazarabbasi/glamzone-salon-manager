/**
 * Minimal input validation for IPC payloads.
 *
 * Every payload from the UI is untrusted. Handlers declare exactly which fields
 * they accept; unknown fields are rejected (e.g. a crafted `role` field), not ignored.
 */
import { validationError } from './errors.js'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * Ensure the payload is an object containing only allowed keys.
 * @param {unknown} payload
 * @param {string[]} allowed
 * @returns {Record<string, unknown>}
 */
export function fields(payload, allowed) {
  if (payload === undefined || payload === null) payload = {}
  if (!isPlainObject(payload)) throw validationError('Invalid request.')
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) throw validationError(`Unexpected field: ${key}`)
  }
  return payload
}

/**
 * @param {unknown} v
 * @param {{ label: string, min?: number, max?: number, optional?: boolean, trim?: boolean, pattern?: RegExp, patternMessage?: string }} o
 * @returns {string|null}
 */
export function text(v, { label, min = 1, max = 255, optional = false, trim = true, pattern, patternMessage } = {}) {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '' && optional)) {
    if (optional) return null
    throw validationError(`${label} is required.`)
  }
  if (typeof v !== 'string') throw validationError(`${label} must be text.`)
  const s = trim ? v.trim().replace(/\s+/g, ' ') : v
  if (s.length < min) throw validationError(min <= 1 ? `${label} is required.` : `${label} must be at least ${min} characters.`)
  if (s.length > max) throw validationError(`${label} must be at most ${max} characters.`)
  if (pattern && !pattern.test(s)) throw validationError(patternMessage ?? `${label} is not valid.`)
  return s
}

/** Positive integer database id. */
export function id(v, { label = 'Id', optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null
    throw validationError(`${label} is required.`)
  }
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v
  if (!Number.isSafeInteger(n) || n <= 0) throw validationError(`${label} is not valid.`)
  return n
}

export function bool(v, { label }) {
  if (typeof v !== 'boolean') throw validationError(`${label} must be true or false.`)
  return v
}

export function oneOf(v, values, { label }) {
  if (!values.includes(v)) throw validationError(`${label} must be one of: ${values.join(', ')}.`)
  return v
}

/** A password is taken verbatim (no trimming); length bounds only — policy is separate. */
export function secret(v, { label = 'Password' } = {}) {
  if (typeof v !== 'string' || v.length === 0) throw validationError(`${label} is required.`)
  if (v.length > 256) throw validationError(`${label} is too long.`)
  return v
}
