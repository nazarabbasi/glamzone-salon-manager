/** Visualise: periods, comparison periods and number formats. Pakistan dates (Asia/Karachi). */
import { pkToday, addDays, PERIODS } from '../../lib/periods'
import { formatMoney } from '../../lib/money'

export const VIS_PERIODS = {
  today: { label: 'Today', range: PERIODS.today.range },
  yesterday: { label: 'Yesterday', range: PERIODS.yesterday.range },
  last7: { label: 'Last 7 days', range: (t) => [addDays(t, -6), t] },
  last30: { label: 'Last 30 days', range: (t) => [addDays(t, -29), t] },
  thisWeek: { label: 'This week', range: PERIODS.thisWeek.range },
  lastWeek: { label: 'Last week', range: PERIODS.lastWeek.range },
  thisMonth: { label: 'This month', range: PERIODS.thisMonth.range },
  lastMonth: { label: 'Last month', range: PERIODS.lastMonth.range },
  last90: { label: 'Last 90 days', range: (t) => [addDays(t, -89), t] },
  thisYear: { label: 'This year', range: PERIODS.thisYear.range },
  custom: { label: 'Custom range…', range: null }
}

export const COMPARE_OPTIONS = {
  none: 'No comparison',
  previous: 'Previous period',
  lastYear: 'Same dates last year',
  custom: 'Custom comparison…'
}

const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5) + 1
const minusYear = (d) => {
  const [y, m, dd] = d.split('-').map(Number)
  const t = new Date(Date.UTC(y - 1, m - 1, dd))
  if (t.getUTCMonth() !== m - 1) t.setUTCDate(0) // 29 Feb → 28 Feb
  return t.toISOString().slice(0, 10)
}

export function periodFor(key, custom) {
  const t = pkToday()
  if (key === 'custom') return [custom.from || t, custom.to || t]
  return VIS_PERIODS[key].range(t)
}

export function comparisonFor(mode, [from, to], custom) {
  if (mode === 'previous') {
    const n = days(from, to)
    return [addDays(from, -n), addDays(from, -1)]
  }
  if (mode === 'lastYear') return [minusYear(from), minusYear(to)]
  if (mode === 'custom' && custom.from && custom.to) return [custom.from, custom.to]
  return null
}

/** "Rs 12.5k" / "Rs 1.24M" for axes; full amounts in tooltips and tables. */
export function moneyCompact(minor) {
  const r = minor / 100
  const a = Math.abs(r)
  if (a >= 1e6) return `Rs ${(r / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.?0+$/, '')}M`
  if (a >= 1e3) return `Rs ${(r / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '')}k`
  return `Rs ${Math.round(r)}`
}

export const money = (m) => formatMoney(m)
export const count = (n) => (n ?? 0).toLocaleString('en-US')
export const percentBp = (bp) => (bp === null || bp === undefined ? '—' : `${Math.round(bp / 100)}%`)
export const percent = (v) => `${Math.round(v)}%`
export function hours(minutes) {
  if (minutes === null || minutes === undefined) return '—'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}
export const hoursAxis = (minutes) => `${Math.round((minutes / 60) * 10) / 10} h`

/** Axis label for a bucket key at a grain: "22 Nov", "Nov 2026". */
export function shortBucket(key, grain) {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (grain === 'month') return date.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' })
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}
export function longBucket(key, grain) {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (grain === 'month') return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const s = date.toLocaleDateString('en-GB', { weekday: grain === 'day' ? 'short' : undefined, day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return grain === 'week' ? `Week of ${s}` : s
}
export function prettyRange(from, to) {
  const f = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return from === to ? f(from) : `${f(from)} – ${f(to)}`
}

/** Change vs the comparison period: { pct, dir } — null when there is nothing to compare with. */
export function trend(now, before, { lowerIsBetter = false } = {}) {
  if (now === null || now === undefined || before === null || before === undefined) return null
  if (before === 0) return now === 0 ? { pct: 0, dir: 'flat', good: true } : { pct: null, dir: 'up', good: !lowerIsBetter }
  const pct = ((now - before) / Math.abs(before)) * 100
  const dir = Math.abs(pct) < 0.5 ? 'flat' : pct > 0 ? 'up' : 'down'
  return { pct, dir, good: dir === 'flat' ? true : (dir === 'up') !== lowerIsBetter }
}
