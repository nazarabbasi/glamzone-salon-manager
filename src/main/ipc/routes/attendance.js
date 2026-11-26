/**
 * Fingerprint attendance routes.
 *
 * Public (no sign-in — attendance is marked on the sign-in screen, and while anyone is signed in):
 *   attendance:status       is attendance on / ready (no names, no counts beyond "has enrolments")
 *   attendance:punch        a fingerprint sample → { result, name, time } only. Rate-limited.
 *   attendance:readerEvent  reader connected / disconnected / Agent unreachable → Activity Log (rate-limited)
 * Admin (attendance.today): today's list only — name, check-in, check-out, Present / Not checked in.
 * Super Admin: reports, history, corrections, schedules, CSV, consent, enrolment, removal.
 *
 * None of these ever return fingerprint images or templates. Public routes never extend the signed-in
 * user's idle timer (touch: false): an employee punching is not activity of the signed-in user.
 */
import { fields, id as validId, text } from '../../lib/validate.js'
import { AppError, validationError } from '../../lib/errors.js'
import { P } from '../../security/permissions.js'
import { PUBLIC } from '../router.js'
import { audit } from '../../services/audit.js'
import {
  todayForAdmin,
  dailyReport,
  monthlyReport,
  employeeHistory,
  correctDay,
  listSchedules,
  addSchedule,
  currentWorkDate,
  dailyCsv,
  monthlyCsv,
  attendanceConfig,
  FINGERS,
  WEEKDAYS
} from '../../services/attendance.js'

const PUNCH_LIMIT = 30 // per window per minute — far above real use (one person at a time)
const READER_EVENTS = { connected: 'reader.connected', disconnected: 'reader.disconnected', agent_unavailable: 'reader.agent_unavailable' }
const READER_LOG_GAP_MS = 60_000

function service(env) {
  if (!env.fingerprints) throw new AppError('CONFLICT', 'Fingerprint attendance is not available in this copy of Glamzone.')
  return env.fingerprints
}

