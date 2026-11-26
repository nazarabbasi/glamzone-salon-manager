/** Super Admin: one working day (Today, or any date) — check-in, check-out, hours, status, late, corrections. */
import { useEffect, useState } from 'react'
import Icon from '../../components/Icon'
import { useLoad } from '../../lib/useLoad'
import { useToast } from '../../components/Toast'
import CorrectionModal from './CorrectionModal'
import { useAttendance } from '../../context/AttendanceContext'
import { STATUS_BADGE, workDayLabel, hoursLabel, timeOrDash, otLabel, friendlyTime } from './attendanceFormat'

export default function DayReport({ today = false, onOpenHistory }) {
  const toast = useToast()
  const [date, setDate] = useState('')
  const report = useLoad(() => window.api.attendance.daily(today || !date ? {} : { workDate: date }), [today, date])
  const [correcting, setCorrecting] = useState(null)
  const [exporting, setExporting] = useState(false)
  const [otOnly, setOtOnly] = useState(false)
  const d = report.data
  const { punchSeq } = useAttendance()
  useEffect(() => {
    if (punchSeq) report.reload() // a check-in/out was just recorded on this PC
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [punchSeq])
  useEffect(() => {
    if (!today) return undefined
    const t = setInterval(() => report.reload(), 60_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today])
  useEffect(() => {
    if (!today && d && !date) setDate(d.workDate)
  }, [today, d, date])

  const allRows = d?.rows ?? []
  const rows = otOnly ? allRows.filter((r) => r.overtime) : allRows
  const counts = {
    present: rows.filter((r) => r.checkIn).length,
    late: rows.filter((r) => r.late).length,
    missing: rows.filter((r) => r.status === 'missing_out').length,
    none: rows.filter((r) => r.status === 'none').length,
    overtime: allRows.filter((r) => r.overtime).length
  }

  async function exportCsv() {
    setExporting(true)
    try {
      const r = await window.api.attendance.exportDaily({ workDate: d.workDate })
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
          {today ? (
            <span className="cell-strong">{d ? workDayLabel(d.workDate) : 'Loading…'}</span>
          ) : (
            <>
              <label className="small muted" htmlFor="att-day">Working day</label>
              <input id="att-day" type="date" className="input input-date" value={date} max={d?.today} onChange={(e) => setDate(e.target.value)} />
            </>
          )}
        </div>
        <div className="row-gap">
          <label className="checkbox inline"><input type="checkbox" checked={otOnly} onChange={(e) => setOtOnly(e.target.checked)} /> Overtime only</label>
        <button className="btn" onClick={exportCsv} disabled={!d || exporting}>
          <Icon name="download" size={15} /> {exporting ? 'Saving…' : 'Export CSV'}
        </button>
        </div>
      </div>
      {report.error && <div className="alert alert-error">{report.error}</div>}
      <div className="stat-row">
        <div className="stat"><div className="stat-label">Checked in</div><div className="stat-value">{d ? counts.present : '…'}</div></div>
        <div className="stat"><div className="stat-label">Late arrivals</div><div className="stat-value">{d ? counts.late : '…'}</div></div>
        <div className="stat"><div className="stat-label">Missing check-outs</div><div className="stat-value">{d ? counts.missing : '…'}</div></div>
        <div className="stat"><div className="stat-label">No attendance recorded</div><div className="stat-value">{d ? counts.none : '…'}</div></div>
        <div className="stat">
          <div className="stat-label">Overtime (after {d ? friendlyTime(d.overtimeAfter) : '9:15 PM'})</div>
          <div className="stat-value">{d ? counts.overtime : '…'}</div>
          <div className="stat-foot">{d?.totals?.overtimeMinutes ? `${otLabel(d.totals.overtimeMinutes)} in total` : 'No overtime'}</div>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table attendance-table">
          <thead>
            <tr>
              <th>Employee</th><th>Check-in</th><th>Check-out</th><th>Hours</th><th>Overtime</th><th>Status</th><th className="col-actions" />
            </tr>
          </thead>
          <tbody>
            {!d && <tr><td colSpan={7} className="table-empty">Loading…</td></tr>}
            {d && !rows.length && <tr><td colSpan={7} className="table-empty">{otOnly ? 'No overtime on this day.' : 'No employees.'}</td></tr>}
            {rows.map((r) => (
              <tr key={r.staffId} className={r.active ? '' : 'row-muted'}>
                <td>
                  <button className="link-button cell-strong" onClick={() => onOpenHistory?.(r.staffId)}>{r.name}</button>
                  {!r.active && <span className="badge badge-neutral badge-inline">Inactive</span>}
                </td>
                <td>
                  {timeOrDash(r.checkInTime)}
                  {r.late && <span className="badge badge-warning badge-inline" title={`Scheduled start ${r.scheduledStart}`}>Late {r.lateMinutes} min</span>}
                </td>
                <td className="nowrap">{timeOrDash(r.checkOutTime)}{r.checkOutNextDay && <span className="next-day">next day</span>}</td>
                <td>{hoursLabel(r.workedMinutes)}</td>
                <td>{r.overtime ? <span className="ot-chip" title={`Counted from ${friendlyTime(r.overtimeAfter)}`}>+{otLabel(r.overtimeMinutes)}</span> : <span className="muted-text">—</span>}</td>
                <td>
                  <span className={`badge ${STATUS_BADGE[r.status]}`}>{r.statusLabel}</span>
                  {r.scheduledOff && <span className="cell-sub-muted"> · scheduled off-day</span>}
                  {r.corrected && <span className="badge badge-info badge-inline" title={`Corrected: ${r.correction?.reason ?? ''}`}>Corrected</span>}
                </td>
                <td className="col-actions">
                  <button className="btn btn-sm" onClick={() => setCorrecting({ ...r, workDate: d.workDate })}>Correct</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Overtime counts only when the check-out is after {d ? friendlyTime(d.overtimeAfter) : '9:15 PM'} (normal closing 8:30 PM; staying a few minutes
        longer is not overtime) and is measured from that time. “No attendance recorded” only means no scan was recorded — Glamzone never classifies a day as absence, leave or holiday. Corrections keep
        the original scans; they are listed in each employee’s history.
      </p>
      {correcting && (
        <CorrectionModal
          row={correcting}
          onClose={() => setCorrecting(null)}
          onSaved={() => {
            toast.success(`Attendance for ${correcting.name} corrected.`)
            setCorrecting(null)
            report.reload()
          }}
        />
      )}
    </div>
  )
}
