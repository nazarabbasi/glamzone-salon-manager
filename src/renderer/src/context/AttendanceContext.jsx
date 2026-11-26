/**
 * Fingerprint attendance in the window (docs/fingerprint-attendance.md).
 *
 * One instance of HID's official browser API (Fingerprint.WebApi, loaded from renderer/vendor) runs for
 * the whole app — on the sign-in screen and while anyone is signed in. Every scan is sent to the main
 * process, which matches it and records attendance; the window only ever receives name, action and time.
 * While a Super Admin enrolment is open, scans go to the enrolment instead (setScanHandler).
 *
 * Rules:
 *  - Scanner problems never block anything else: every call is guarded; without the HID Agent the
 *    status simply says so and the rest of Glamzone (including sign-in) works normally.
 *  - HID's Agent only delivers scans while this window has focus. The status shows "paused" when
 *    Glamzone is not in front and scanning resumes by itself when it is.
 *  - The fingerprint image (PNG) is passed straight on and not kept here.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../components/Icon'

const AttendanceContext = createContext(null)
const STATUS_POLL_MS = 30_000
const RECONNECT_RESTART_MS = 8_000

const QUALITY_HINT = {
  NoImage: 'Place your finger on the reader.',
  TooLight: 'Press a little firmer.',
  TooDark: 'Press more lightly, or dry your finger.',
  TooNoisy: 'Clean the reader glass and try again.',
  LowContrast: 'Press firmly and flat.',
  NotEnoughFeatures: 'Cover more of the glass with your finger.',
  NotCentered: 'Place your finger in the middle of the glass.',
  NotAFinger: 'Please use a finger.',
  TooHigh: 'Move your finger down a little.',
  TooLow: 'Move your finger up a little.',
  TooLeft: 'Move your finger to the right.',
  TooRight: 'Move your finger to the left.',
  TooFast: 'Hold your finger still for a moment.',
  TooSkewed: 'Place your finger straight.',
  PressureTooHard: 'Press more lightly.',
  PressureTooLight: 'Press a little firmer.',
  WetFinger: 'Dry your finger and try again.',
  RotatedTooMuch: 'Place your finger straight.'
}

// One time format everywhere (sign-in clock, check-in overlays, reports): "6:38 AM".
const pkTime24 = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const pkDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
/** '14:05' (Pakistan, from the backend) → '2:05 PM' */
export function friendlyTime(hhmm) {
  if (!hhmm) return ''
  const [h, m] = hhmm.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
export const pakistanNow = () => ({ time: friendlyTime(pkTime24.format(new Date())), date: pkDate.format(new Date()) })

export function AttendanceProvider({ children }) {
  const [backend, setBackend] = useState(null) // attendance:status
  const [sdk, setSdk] = useState('loading') // loading | missing | ok
  const [agent, setAgent] = useState('connecting') // connecting | ok | failed
  const [reader, setReader] = useState('unknown') // unknown | connected | disconnected
  const [focused, setFocused] = useState(() => document.hasFocus())
  // Bumped after every recorded check-in/check-out so open attendance views refresh at once.
  const [punchSeq, setPunchSeq] = useState(0)
  const [overlay, setOverlay] = useState(null)
  const [enrolling, setEnrolling] = useState(false)
  const apiRef = useRef(null)
  const handlerRef = useRef(null) // enrolment scan handler
  const busyRef = useRef(false)
  const lastQualityRef = useRef(null)
  const backendRef = useRef(null)
  const lastStartedRef = useRef(0)
  backendRef.current = backend

  const refreshStatus = useCallback(async () => {
    try {
      setBackend(await window.api.attendance.status())
    } catch {
      setBackend(null)
    }
  }, [])

  const show = useCallback((o) => setOverlay({ ...o, id: Date.now() + Math.random() }), [])
  const report = (event) => window.api.attendance.readerEvent({ event }).catch(() => {})

  // ---- HID WebApi (once for the whole app)
  useEffect(() => {
    if (typeof window.Fingerprint === 'undefined' || typeof window.WebSdk === 'undefined') {
      setSdk('missing')
      setAgent('failed')
      return undefined
    }
    setSdk('ok')
    let alive = true
    let api
    try {
      api = new window.Fingerprint.WebApi()
    } catch {
      setSdk('missing')
      setAgent('failed')
      return undefined
    }
    apiRef.current = api
    const start = async (why) => {
      try {
        await api.startAcquisition(window.Fingerprint.SampleFormat.PngImage)
        if (alive) setAgent('ok')
      } catch {
        /* Agent unreachable or no reader: the status shows it; we retry on reconnect */
        void why
      }
    }
    const checkDevices = async () => {
      try {
        const ids = await api.enumerateDevices()
        if (!alive) return
        setAgent('ok')
        readerState = ids.length ? 'connected' : 'disconnected'
        setReader(readerState)
      } catch {
        if (alive) setAgent('failed')
      }
    }
    api.onCommunicationFailed = () => {
      if (!alive) return
      setAgent('failed')
      report('agent_unavailable')
    }
    api.onAcquisitionStarted = () => {
      lastStartedRef.current = Date.now()
      if (alive) setAgent('ok')
    }
    let readerState = 'unknown'
    api.onDeviceDisconnected = () => {
      if (!alive) return
      readerState = 'disconnected'
      setReader('disconnected')
      report('disconnected')
    }
    api.onDeviceConnected = () => {
      if (!alive) return
      if (readerState === 'disconnected') {
        report('connected')
        // HID usually resumes capture by itself after a replug; restart only if it did not.
        const since = Date.now()
        setTimeout(() => {
          if (alive && lastStartedRef.current < since) start('after reconnect')
        }, RECONNECT_RESTART_MS)
      }
      readerState = 'connected'
      setReader('connected')
    }
    api.onQualityReported = (e) => {
      const q = window.Fingerprint.QualityCode[e.quality] ?? String(e.quality)
      lastQualityRef.current = { q, at: Date.now() }
      if (e.quality !== 0 && QUALITY_HINT[q] && !handlerRef.current) show({ kind: 'retry', message: QUALITY_HINT[q] })
    }
    api.onSamplesAcquired = async (e) => {
      let sample = null
      try {
        sample = window.Fingerprint.b64UrlTo64(JSON.parse(e.samples)[0])
      } catch {
        return
      }
      const lq = lastQualityRef.current
      const quality = lq && Date.now() - lq.at < 3000 ? lq.q : null
      if (handlerRef.current) {
        handlerRef.current({ sample, quality })
        return
      }
      if (busyRef.current) return
      const b = backendRef.current
      if (!b?.enabled) return // attendance is switched off
      busyRef.current = true
      // Visual only: the scanning animation shows while the main process matches (never waits for it).
      show({ kind: 'scanning' })
      try {
        const r = await window.api.attendance.punch({ sample, quality })
        const now = pakistanNow()
        if (r.result === 'check_in' || r.result === 'check_out') {
          show({ kind: r.result, name: r.name, time: friendlyTime(r.time), date: now.date, overtimeMinutes: r.overtimeMinutes ?? 0 })
          setPunchSeq((n) => n + 1)
        }
        else if (r.result === 'duplicate') show({ kind: 'duplicate', name: r.name, time: friendlyTime(r.time), date: now.date })
        else if (r.result === 'unknown') show({ kind: 'unknown' })
        else if (r.result === 'refused') show({ kind: 'refused' })
        else if (r.result === 'unavailable') show({ kind: 'error', message: 'Fingerprint matching is not available on this computer.' })
      } catch (err) {
        show({ kind: 'error', message: err?.message || 'The scan could not be processed.' })
      } finally {
        sample = null
        busyRef.current = false
      }
    }
    checkDevices().then(() => start('app start'))
    return () => {
      alive = false
      try {
        api.stopAcquisition().catch(() => {})
      } catch {
        /* ignore */
      }
      apiRef.current = null
    }
  }, [show])

  // ---- focus (HID pauses delivery while Glamzone is not in front) and backend status
  useEffect(() => {
    const onFocus = () => {
      setFocused(true)
      refreshStatus()
    }
    const onBlur = () => setFocused(false)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    refreshStatus()
    const t = setInterval(refreshStatus, STATUS_POLL_MS)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      clearInterval(t)
    }
  }, [refreshStatus])

  /** Route scans to an enrolment (Super Admin) instead of punching; pass null to stop. */
  const setScanHandler = useCallback((fn) => {
    handlerRef.current = fn
    setEnrolling(Boolean(fn))
    if (fn) setOverlay(null)
  }, [])

  const scanner = useMemo(() => {
    const on = backend?.enabled || enrolling
    if (!on) return { tone: 'neutral', label: 'Attendance is off', detail: null, ready: false }
    if (sdk === 'missing' || agent === 'failed') return { tone: 'danger', label: 'Fingerprint service not running', detail: 'Check that the HID Authentication Device Client is installed and running.', ready: false }
    if (agent === 'connecting') return { tone: 'neutral', label: 'Connecting to the reader…', detail: null, ready: false }
    if (reader === 'disconnected') return { tone: 'danger', label: 'Reader disconnected', detail: 'Plug the fingerprint reader into a USB port.', ready: false }
    if (backend && (!backend.matcherInstalled || !backend.storeAvailable)) return { tone: 'danger', label: 'Fingerprint matching unavailable', detail: 'This copy of Glamzone cannot match fingerprints on this computer.', ready: false }
    if (!focused) return { tone: 'warning', label: 'Scanner paused', detail: 'Click Glamzone to resume scanning.', ready: false }
    return { tone: 'success', label: enrolling ? 'Ready for enrolment' : 'Ready — place your finger', detail: null, ready: true }
  }, [backend, sdk, agent, reader, focused, enrolling])

  const value = useMemo(() => ({ backend, scanner, focused, reader, agent, refreshStatus, setScanHandler, punchSeq }), [backend, scanner, focused, reader, agent, refreshStatus, setScanHandler, punchSeq])

  return (
    <AttendanceContext.Provider value={value}>
      {children}
      {overlay && <AttendanceOverlay overlay={overlay} seconds={backend?.confirmSeconds ?? 5} onClose={() => setOverlay(null)} />}
    </AttendanceContext.Provider>
  )
}

