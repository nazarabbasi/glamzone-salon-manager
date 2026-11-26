/**
 * Guided fingerprint enrolment (Super Admin). While this dialog is open, scans go to the enrolment
 * instead of attendance. Impressions must agree with each other; then one confirming test scan.
 * Nothing is stored until the test scan matches.
 */
import { useEffect, useRef, useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useAttendance, ScannerStatus } from '../../context/AttendanceContext'

const QUALITY_TEXT = {
  NotCentered: 'Place the finger in the middle of the glass.',
  TooLight: 'Press a little firmer.',
  TooDark: 'Press more lightly.',
  NotEnoughFeatures: 'Cover more of the glass.',
  LowContrast: 'Press firmly and flat.'
}

export default function EnrolModal({ employee, fingers, taken, onClose }) {
  const { setScanHandler, scanner } = useAttendance()
  // Index fingers usually enrol best: offer them first.
  const preferred = ['right_index', 'left_index', ...Object.keys(fingers)]
  const [finger, setFinger] = useState(preferred.find((f) => fingers[f] && !taken.includes(f)) ?? '')
  const [phase, setPhase] = useState('choose') // choose | scanning | done | refused
  const [progress, setProgress] = useState({ done: 0, need: 3, test: false })
  const [message, setMessage] = useState(null)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)
  const busyRef = useRef(false)
  const startedRef = useRef(false)

  // Always hand scanning back to attendance and cancel an unfinished enrolment when the dialog closes.
  useEffect(
    () => () => {
      setScanHandler(null)
      if (startedRef.current) window.api.fingerprints.enrolCancel().catch(() => {})
    },
    [setScanHandler]
  )

  async function onScan({ sample, quality }) {
    if (busyRef.current) return
    busyRef.current = true
    setError(null)
    try {
      if (quality && quality !== 'Good' && QUALITY_TEXT[quality]) setMessage({ tone: 'warning', text: QUALITY_TEXT[quality] })
      const r = await window.api.fingerprints.enrolSample({ sample, quality })
      if (r.step === 'impression') {
        setProgress((p) => ({ ...p, done: r.done, need: r.need }))
        setMessage({ tone: 'success', text: `Impression ${r.done} of ${r.need} accepted. Lift the finger and place it again.` })
      } else if (r.step === 'retry') {
        setMessage({ tone: 'warning', text: r.message })
      } else if (r.step === 'test') {
        setProgress((p) => ({ ...p, done: r.done, need: r.need, test: true }))
        setMessage({ tone: 'info', text: r.message })
      } else if (r.step === 'test_retry') {
        setMessage({ tone: 'warning', text: r.message })
      } else if (r.step === 'enrolled') {
        startedRef.current = false
        setScanHandler(null)
        setResult(r)
        setPhase('done')
      } else if (r.step === 'refused') {
        startedRef.current = false
        setScanHandler(null)
        setMessage({ tone: 'error', text: r.message })
        setPhase('refused')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      busyRef.current = false
    }
  }

  async function start() {
    setError(null)
    try {
      const r = await window.api.fingerprints.enrolStart({ staffId: employee.id, finger })
      startedRef.current = true
      setProgress({ done: 0, need: r.need, test: false })
      setMessage({ tone: 'info', text: `Place ${employee.name}’s ${r.finger.toLowerCase()} flat in the middle of the reader.` })
      setPhase('scanning')
      setScanHandler(onScan)
    } catch (err) {
      setError(err.message)
    }
  }

  const done = phase === 'done'
  return (
    <Modal
      title={`Enrol a fingerprint — ${employee.name}`}
      onClose={() => onClose(done)}
      width={520}
      footer={
        phase === 'choose' ? (
          <>
            <button className="btn" onClick={() => onClose(false)}>Cancel</button>
            <button className="btn btn-primary" id="enrol-start" onClick={start} disabled={!finger}>Start enrolment</button>
          </>
        ) : (
          <button className={`btn ${done ? 'btn-primary' : ''}`} id="enrol-close" onClick={() => onClose(done)}>{done ? 'Done' : phase === 'refused' ? 'Close' : 'Cancel enrolment'}</button>
        )
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      {phase === 'choose' && (
        <>
          <div className="field">
            <label htmlFor="enrol-finger">Finger</label>
            <select id="enrol-finger" className="select" value={finger} onChange={(e) => setFinger(e.target.value)}>
              {Object.entries(fingers).map(([k, label]) => (
                <option key={k} value={k} disabled={taken.includes(k)}>{label}{taken.includes(k) ? ' (enrolled)' : ''}</option>
              ))}
            </select>
          </div>
          <p className="muted small">
            The employee places the same finger several times; the placements must agree with each other. Then one test scan confirms it.
            Index fingers usually work best. Glamzone must be the window in front while scanning.
          </p>
        </>
      )}
      {phase === 'scanning' && (
        <div className="enrol-progress">
          <ScannerStatus />
          <div className="enrol-steps" aria-label="Enrolment progress">
            {Array.from({ length: progress.need }, (_, i) => (
              <span key={i} className={`enrol-step${i < progress.done ? ' enrol-step-done' : ''}`}>
                {i < progress.done ? <Icon name="check" size={14} /> : i + 1}
              </span>
            ))}
            <span className={`enrol-step enrol-step-test${progress.test ? ' enrol-step-active' : ''}`}>Test</span>
          </div>
          {message && <div className={`alert alert-${message.tone}`} id="enrol-message">{message.text}</div>}
          {!scanner.ready && <p className="muted small">{scanner.detail ?? scanner.label}</p>}
        </div>
      )}
      {phase === 'refused' && message && <div className="alert alert-error" id="enrol-message">{message.text}</div>}
      {done && result && (
        <div className="alert alert-success" id="enrol-message">
          <strong>{result.finger}</strong> enrolled for {result.employee} (test scan score {result.testScore}). They can now check in and out with
          this finger.
        </div>
      )}
    </Modal>
  )
}
