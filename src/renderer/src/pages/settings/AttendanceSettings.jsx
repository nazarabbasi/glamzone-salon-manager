/**
 * Settings → Attendance (Super Admin). Values are validated again by the backend (settings.js);
 * the match threshold can never go below 40. Threshold and enrolment quality are PROVISIONAL until
 * fingerprint validation (G1/G2) is complete.
 */
import { useEffect, useState } from 'react'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'
import { useAttendance } from '../../context/AttendanceContext'

const NUMBERS = [
  { field: 'attendanceLateGraceMinutes', label: 'Late after (grace minutes)', min: 0, max: 120, help: 'A check-in this many minutes after the scheduled start is not late.' },
  { field: 'attendanceDuplicateSeconds', label: 'Ignore repeat scans within (seconds)', min: 30, max: 600, help: 'A second scan within this time is not recorded again.' },
  { field: 'attendanceConfirmSeconds', label: 'Show confirmation for (seconds)', min: 2, max: 15, help: 'How long the name and time stay on screen after a scan.' },
  { field: 'attendanceMatchThreshold', label: 'Fingerprint match threshold', min: 40, max: 200, provisional: true, help: 'Higher = stricter. Never below 40.' },
  { field: 'attendanceEnrolMinAgreement', label: 'Enrolment minimum agreement', min: 40, max: 200, provisional: true, help: 'How closely the enrolment placements must agree with each other.' }
]