export function useAttendance() {
  return useContext(AttendanceContext) ?? { backend: null, scanner: { tone: 'neutral', label: 'Attendance is off', ready: false }, focused: true, refreshStatus: () => {}, setScanHandler: () => {} }
}

const otText = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`)

/**
 * Big confirmation shown over any screen, closing by itself.
 *  scanning   fingerprint with a sweeping scan line while the scan is being matched
 *  check_in   sage: the fingerprint resolves into a drawn tick, "Welcome"
 *  check_out  plum: a ring closes around the fingerprint, "See you tomorrow", overtime if any
 * Animations are CSS (transform/opacity/stroke) and switch off with Windows "reduce motion".
 */
function AttendanceOverlay({ overlay, seconds, onClose }) {
  useEffect(() => {
    const ms = overlay.kind === 'scanning' ? 10_000 : (overlay.kind === 'retry' ? 2.5 : seconds) * 1000
    const t = setTimeout(onClose, ms)
    return () => clearTimeout(t)
  }, [overlay.id, seconds, onClose, overlay.kind])
  const ot = overlay.kind === 'check_out' && overlay.overtimeMinutes > 0 ? overlay.overtimeMinutes : 0
  const content = {
    scanning: { tone: 'scan', icon: 'fingerprint', title: 'Reading fingerprint…', action: null, detail: 'Keep your finger still for a moment.' },
    check_in: { tone: 'checkin', icon: 'checkCircle', title: overlay.name, action: 'Checked in', greet: 'Welcome', detail: `${overlay.time} · ${overlay.date}` },
    check_out: { tone: 'checkout', icon: 'checkCircle', title: overlay.name, action: 'Checked out', greet: 'See you tomorrow', detail: `${overlay.time} · ${overlay.date}` },
    duplicate: { tone: 'info', icon: 'info', title: overlay.name, action: 'Already recorded', detail: `Your scan at ${overlay.time} was already recorded. No need to scan again.` },
    unknown: { tone: 'danger', icon: 'alert', title: 'Fingerprint not recognised', action: null, detail: 'Try again with the same finger, flat in the middle of the reader. If it keeps failing, ask the salon owner.' },
    refused: { tone: 'danger', icon: 'alert', title: 'Scan refused', action: null, detail: 'The reader did not accept this as a real finger.' },
    retry: { tone: 'warning', icon: 'fingerprint', title: 'Try again', action: null, detail: overlay.message },
    error: { tone: 'danger', icon: 'alert', title: 'Attendance not recorded', action: null, detail: overlay.message }
  }[overlay.kind]
  if (!content) return null
  const punch = overlay.kind === 'check_in' || overlay.kind === 'check_out'
  return (
    <div className="attendance-overlay" role="status" aria-live="assertive" onMouseDown={onClose}>
      <div key={overlay.id} className={`attendance-card attendance-${content.tone}`}>
        {punch ? <PunchMark kind={overlay.kind} /> : overlay.kind === 'scanning' ? <ScanMark /> : <Icon name={content.icon} size={44} />}
        {content.action && <div className="attendance-action">{content.action}</div>}
        {content.greet && <div className="attendance-greet">{content.greet},</div>}
        <div className="attendance-name">{content.title}</div>
        <div className="attendance-detail">{content.detail}</div>
        {ot > 0 && (
          <div className="attendance-ot">
            <span className="ot-dot" aria-hidden="true" /> Overtime today: {otText(ot)}
          </div>
        )}
      </div>
    </div>
  )
}

/** Fingerprint with a sweeping scan line. */
function ScanMark() {
  return (
    <div className="scan-mark" aria-hidden="true">
      <Icon name="fingerprint" size={54} />
      <span className="scan-line" />
      <span className="scan-pulse" />
    </div>
  )
}

/** Check-in: a tick draws itself in a sage circle. Check-out: a plum ring closes around a moon-like arc. */
function PunchMark({ kind }) {
  return (
    <svg className={`punch-mark punch-${kind}`} width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
      <circle className="punch-ring" cx="38" cy="38" r="34" />
      {kind === 'check_in' ? <path className="punch-tick" d="M24 39.5l9.5 9.5L53 29.5" /> : <path className="punch-arrow" d="M30 38h22M44 29.5l8.5 8.5-8.5 8.5M30 25.5h-4.5a3 3 0 0 0-3 3v19a3 3 0 0 0 3 3H30" />}
    </svg>
  )
}

/** Small status pill: "Ready", "Scanner paused", "Reader disconnected"… */
export function ScannerStatus({ compact = false }) {
  const { scanner } = useAttendance()
  return (
    <span className={`scanner-status scanner-${scanner.tone}${compact ? ' scanner-compact' : ''}`} title={scanner.detail ?? scanner.label}>
      <Icon name="fingerprint" size={compact ? 14 : 16} />
      <span>{scanner.label}</span>
    </span>
  )
}
