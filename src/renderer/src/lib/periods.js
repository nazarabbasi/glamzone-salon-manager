/**
 * Report periods as Pakistan local dates ('YYYY-MM-DD'), matching the backend's reporting
 * calendar (Asia/Karachi, weeks Monday–Sunday) regardless of the Windows time-zone setting.
 */
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' })

export const pkToday = () => fmt.format(new Date())
export const pkDate = (iso) => fmt.format(new Date(iso))

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

function weekStart(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return addDays(dateStr, -((dow + 6) % 7))
}

const monthStart = (s) => `${s.slice(0, 7)}-01`
function monthEnd(s) {
  const [y, m] = s.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

export const PERIODS = {
  today: { label: 'Today', range: (t) => [t, t] },
  yesterday: { label: 'Yesterday', range: (t) => [addDays(t, -1), addDays(t, -1)] },
  thisWeek: { label: 'This week', range: (t) => [weekStart(t), t] },
  lastWeek: { label: 'Last week', range: (t) => [addDays(weekStart(t), -7), addDays(weekStart(t), -1)] },
  thisMonth: { label: 'This month', range: (t) => [monthStart(t), t] },
  lastMonth: {
    label: 'Last month',
    range: (t) => {
      const prev = addDays(monthStart(t), -1)
      return [monthStart(prev), monthEnd(prev)]
    }
  },
  last90: { label: 'Last 90 days', range: (t) => [addDays(t, -89), t] },
  thisYear: { label: 'This year', range: (t) => [`${t.slice(0, 4)}-01-01`, t] },
  custom: { label: 'Custom…', range: null }
}

export function periodRange(key, custom = {}) {
  const t = pkToday()
  if (key === 'custom') return [custom.from || t, custom.to || t]
  return PERIODS[key].range(t)
}

/** Human label for a bucket key at a grain. */
export function bucketLabel(key, grain) {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (grain === 'month') return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' })
  const s = date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return grain === 'week' ? `Week of ${s}` : s
}

export function formatPkDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}
