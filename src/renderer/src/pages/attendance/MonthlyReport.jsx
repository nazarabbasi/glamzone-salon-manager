/**
 * Super Admin monthly report — the attendance calendar: employees × days, with totals (days with
 * attendance, hours, late arrivals, missing check-outs, overtime days and overtime hours).
 * Overtime days carry a violet dot; the time of every day is in its tooltip.
 */
import { useState } from 'react'
import Icon from '../../components/Icon'
import { useLoad } from '../../lib/useLoad'
import { useToast } from '../../components/Toast'
import { hoursLabel, workDayLabel, otLabel, friendlyTime } from './attendanceFormat'

/** Class and short label of one day tile. */
function dayTile(c) {
  if (!c) return { cls: '', text: '' }
  if (c.status === 'none') return { cls: c.off ? 'cal-off' : 'cal-none', text: c.off ? 'off' : '·' }
  const base = c.status === 'missing_out' ? 'cal-missing' : c.late ? 'cal-late' : 'cal-present'
  return { cls: `${base}${c.ot ? ' cal-ot' : ''}${c.corrected ? ' cal-corrected' : ''}`, text: c.status === 'missing_out' ? '!' : '✓' }
}

function dayTitle(c) {
  if (!c) return ''
  if (!c.in) return c.off ? 'Scheduled off-day, no attendance recorded' : 'No attendance recorded'
  const parts = [`${friendlyTime(c.in)} – ${c.out ? `${friendlyTime(c.out)}${c.nextDay ? ' (next day)' : ''}` : 'no check-out'}`]
  if (c.late) parts.push('late')
  if (c.ot) parts.push(`overtime ${otLabel(c.ot)}`)
  if (c.corrected) parts.push('corrected')
  return parts.join(' · ')
}

export default function MonthlyReport({ onOpenHistory }) {
  const toast = useToast()
  const [month, setMonth] = useState('')
  const [otOnly, setOtOnly] = useState(false)
  const report = useLoad(() => window.api.attendance.monthly(month ? { month } : {}), [month])
  const [exporting, setExporting] = useState(false)
  const d = report.data
  const rows = (d?.rows ?? []).filter((r) => !otOnly || r.totals.overtimeDays > 0)
  const totalOt = (d?.rows ?? []).reduce((n, r) => n + r.totals.overtimeMinutes, 0)
  const totalOtDays = (d?.rows ?? []).reduce((n, r) => n + r.totals.overtimeDays, 0)

  async function exportCsv() {
    setExporting(true)
    try {
      const r = await window.api.attendance.exportMonthly({ month: d.month })
      if (r.saved) toast.success(`Saved ${r.fileName}.`)
    } catch (err) {
      toast.error(err.message)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div>
      <div className="tab-toolbar">
        <div className="row-gap">
          <label className="small muted" htmlFor="att-month">Month</label>
          <input id="att-month" type="month" className="input input-date" value={month || d?.month || ''} max={d?.today?.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />
          <label className="checkbox inline"><input type="checkbox" checked={otOnly} onChange={(e) => setOtOnly(e.target.checked)} /> Only employees with overtime</label>
        </div>
        <button className="btn" onClick={exportCsv} disabled={!d || exporting}>
          <Icon name="download" size={15} /> {exporting ? 'Saving…' : 'Export CSV'}
        </button>
      </div>
      {report.error && <div className="alert alert-error">{report.error}</div>}

      {d && (
        <div className="stat-row">
          <div className="stat"><div className="stat-label">Employees</div><div className="stat-value">{d.rows.length}</div></div>
          <div className="stat"><div className="stat-label">Late arrivals</div><div className="stat-value">{d.rows.reduce((n, r) => n + r.totals.lateArrivals, 0)}</div></div>
          <div className="stat"><div className="stat-label">Missing check-outs</div><div className="stat-value">{d.rows.reduce((n, r) => n + r.totals.missingCheckOuts, 0)}</div></div>
          <div className="stat">
            <div className="stat-label">Overtime this month</div>
            <div className="stat-value ot-text">{totalOt ? otLabel(totalOt) : '—'}</div>
            <div className="stat-foot">{totalOtDays} overtime day{totalOtDays === 1 ? '' : 's'} · after {friendlyTime(d.overtimeAfter)}</div>
          </div>
        </div>
      )}

      <div className="table-wrap month-wrap">
        <table className="table month-table">
          <thead>
            <tr>
              <th className="month-name">Employee</th>
              <th title="Days with attendance">Days</th>
              <th>Hours</th>
              <th title="Late arrivals">Late</th>
              <th title="Missing check-outs">Missing</th>
              <th title={`Overtime after ${d ? friendlyTime(d.overtimeAfter) : '9:15 PM'}`}>Overtime</th>
              {d?.days.map((day) => (
                <th key={day} className="month-day" title={workDayLabel(day)}>
                  {Number(day.slice(8))}
                  <div className="month-dow">{workDayLabel(day, { weekday: 'narrow' })}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!d && <tr><td colSpan={6} className="table-empty">Loading…</td></tr>}
            {d && !rows.length && <tr><td colSpan={6} className="table-empty">{otOnly ? 'No overtime this month.' : 'No employees.'}</td></tr>}
            {rows.map((r) => (
              <tr key={r.staffId}>
                <td className="month-name">
                  <button className="link-button cell-strong" onClick={() => onOpenHistory?.(r.staffId)}>{r.name}</button>
                </td>
                <td>{r.totals.daysWithAttendance}</td>
                <td className="nowrap">{hoursLabel(r.totals.workedMinutes)}</td>
                <td>{r.totals.lateArrivals}</td>
                <td>{r.totals.missingCheckOuts}</td>
                <td className="nowrap">
                  {r.totals.overtimeDays ? (
                    <span className="ot-text" title={`${r.totals.overtimeDays} overtime day${r.totals.overtimeDays === 1 ? '' : 's'}`}>
                      {otLabel(r.totals.overtimeMinutes)} <span className="muted-text">({r.totals.overtimeDays}d)</span>
                    </span>
                  ) : (
                    <span className="muted-text">—</span>
                  )}
                </td>
                {r.cells.map((c, i) => {
                  const t = dayTile(c)
                  return (
                    <td key={d.days[i]} title={dayTitle(c)}>
                      {c && <div className={`cal ${t.cls}`}>{t.text === 'off' ? '' : t.text}</div>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="cal-legend" aria-label="Legend">
        <span><span className="cal cal-present">✓</span> Present</span>
        <span><span className="cal cal-late">✓</span> Late arrival</span>
        <span><span className="cal cal-missing">!</span> Missing check-out</span>
        <span><span className="cal cal-present cal-ot">✓</span> Overtime (after {d ? friendlyTime(d.overtimeAfter) : '9:15 PM'})</span>
        <span><span className="cal cal-present cal-corrected">✓</span> Corrected</span>
        <span><span className="cal cal-none">·</span> No attendance recorded</span>
        <span><span className="cal cal-off" /> Scheduled off-day</span>
        <span className="muted-text">Hover a day for its times.</span>
      </div>
    </div>
  )
}
