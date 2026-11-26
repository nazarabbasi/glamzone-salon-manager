/**
 * Super Admin: work schedules (used only to mark late arrivals and scheduled off-days).
 * Salon-wide schedule plus optional per-employee schedules, each effective from a date. Schedules are
 * never edited — a newer one takes over from its date, so past days keep the rules they had.
 */
import { useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useLoad } from '../../lib/useLoad'
import { useToast } from '../../components/Toast'
import { workDayLabel, friendlyTime } from './attendanceFormat'

const ORDER = [1, 2, 3, 4, 5, 6, 0] // Monday first
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export default function SchedulesTab() {
  const toast = useToast()
  const list = useLoad(() => window.api.attendance.schedules(), [])
  const meta = useLoad(() => window.api.attendance.meta(), [])
  const [adding, setAdding] = useState(false)
  return (
    <div>
      <div className="tab-toolbar">
        <p className="muted small">Late = check-in after the scheduled start plus the grace minutes (Settings → Attendance). Days off never count as late.</p>
        <button className="btn btn-primary" onClick={() => setAdding(true)} disabled={!meta.data}><Icon name="plus" size={15} /> Add schedule</button>
      </div>
      {(list.error || meta.error) && <div className="alert alert-error">{list.error || meta.error}</div>}
      {list.data && !list.data.length && (
        <div className="alert alert-info">No schedule yet. Until one is added, nobody is marked late.</div>
      )}
      <div className="table-wrap">
        <table className="table" id="schedules-table">
          <thead>
            <tr><th>Applies to</th><th>From</th>{ORDER.map((d) => <th key={d}>{DAY[d]}</th>)}</tr>
          </thead>
          <tbody>
            {!list.data && <tr><td colSpan={9} className="table-empty">Loading…</td></tr>}
            {list.data?.map((s) => (
              <tr key={s.id}>
                <td className="cell-strong">{s.staffId ? s.staffName : 'Whole salon'}</td>
                <td>{workDayLabel(s.effectiveFrom, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                {ORDER.map((wd) => {
                  const d = s.days.find((x) => x.weekday === wd)
                  return <td key={wd} className="small">{d?.isWorking ? `${friendlyTime(d.start)}–${friendlyTime(d.end)}` : <span className="badge badge-neutral">Off</span>}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && (
        <AddScheduleModal
          meta={meta.data}
          onClose={() => setAdding(false)}
          onSaved={() => {
            toast.success('Schedule added.')
            setAdding(false)
            list.reload()
          }}
        />
      )}
    </div>
  )
}

function AddScheduleModal({ meta, onClose, onSaved }) {
  const [staffId, setStaffId] = useState('')
  const [from, setFrom] = useState(meta.today)
  const [days, setDays] = useState(() => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((wd) => [wd, { isWorking: wd !== 1, start: '10:00', end: '20:00' }])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const setDay = (wd, patch) => setDays((d) => ({ ...d, [wd]: { ...d[wd], ...patch } }))

  async function save() {
    setBusy(true)
    setError(null)
    try {
      await window.api.attendance.addSchedule({
        staffId: staffId ? Number(staffId) : null,
        effectiveFrom: from,
        days: [0, 1, 2, 3, 4, 5, 6].map((wd) => (days[wd].isWorking ? { weekday: wd, isWorking: true, start: days[wd].start, end: days[wd].end } : { weekday: wd, isWorking: false }))
      })
      onSaved()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Add work schedule"
      subtitle="Takes over from its start date. Earlier days keep their earlier schedule."
      onClose={onClose}
      busy={busy}
      width={560}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" id="schedule-save" onClick={save} disabled={busy || !from}>{busy ? 'Saving…' : 'Save schedule'}</button>
        </>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      <div className="grid-form-2">
        <div className="field">
          <label htmlFor="sched-staff">Applies to</label>
          <select id="sched-staff" className="select" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Whole salon</option>
            {meta.staff.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name} only</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="sched-from">Starting</label>
          <input id="sched-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
      </div>
      <table className="table schedule-edit">
        <tbody>
          {ORDER.map((wd) => (
            <tr key={wd}>
              <td className="cell-strong">{meta.weekdays[wd]}</td>
              <td>
                <label className="checkbox inline">
                  <input type="checkbox" checked={days[wd].isWorking} onChange={(e) => setDay(wd, { isWorking: e.target.checked })} />
                  <span>Working day</span>
                </label>
              </td>
              <td>
                {days[wd].isWorking ? (
                  <span className="row-gap">
                    <input type="time" className="input input-time" aria-label={`${meta.weekdays[wd]} start`} value={days[wd].start} onChange={(e) => setDay(wd, { start: e.target.value })} />
                    <span className="muted-text">to</span>
                    <input type="time" className="input input-time" aria-label={`${meta.weekdays[wd]} end`} value={days[wd].end} onChange={(e) => setDay(wd, { end: e.target.value })} />
                  </span>
                ) : (
                  <span className="muted-text">Day off</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  )
}
