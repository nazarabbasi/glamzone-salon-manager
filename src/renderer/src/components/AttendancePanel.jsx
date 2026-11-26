/**
 * Staff attendance panel on the sign-in screen: live Pakistan clock and date, scanner status and how
 * to mark attendance. No sign-in needed — the scan itself is handled by AttendanceProvider.
 */
import { useEffect, useState } from 'react'
import Icon from './Icon'
import { useAttendance, ScannerStatus, pakistanNow } from '../context/AttendanceContext'

export function useClock() {
  const [now, setNow] = useState(pakistanNow)
  useEffect(() => {
    const t = setInterval(() => setNow(pakistanNow()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

export default function AttendancePanel() {
  const { backend, scanner } = useAttendance()
  const now = useClock()
  if (!backend?.enabled) return null
  return (
    <section className="attendance-panel" aria-label="Staff attendance">
      <div className="attendance-panel-title">
        <Icon name="fingerprint" size={18} /> Staff attendance
      </div>
      <div className="attendance-clock">{now.time}</div>
      <div className="attendance-date">{now.date}</div>
      <ScannerStatus />
      <p className="attendance-hint">
        {scanner.ready
          ? 'Place your finger flat on the reader to check in or check out. No sign-in needed.'
          : scanner.detail ?? 'Attendance is not available right now. You can still sign in below.'}
      </p>
    </section>
  )
}
