/**
 * Attendance.
 *  - Admin (attendance.today): today's list only — name, check-in, check-out, Present / Not checked in.
 *  - Super Admin (attendance.manage + fingerprints.manage): Today, Daily, Monthly, Employee history,
 *    Fingerprints (consent, enrolment, removal) and Work schedules.
 * The backend enforces all of this; the tabs only decide what is shown.
 */
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { useAttendance } from '../../context/AttendanceContext'
import AdminToday from './AdminToday'
import DayReport from './DayReport'
import MonthlyReport from './MonthlyReport'
import EmployeeHistory from './EmployeeHistory'
import FingerprintsTab from './FingerprintsTab'
import SchedulesTab from './SchedulesTab'

const TABS = [
  { key: 'today', label: 'Today' },
  { key: 'daily', label: 'Daily report' },
  { key: 'monthly', label: 'Monthly report' },
  { key: 'history', label: 'Employee history' },
  { key: 'fingerprints', label: 'Fingerprints' },
  { key: 'schedules', label: 'Work schedules' }
]

export default function AttendancePage() {
  const { can } = useAuth()
  const { backend } = useAttendance()
  const manager = can('attendance.manage')
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'today'
  const [historyFor, setHistoryFor] = useState(null)
  const select = (t, extra = {}) => setParams(t === 'today' ? extra : { tab: t, ...extra }, { replace: true })

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Attendance</h1>
          <p className="muted">
            {manager
              ? 'Fingerprint check-in and check-out. Times are Pakistan time; the working day starts at the time set in Settings.'
              : 'Who has checked in today.'}
          </p>
        </div>
      </div>
      {backend && !backend.enabled && manager && (
        <div className="alert alert-info">Fingerprint attendance is switched off. Turn it on in Settings → Attendance when fingerprints are enrolled.</div>
      )}
      {!manager ? (
        <AdminToday />
      ) : (
        <>
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} className={`tab${tab === t.key ? ' active' : ''}`} onClick={() => select(t.key)}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'today' && <DayReport today onOpenHistory={(id) => { setHistoryFor(id); select('history') }} />}
          {tab === 'daily' && <DayReport onOpenHistory={(id) => { setHistoryFor(id); select('history') }} />}
          {tab === 'monthly' && <MonthlyReport onOpenHistory={(id) => { setHistoryFor(id); select('history') }} />}
          {tab === 'history' && <EmployeeHistory initialStaffId={historyFor} />}
          {tab === 'fingerprints' && <FingerprintsTab />}
          {tab === 'schedules' && <SchedulesTab />}
        </>
      )}
    </div>
  )
}
