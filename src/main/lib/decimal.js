/**
 * Precision-safe conversion between human decimal input and stored integers.
 *
 * Money:     scale 2  ->  "1,250.50" <-> 125050  (paisa)
 * Quantity:  scale 3  ->  "2.5"      <-> 2500    (thousandths)
 *
 * Parsing works on the string digits (never `parseFloat(x) * 100`), so values like
 * 0.1 + 0.2 or 19.99 can never pick up floating-point rounding errors.
 */

import { AppError } from './errors.js'

export const MONEY_SCALE = 2
export const QTY_SCALE = 3

export class DecimalError extends AppError {
  constructor(message) {
    super('VALIDATION', message)
  }
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER

/**
 * @param {string|number} input   e.g. "1,250.50", "12", 3.5
 * @param {number} scale          number of decimal places allowed
 * @param {{ allowNegative?: boolean, label?: string }} [opts]
 * @returns {number} integer in minor units
 */
export function parseDecimal(input, scale, { allowNegative = false, label = 'Value' } = {}) {
  if (input === null || input === undefined) throw new DecimalError(`${label} is required.`)
  let text = typeof input === 'number' ? numberToPlainString(input) : String(input)
  text = text.trim().replace(/,/g, '')
  if (text === '') throw new DecimalError(`${label} is required.`)

  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text)
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) {
    throw new DecimalError(`${label} must be a valid number.`)
  }
  const [, sign, whole, frac = ''] = match
  if (frac.length > scale) {
    throw new DecimalError(`${label} can have at most ${scale} decimal place${scale === 1 ? '' : 's'}.`)
  }
  const digits = (whole || '0') + frac.padEnd(scale, '0')
  const value = Number(digits) * (sign === '-' ? -1 : 1)
  if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_SAFE) {
    throw new DecimalError(`${label} is too large.`)
  }
  if (!allowNegative && value < 0) throw new DecimalError(`${label} cannot be negative.`)
  return value === 0 ? 0 : value // normalise -0
}

/**
 * @param {number} value  integer minor units
 * @param {number} scale
 * @param {{ trimZeros?: boolean, grouping?: boolean }} [opts]
 */
export function formatDecimal(value, scale, { trimZeros = false, grouping = true } = {}) {
  if (!Number.isSafeInteger(value)) throw new DecimalError('Stored value is not an integer.')
  const negative = value < 0
  const abs = String(Math.abs(value)).padStart(scale + 1, '0')
  let whole = abs.slice(0, abs.length - scale)
  let frac = scale ? abs.slice(-scale) : ''
  if (grouping) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (trimZeros) frac = frac.replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}${frac ? '.' + frac : ''}`
}

export const parseMoney = (input, opts) => parseDecimal(input, MONEY_SCALE, { label: 'Amount', ...opts })
export const formatMoney = (minor, symbol = 'Rs') => `${symbol} ${formatDecimal(minor, MONEY_SCALE)}`
export const parseQuantity = (input, opts) => parseDecimal(input, QTY_SCALE, { label: 'Quantity', ...opts })
export const formatQuantity = (milli) => formatDecimal(milli, QTY_SCALE, { trimZeros: true })

/**
 * Line total = unit price × quantity, rounded half-up to the nearest paisa.
 * Uses BigInt so large quantities cannot overflow.
 */
export function lineTotal(unitPriceMinor, quantityMilli) {
  const product = BigInt(unitPriceMinor) * BigInt(quantityMilli)
  return Number((product + 500n) / 1000n)
}

/** Tax on an amount, rate in basis points (1600 = 16%), rounded half-up. */
export function taxFor(amountMinor, rateBp) {
  return Number((BigInt(amountMinor) * BigInt(rateBp) + 5000n) / 10000n)
}

/** Avoid "1e-7" style output when a JS number is passed in. */
function numberToPlainString(n) {
  if (!Number.isFinite(n)) throw new DecimalError('Value must be a finite number.')
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 })
}
