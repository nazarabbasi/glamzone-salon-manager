/**
 * Salon calendar: all reporting uses Pakistan local dates (Asia/Karachi), regardless of
 * the Windows time-zone setting. Instants are stored as UTC ISO strings; a "local date"
 * is a 'YYYY-MM-DD' string. Weeks run Monday to Sunday.
 */
import { validationError } from './errors.js'

export const SALON_TZ = 'Asia/Karachi'
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: SALON_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: SALON_TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric'
})

/** Offset of the salon time zone from UTC at a given instant, in ms. */
function offsetMs(ms) {
  const p = Object.fromEntries(partsFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/** 'YYYY-MM-DD' in Pakistan for an ISO instant (or Date / ms). */
export function localDate(instant = Date.now()) {
  return dateFmt.format(new Date(instant))
}

export function assertLocalDate(s, label = 'Date') {
  const m = typeof s === 'string' && DATE_RE.exec(s)
  if (!m) throw validationError(`${label} is not valid.`)
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
    throw validationError(`${label} is not valid.`)
  }
  return s
}

/** UTC ISO instant at which the given Pakistan local date begins. */
export function localDayStartIso(dateStr) {
  const [, y, mo, d] = DATE_RE.exec(assertLocalDate(dateStr))
  const guess = Date.UTC(+y, +mo - 1, +d)
  return new Date(guess - offsetMs(guess - offsetMs(guess))).toISOString()
}

export function addDays(dateStr, n) {
  const [, y, mo, d] = DATE_RE.exec(dateStr)
  return new Date(Date.UTC(+y, +mo - 1, +d + n)).toISOString().slice(0, 10)
}

/** Monday of the week containing dateStr. */
export function weekStart(dateStr) {
  const [, y, mo, d] = DATE_RE.exec(dateStr)
  const dow = new Date(Date.UTC(+y, +mo - 1, +d)).getUTCDay() // 0 = Sunday
  return addDays(dateStr, -((dow + 6) % 7))
}

export const monthStart = (dateStr) => `${dateStr.slice(0, 7)}-01`

/** Bucket key for grouping: the first local date of the day/week/month. */
export function bucketOf(dateStr, grain) {
  if (grain === 'week') return weekStart(dateStr)
  if (grain === 'month') return monthStart(dateStr)
  return dateStr
}

/** All bucket keys from `from` to `to` inclusive. */
export function bucketsBetween(from, to, grain) {
  const out = []
  let cur = bucketOf(from, grain)
  while (cur <= to) {
    out.push(cur)
    if (grain === 'month') {
      const [y, m] = cur.split('-').map(Number)
      cur = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
    } else cur = addDays(cur, grain === 'week' ? 7 : 1)
    if (out.length > 1000) break
  }
  return out
}

/**
 * Validate an inclusive local-date period and return its UTC instant bounds
 * [startIso, endIso) for querying timestamp columns.
 */
export function periodBounds(from, to, { maxDays = 3700 } = {}) {
  assertLocalDate(from, 'Start date')
  assertLocalDate(to, 'End date')
  if (to < from) throw validationError('The end date is before the start date.')
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5
  if (days > maxDays) throw validationError('The period is too long.')
  return { from, to, startIso: localDayStartIso(from), endIso: localDayStartIso(addDays(to, 1)) }
}
