/** Display helpers for attendance screens (times come from the backend as Pakistan 'HH:MM'). */
import { friendlyTime } from '../../context/AttendanceContext'

export const STATUS_BADGE = {
  present: 'badge-success',
  checked_in: 'badge-accent',
  missing_out: 'badge-warning',
  none: 'badge-neutral'
}

/** 'YYYY-MM-DD' → 'Saturday, 21 November 2026' (a working day, not a time zone conversion). */
export function workDayLabel(d, opts = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) {
  if (!d) return ''
  const [y, m, day] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })
}

export const hoursLabel = (minutes) => (minutes === null || minutes === undefined ? '—' : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`)
export const timeOrDash = (hhmm) => (hhmm ? friendlyTime(hhmm) : '—')
export { friendlyTime }

/** Overtime duration: 15 → "15 min", 105 → "1 h 45 min". */
export const otLabel = (minutes) => (!minutes ? '—' : minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`)
