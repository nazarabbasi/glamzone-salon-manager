/** Admin view: today only — name, check-in, check-out, Present / Not checked in. Nothing else. */
import { useEffect } from 'react'
import { useLoad } from '../../lib/useLoad'
import { friendlyTime, useAttendance } from '../../context/AttendanceContext'
import { workDayLabel } from './attendanceFormat'

export default function AdminToday() {
  const today = useLoad(() => window.api.attendance.today(), [])
  const { punchSeq } = useAttendance()
  useEffect(() => {
    if (punchSeq) today.reload() // a check-in/out was just recorded on this PC
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [punchSeq])
  useEffect(() => {
    const t = setInterval(() => today.reload(), 60_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const rows = today.data?.rows ?? []
  const present = rows.filter((r) => r.status === 'Present').length
  return (
    <>
      {today.error && <div className="alert alert-error">{today.error}</div>}
      <div className="stat-row">
        <div className="stat"><div className="stat-label">Working day</div><div className="stat-value stat-value-sm">{today.data ? workDayLabel(today.data.workDate) : '…'}</div></div>
        <div className="stat"><div className="stat-label">Checked in</div><div className="stat-value">{today.data ? present : '…'}</div></div>
        <div className="stat"><div className="stat-label">Not checked in</div><div className="stat-value">{today.data ? rows.length - present : '…'}</div></div>
      </div>
      <div className="table-wrap">
        <table className="table" id="admin-today">
          <thead>
            <tr><th>Employee</th><th>Check-in</th><th>Check-out</th><th>Status</th></tr>
          </thead>
          <tbody>
            {!today.data && <tr><td colSpan={4} className="table-empty">Loading…</td></tr>}
            {today.data && !rows.length && <tr><td colSpan={4} className="table-empty">No active employees.</td></tr>}
            {rows.map((r) => (
              <tr key={r.name}>
                <td className="cell-strong">{r.name}</td>
                <td>{r.checkIn ? friendlyTime(r.checkIn) : <span className="muted-text">—</span>}</td>
                <td>{r.checkOut ? friendlyTime(r.checkOut) : <span className="muted-text">—</span>}</td>
                <td>{r.status === 'Present' ? <span className="badge badge-success">Present</span> : <span className="badge badge-neutral">Not checked in</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