export function registerAttendanceRoutes(router) {
  const punches = new Map() // senderId -> recent timestamps
  const readerLoggedAt = new Map() // event -> last logged time

  router.register('attendance:status', { access: PUBLIC, touch: false }, (_p, { db, env }) => {
    if (!env.fingerprints) return { enabled: attendanceConfig(db).enabled, ready: false, matcherInstalled: false, storeAvailable: false, hasEnrolments: false, confirmSeconds: attendanceConfig(db).confirmSeconds }
    return env.fingerprints.status(db)
  })

  router.register('attendance:punch', { access: PUBLIC, touch: false }, async (payload, { db, env, senderId }) => {
    const p = fields(payload, ['sample', 'quality'])
    const t = Date.now()
    const recent = (punches.get(senderId) ?? []).filter((x) => t - x < 60_000)
    if (recent.length >= PUNCH_LIMIT) throw new AppError('LOCKED', 'Too many scans. Please wait a minute.')
    recent.push(t)
    punches.set(senderId, recent)
    const quality = typeof p.quality === 'string' ? p.quality.slice(0, 32) : null
    return service(env).punch(db, { sample: p.sample, quality })
  })

  router.register('attendance:readerEvent', { access: PUBLIC, touch: false }, (payload, { db }) => {
    const p = fields(payload, ['event'])
    const action = READER_EVENTS[p.event]
    if (!action) throw validationError('Unknown reader event.')
    const t = Date.now()
    if (t - (readerLoggedAt.get(action) ?? 0) >= READER_LOG_GAP_MS) {
      readerLoggedAt.set(action, t)
      audit(db, null, action)
    }
    return true
  })

  // ---------------------------------------------------------------- Admin: today only
  router.register('attendance:today', { access: P.ATTENDANCE_TODAY }, (_p, { db }) => todayForAdmin(db))

  // ---------------------------------------------------------------- Super Admin
  router.register('attendance:meta', { access: P.ATTENDANCE_MANAGE }, (_p, { db }) => ({
    today: currentWorkDate(db),
    fingers: FINGERS,
    weekdays: WEEKDAYS,
    staff: db.prepare('SELECT id, full_name AS name, is_active AS active FROM staff ORDER BY is_active DESC, full_name COLLATE NOCASE').all().map((s) => ({ ...s, active: s.active === 1 }))
  }))

  router.register('attendance:daily', { access: P.ATTENDANCE_MANAGE }, (payload, { db }) => {
    const p = fields(payload, ['workDate'])
    return dailyReport(db, p.workDate ?? currentWorkDate(db))
  })

  router.register('attendance:monthly', { access: P.ATTENDANCE_MANAGE }, (payload, { db }) => {
    const p = fields(payload, ['month'])
    return monthlyReport(db, p.month ?? currentWorkDate(db).slice(0, 7))
  })

  router.register('attendance:history', { access: P.ATTENDANCE_MANAGE }, (payload, { db }) => {
    const p = fields(payload, ['staffId', 'from', 'to'])
    return employeeHistory(db, validId(p.staffId, { label: 'Employee' }), p.from, p.to)
  })

  router.register('attendance:correct', { access: P.ATTENDANCE_MANAGE }, (payload, { db, user }) => {
    const p = fields(payload, ['staffId', 'workDate', 'checkIn', 'checkOut', 'reason'])
    const time = (v, label) => (v === null || v === undefined || v === '' ? null : text(v, { label, max: 5, pattern: /^([01]\d|2[0-3]):[0-5]\d$/, patternMessage: `${label} must be HH:MM (24-hour).` }))
    const idOut = correctDay(db, user, {
      staffId: validId(p.staffId, { label: 'Employee' }),
      workDate: p.workDate,
      checkIn: time(p.checkIn, 'Check-in'),
      checkOut: time(p.checkOut, 'Check-out'),
      reason: p.reason
    })
    return { id: idOut }
  })

  router.register('attendance:schedules', { access: P.ATTENDANCE_MANAGE }, (_p, { db }) => listSchedules(db))

  router.register('attendance:addSchedule', { access: P.ATTENDANCE_MANAGE }, (payload, { db, user }) => {
    const p = fields(payload, ['staffId', 'effectiveFrom', 'days'])
    const staffId = p.staffId === null || p.staffId === undefined ? null : validId(p.staffId, { label: 'Employee' })
    return { id: addSchedule(db, user, { staffId, effectiveFrom: p.effectiveFrom, days: p.days }) }
  })

  router.register('attendance:exportDaily', { access: P.ATTENDANCE_MANAGE }, async (payload, { db, user, env, senderId }) => {
    const p = fields(payload, ['workDate'])
    const workDate = p.workDate ?? currentWorkDate(db)
    const content = dailyCsv(db, workDate)
    const r = await env.saveTextFile({ senderId, defaultName: `attendance-${workDate}.csv`, content, title: 'Save attendance' })
    if (r.saved) audit(db, user, 'attendance.exported', { details: { report: 'daily', workDate } })
    return r
  })

  router.register('attendance:exportMonthly', { access: P.ATTENDANCE_MANAGE }, async (payload, { db, user, env, senderId }) => {
    const p = fields(payload, ['month'])
    const month = p.month ?? currentWorkDate(db).slice(0, 7)
    const content = monthlyCsv(db, month)
    const r = await env.saveTextFile({ senderId, defaultName: `attendance-${month}.csv`, content, title: 'Save attendance' })
    if (r.saved) audit(db, user, 'attendance.exported', { details: { report: 'monthly', month } })
    return r
  })

  // ---------------------------------------------------------------- fingerprints (Super Admin)
  router.register('fingerprints:overview', { access: P.FINGERPRINTS_MANAGE }, (_p, { db, env }) => service(env).overview(db))

  router.register('fingerprints:recordConsent', { access: P.FINGERPRINTS_MANAGE }, (payload, { db, user, env }) => {
    const p = fields(payload, ['staffId'])
    return { id: service(env).recordConsent(db, user, { staffId: validId(p.staffId, { label: 'Employee' }) }) }
  })

  router.register('fingerprints:withdrawConsent', { access: P.FINGERPRINTS_MANAGE }, (payload, { db, user, env }) => {
    const p = fields(payload, ['staffId'])
    return service(env).withdrawConsent(db, user, { staffId: validId(p.staffId, { label: 'Employee' }) })
  })

  router.register('fingerprints:enrolStart', { access: P.FINGERPRINTS_MANAGE }, (payload, { db, user, env, senderId }) => {
    const p = fields(payload, ['staffId', 'finger'])
    return service(env).startEnrollment(db, user, senderId, { staffId: validId(p.staffId, { label: 'Employee' }), finger: p.finger })
  })

  router.register('fingerprints:enrolSample', { access: P.FINGERPRINTS_MANAGE }, (payload, { db, user, env, senderId }) => {
    const p = fields(payload, ['sample', 'quality'])
    return service(env).enrollmentSample(db, user, senderId, { sample: p.sample, quality: typeof p.quality === 'string' ? p.quality.slice(0, 32) : null })
  })

  router.register('fingerprints:enrolCancel', { access: P.FINGERPRINTS_MANAGE }, (_p, { env, senderId }) => service(env).cancelEnrollment(senderId))

  router.register('fingerprints:remove', { access: P.FINGERPRINTS_MANAGE }, (payload, { db, user, env }) => {
    const p = fields(payload, ['enrollmentId', 'reason'])
    return service(env).removeFinger(db, user, { enrollmentId: validId(p.enrollmentId, { label: 'Finger' }), reason: p.reason })
  })

  router.register('fingerprints:removeLeftovers', { access: P.FINGERPRINTS_MANAGE }, (_p, { db, user, env }) => service(env).removeLeftovers(db, user))
}
