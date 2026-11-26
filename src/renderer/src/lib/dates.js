/**
 * Date ranges in the user's local time zone, converted to UTC instants for the backend
 * (visits are stored in UTC). "Today" means the salon's local calendar day.
 */
const startOfLocalDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

export function todayRange() {
  const start = startOfLocalDay()
  return { from: start.toISOString(), to: addDays(start, 1).toISOString() }
}

/** Presets used by filters. `to` is exclusive. */
export const DATE_PRESETS = {
  today: { label: 'Today', range: () => todayRange() },
  yesterday: {
    label: 'Yesterday',
    range: () => {
      const s = addDays(startOfLocalDay(), -1)
      return { from: s.toISOString(), to: addDays(s, 1).toISOString() }
    }
  },
  week: { label: 'Last 7 days', range: () => ({ from: addDays(startOfLocalDay(), -6).toISOString(), to: addDays(startOfLocalDay(), 1).toISOString() }) },
  month: { label: 'Last 30 days', range: () => ({ from: addDays(startOfLocalDay(), -29).toISOString(), to: addDays(startOfLocalDay(), 1).toISOString() }) },
  all: { label: 'All time', range: () => ({}) }
}

/** <input type="date"> value ("2026-11-15") -> range covering that local day(s). */
export function customRange(fromDate, toDate) {
  const r = {}
  if (fromDate) {
    const [y, m, d] = fromDate.split('-').map(Number)
    r.from = new Date(y, m - 1, d).toISOString()
  }
  if (toDate) {
    const [y, m, d] = toDate.split('-').map(Number)
    r.to = new Date(y, m - 1, d + 1).toISOString()
  }
  return r
}

export function formatDate(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) // 22 Nov 2026 (one format app-wide)
}

export function formatTime(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) // 5:20 PM
}