export default function AttendanceSettings({ settings, onSaved }) {
  const toast = useToast()
  const { refreshStatus } = useAttendance()
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (settings) {
      setForm({
        attendanceDayStart: settings.attendanceDayStart,
        attendanceOvertimeAfter: settings.attendanceOvertimeAfter ?? '21:15',
        attendanceEnrolImpressions: settings.attendanceEnrolImpressions,
        ...Object.fromEntries(NUMBERS.map((n) => [n.field, String(settings[n.field])]))
      })
    }
  }, [settings])

  async function update(patch, message) {
    setBusy(true)
    setError(null)
    try {
      await window.api.settings.update(patch)
      toast.success(message)
      onSaved()
      refreshStatus()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function saveDetails(e) {
    e.preventDefault()
    const patch = { attendanceDayStart: form.attendanceDayStart, attendanceOvertimeAfter: form.attendanceOvertimeAfter, attendanceEnrolImpressions: Number(form.attendanceEnrolImpressions) }
    for (const n of NUMBERS) {
      const v = Number(form[n.field])
      if (!Number.isInteger(v) || v < n.min || v > n.max) return setError(`${n.label}: enter a whole number from ${n.min} to ${n.max}.`)
      patch[n.field] = v
    }
    const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => settings[k] !== v))
    if (!Object.keys(changed).length) return toast.info('Nothing changed.')
    update(changed, 'Attendance settings saved.')
  }

  const Switch = ({ field, on, offMsg, onMsg, id }) => (
    <button
      type="button"
      role="switch"
      id={id}
      className="switch"
      aria-checked={settings?.[field] === true}
      disabled={busy || !settings}
      aria-label={on}
      onClick={() => update({ [field]: !settings[field] }, settings[field] ? offMsg : onMsg)}
    />
  )

  return (
    <>
      {error && <div className="alert alert-error">{error}</div>}
      <section className="card">
        <div className="settings-row">
          <div>
            <div className="cell-strong"><Icon name="fingerprint" size={16} /> Fingerprint attendance</div>
            <p className="muted small">
              Staff check in and out with the DigitalPersona 4500 reader on the sign-in screen (and while anyone is signed in), whenever Glamzone is
              the window in front. Needs the HID Authentication Device Client.
            </p>
          </div>
          <Switch field="attendanceEnabled" id="att-enabled" on="Fingerprint attendance" onMsg="Fingerprint attendance turned on." offMsg="Fingerprint attendance turned off." />
        </div>
      </section>

      {form && (
        <form className="card" onSubmit={saveDetails} noValidate>
          <div className="alert alert-warning small">
            <strong>Provisional values.</strong> The match threshold, enrolment agreement and number of impressions are still being validated (G1/G2).
            Change them only on advice from the validation results.
          </div>
          <div className="grid-form-2">
            <div className="field">
              <label htmlFor="att-day-start">Working day starts at</label>
              <input id="att-day-start" type="time" className="input" value={form.attendanceDayStart} onChange={(e) => setForm({ ...form, attendanceDayStart: e.target.value })} />
              <span className="muted small">Scans before this time count for the previous working day.</span>
            </div>
            <div className="field">
              <label htmlFor="att-ot">Overtime starts after</label>
              <input id="att-ot" type="time" className="input" value={form.attendanceOvertimeAfter} onChange={(e) => setForm({ ...form, attendanceOvertimeAfter: e.target.value })} />
              <span className="muted small">Normal hours are 10:00 AM – 8:30 PM. A check-out after this time (9:15 PM by default) is overtime, counted from this time. Staying a few minutes after closing is not.</span>
            </div>
            <div className="field">
              <label htmlFor="att-impressions">Enrolment impressions per finger <span className="badge badge-warning badge-inline">Provisional</span></label>
              <select id="att-impressions" className="select" value={form.attendanceEnrolImpressions} onChange={(e) => setForm({ ...form, attendanceEnrolImpressions: Number(e.target.value) })}>
                <option value={3}>3</option>
                <option value={4}>4</option>
              </select>
            </div>
            {NUMBERS.map((n) => (
              <div className="field" key={n.field}>
                <label htmlFor={`set-${n.field}`}>
                  {n.label} {n.provisional && <span className="badge badge-warning badge-inline">Provisional</span>}
                </label>
                <input id={`set-${n.field}`} className="input" inputMode="numeric" value={form[n.field]} onChange={(e) => setForm({ ...form, [n.field]: e.target.value })} />
                <span className="muted small">{n.help} ({n.min}–{n.max})</span>
              </div>
            ))}
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" id="att-save" disabled={busy}>{busy ? 'Saving…' : 'Save attendance settings'}</button>
          </div>
        </form>
      )}

      <h2 className="section-title">Reception mode</h2>
      <section className="card">
        <div className="settings-row">
          <div>
            <div className="cell-strong"><Icon name="settings" size={16} /> Start Glamzone with Windows</div>
            <p className="muted small">After someone signs in to Windows, Glamzone opens by itself on the attendance sign-in screen. (Windows sign-in stays manual.)</p>
          </div>
          <Switch field="receptionStartWithWindows" id="rec-startup" on="Start with Windows" onMsg="Glamzone will start when Windows signs in." offMsg="Glamzone will no longer start with Windows." />
        </div>
        <div className="settings-row">
          <div>
            <div className="cell-strong"><Icon name="box" size={16} /> Close button keeps Glamzone in the tray</div>
            <p className="muted small">While attendance is on, closing the window hides Glamzone next to the clock instead of quitting. Scanning pauses while it is hidden. Quit from the tray icon.</p>
          </div>
          <Switch field="receptionCloseToTray" id="rec-tray" on="Close to tray" onMsg="Closing will keep Glamzone in the tray." offMsg="Closing will quit Glamzone." />
        </div>
        <div className="settings-row">
          <div>
            <div className="cell-strong"><Icon name="alertTriangle" size={16} /> Allow the screen to turn off</div>
            <p className="muted small">
              Off (recommended): while attendance is on, Glamzone keeps the screen and computer awake. Leave this off until the overnight display-off
              test has passed. Windows must not lock the screen — a locked screen stops scanning.
            </p>
          </div>
          <Switch field="receptionAllowDisplayOff" id="rec-display" on="Allow display off" onMsg="The screen may now turn off (the computer stays awake)." offMsg="The screen will stay on while attendance is active." />
        </div>
      </section>
    </>
  )
}
