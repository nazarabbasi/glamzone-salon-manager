/**
 * Display helpers for money stored as integer paisa.
 * Only used on screens the backend already allows to receive amounts (Super Admin).
 */
export function formatMoney(minor, { symbol = 'Rs' } = {}) {
  if (minor === null || minor === undefined) return '—'
  const negative = minor < 0
  const abs = Math.abs(minor)
  const rupees = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const paisa = String(abs % 100).padStart(2, '0')
  return `${negative ? '-' : ''}${symbol} ${rupees}${paisa === '00' ? '' : '.' + paisa}`
}

/** Paisa -> editable text, e.g. 150050 -> "1500.50", 150000 -> "1500". */
export function minorToInput(minor) {
  if (minor === null || minor === undefined) return ''
  const r = Math.floor(minor / 100)
  const p = minor % 100
  return p ? `${r}.${String(p).padStart(2, '0')}` : String(r)
}

/** "1500", "1,500.5" -> 150050 paisa; '' -> 0; invalid -> NaN. For live arithmetic in forms only. */
export function inputToMinor(text) {
  const s = String(text ?? '').replace(/,/g, '').trim()
  if (s === '') return 0
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN
  const [r, p = ''] = s.split('.')
  return Number(r) * 100 + Number(p.padEnd(2, '0'))
}
