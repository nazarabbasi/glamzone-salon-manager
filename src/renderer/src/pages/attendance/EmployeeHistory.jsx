/** Super Admin: one employee's working days in a period, with every correction and its reason. */
import { useEffect, useState } from 'react'
import { useLoad } from '../../lib/useLoad'
import { useToast } from '../../components/Toast'
import CorrectionModal from './CorrectionModal'
import { STATUS_BADGE, workDayLabel, hoursLabel, timeOrDash, otLabel, friendlyTime } from './attendanceFormat'

const minusDays = (d, n) => {
  const [y, m, day] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, day - n)).toISOString().slice(0, 10)
}

export default function EmployeeHistory({ initialStaffId }) {
  const toast = useToast()
  const meta = useLoad(() => window.api.attendance.meta(), [])
  const [staffId, setStaffId] = useState(initialStaffId ?? '')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [correcting, setCorrecting] = useState(null)
  const [filter, setFilter] = useState('all') // all | overtime | none
  useEffect(() => {
    if (meta.data && !to) {
      setTo(meta.data.today)
      setFrom(minusDays(meta.data.today, 30))
    }
    if (meta.data && !staffId && meta.data.staff.length) setStaffId(meta.data.staff[0].id)
  }, [meta.data, to, staffId])
  const ready = staffId && from && to
  const hist = useLoad(() => (ready ? window.api.attendance.history({ staffId: Number(staffId), from, to }) : Promise.resolve(null)), [staffId, from, to])
  const h = hist.data
  const days = (h?.days ?? []).filter((x) => filter === 'all' || (filter === 'overtime' ? x.overtime : !x.overtime))

  return (
    <div>
      <div className="tab-toolbar">
        <div className="row-gap">
          <select className="select" aria-label="Employee" id="hist-staff" value={staffId} onChange={(e) => setStaffId(Number(e.target.value))}>
            {meta.data?.staff.map((s) => (
              <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inactive)'}</option>
            ))}
          </select>
          <label className="small muted" htmlFor="hist-from">From</label>
          <input id="hist-from" type="date" className="input input-date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <label className="small muted" htmlFor="hist-to">To</label>
          <input id="hist-to" type="date" className="input input-date" value={to} max={meta.data?.today} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="segmented" role="group" aria-label="Overtime filter">
          {[['all', 'All days'], ['overtime', 'Overtime'], ['none', 'No overtime']].map(([k, l]) => (
            <button key={k} type="button" className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </div>
      {(meta.error || hist.error) && <div className="alert alert-error">{meta.error || hist.error}</div>}
      {h && (
        <div className="stat-row">
          <div className="stat"><div className="stat-label">Days with attendance</div><div className="stat-value">{h.days.filter((x) => x.checkIn).length}</div></div>
          <div className="stat"><div className="stat-label">Hours worked</div><div className="stat-value stat-value-sm">{hoursLabel(h.days.reduce((n, x) => n + (x.workedMinutes ?? 0), 0))}</div></div>
          <div className="stat"><div className="stat-label">Late arrivals</div><div className="stat-value">{h.days.filter((x) => x.late).length}</div></div>
          <div className="stat"><div className="stat-label">Missing check-outs</div><div className="stat-value">{h.days.filter((x) => x.status === 'missing_out').length}</div></div>
          <div className="stat">
            <div className="stat-label">Overtime (after {friendlyTime(h.overtimeAfter)})</div>
            <div className="stat-value ot-text">{h.totals.overtimeMinutes ? otLabel(h.totals.overtimeMinutes) : '—'}</div>
            <div className="stat-foot">{h.totals.overtimeDays} overtime day{h.totals.overtimeDays === 1 ? '' : 's'}</div>
          </div>
        </div>
      )}
      <div className="table-wrap">
        <table className="table attendance-table">
          <thead>
            <tr><th>Working day</th><th>Check-in</th><th>Check-out</th><th>Hours</th><th>Overtime</th><th>Status</th><th>Scans</th><th className="col-actions" /></tr>
          </thead>
          <tbody>
            {!h && <tr><td colSpan={8} className="table-empty">{ready ? 'Loading…' : 'Choose an employee.'}</td></tr>}
            {h && !days.length && <tr><td colSpan={8} className="table-empty">No days match this filter.</td></tr>}
            {days.map((r) => (
              <tr key={r.workDate}>
                <td>{workDayLabel(r.workDate, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td>
                  {timeOrDash(r.checkInTime)}
                  {r.late && <span className="badge badge-warning badge-inline">Late {r.lateMinutes} min</span>}
                </td>
                <td className="nowrap">{timeOrDash(r.checkOutTime)}{r.checkOutNextDay && <span className="next-day">next day</span>}</td>
                <td>{hoursLabel(r.workedMinutes)}</td>
                <td>{r.overtime ? <span className="ot-chip">+{otLabel(r.overtimeMinutes)}</span> : <span className="muted-text">—</span>}</td>
                <td>
                  <span className={`badge ${STATUS_BADGE[r.status]}`}>{r.statusLabel}</span>
                  {r.scheduledOff && <span className="cell-sub-muted"> · scheduled off-day</span>}
                  {r.corrected && <span className="badge badge-info badge-inline">Corrected</span>}
                </td>
                <td className="cell-sub-muted">{r.punchTimes.length ? r.punchTimes.map(timeOrDash).join(', ') : '—'}</td>
                <td className="col-actions">
                  <button className="btn btn-sm" onClick={() => setCorrecting({ ...r, name: h.staff.name })}>Correct</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Corrections</h2>
      <div className="table-wrap">
        <table className="table" id="hist-corrections">
          <thead>
            <tr><th>Working day</th><th>Check-in</th><th>Check-out</th><th>Reason</th><th>By</th><th>When</th></tr>
          </thead>
          <tbody>
            {h && !h.corrections.length && <tr><td colSpan={6} className="table-empty">No corrections in this period.</td></tr>}
            {h?.corrections.map((c, i) => (
              <tr key={i}>
                <td>{workDayLabel(c.workDate, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td>{timeOrDash(c.checkInTime)}</td>
                <td>{timeOrDash(c.checkOutTime)}</td>
                <td>{c.reason}</td>
                <td>{c.byName ?? '—'}</td>
                <td className="cell-sub-muted">{new Date(c.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {correcting && (
        <CorrectionModal
          row={correcting}
          onClose={() => setCorrecting(null)}
          onSaved={() => {
            toast.success('Attendance corrected.')
            setCorrecting(null)
            hist.reload()
          }}
        />
      )}
    </div>
  )
}
