/** Display helpers for quantities stored as integer thousandths (2500 -> "2.5"). */
export function formatQty(milli) {
  if (milli === null || milli === undefined) return '—'
  const neg = milli < 0
  const abs = Math.abs(milli)
  const whole = Math.floor(abs / 1000).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const frac = String(abs % 1000).padStart(3, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`
}

/** Signed change, e.g. +10, −2.5 */
export const formatChange = (milli) => (milli > 0 ? '+' : milli < 0 ? '−' : '') + formatQty(Math.abs(milli))

export const MOVEMENT_LABELS = {
  purchase: 'Received',
  open: 'Moved to In Use',
  empty: 'Marked empty',
  service_usage: 'Used in salon',
  adjustment: 'Adjustment',
  sale: 'Sale',
  sale_reversal: 'Sale voided'
}

export const TRACKING_LABELS = { container: 'Container', pieces: 'Pieces', measured: 'Measured' }

/** "1 bottle", "3 bottles", "2.5 kg" — plural only for whole-unit products. */
export function unitPlural(unit) {
  return /s$/i.test(unit) ? unit : /(x|ch|sh)$/i.test(unit) ? `${unit}es` : `${unit}s`
}
export function qtyUnit(milli, product) {
  const whole = product.trackingType !== 'measured'
  return `${formatQty(milli)} ${whole && milli !== 1000 ? unitPlural(product.unit) : product.unit}`
}

/** Short stock line for pickers and lists. */
export function stockLine(p) {
  if (p.trackingType === 'container') return `${qtyUnit(p.availableMilli, p)} available · ${formatQty(p.inUseMilli)} in use`
  return `${qtyUnit(p.stockMilli, p)} in stock`
}

/** Which everyday actions apply to a product. */
export const actionsFor = (p) => (p.trackingType === 'container' ? ['open', 'empty'] : ['used'])
export const ACTION_LABELS = {
  open: 'Move to In Use',
  empty: 'Mark as Empty',
  used: 'Mark as Used'
}
export const actionLabel = (action, p) => (action === 'used' && p?.trackingType === 'measured' ? 'Record quantity used' : ACTION_LABELS[action])

export const STATUS_BADGE = {
  ok: ['badge-success', 'In stock'],
  low: ['badge-warning', 'Low stock'],
  out: ['badge-danger', 'Out of stock'],
  inactive: ['badge-neutral', 'Inactive']
}
