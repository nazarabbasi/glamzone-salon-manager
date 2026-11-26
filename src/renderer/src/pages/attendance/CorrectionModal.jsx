/** Super Admin correction of one working day. A reason is required; the original scans are kept. */
import { useState } from 'react'
import Modal from '../../components/Modal'
import { workDayLabel, timeOrDash } from './attendanceFormat'

export default function CorrectionModal({ row, onClose, onSaved }) {
  const [checkIn, setCheckIn] = useState(row.checkInTime ?? '')
  const [checkOut, setCheckOut] = useState(row.checkOutTime ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function save() {
    setError(null)
    if (reason.trim().length < 3) return setError('Please give a reason for this correction.')
    setBusy(true)
    try {
      await window.api.attendance.correct({ staffId: row.staffId, workDate: row.workDate, checkIn: checkIn || null, checkOut: checkOut || null, reason })
      onSaved()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Correct attendance — ${row.name}`}
      subtitle={workDayLabel(row.workDate)}
      onClose={onClose}
      busy={busy}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" id="correction-save" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save correction'}</button>
        </>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      <p className="muted small">
        Recorded scans: {row.punchTimes?.length ? row.punchTimes.map(timeOrDash).join(', ') : 'none'}. These are kept unchanged; the correction is
        shown instead and recorded in the Activity Log.
      </p>
      <div className="grid-form-2">
        <div className="field">
          <label htmlFor="corr-in">Check-in</label>
          <input id="corr-in" type="time" className="input" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="corr-out">Check-out</label>
          <input id="corr-out" type="time" className="input" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
        </div>
      </div>
      <p className="muted small">Leave check-out empty if there was none. A check-out before the working-day start (for example 01:30) counts as after midnight on this working day.</p>
      <div className="field">
        <label htmlFor="corr-reason">Reason (required)</label>
        <textarea id="corr-reason" className="input textarea" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to scan out; confirmed with the manager" />
      </div>
    </Modal>
  )
}
