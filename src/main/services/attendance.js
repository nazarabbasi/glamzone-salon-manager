/**
 * Attendance rules (docs/fingerprint-attendance.md). No Electron dependency.
 *
 *  - Pakistan time (Asia/Karachi). A working day starts at the configured time (default 04:00), so a
 *    check-out at 01:30 still belongs to the previous working day.
 *  - First accepted punch of the working day = check-in; the last one = check-out.
 *  - A punch within the duplicate window (default 2 minutes) of the employee's previous punch is
 *    ignored (not stored).
 *  - Status of a day: "No attendance recorded" (never classified as absent/holiday/leave — owner
 *    decision A7), "Checked in" (today, no check-out yet), "Missing check-out" (a past day with only a
 *    check-in), or "Present". Late = check-in after the scheduled start + grace minutes on a scheduled
 *    working day. Weekly off-days only suppress lateness and show a "scheduled off-day" note.
 *  - Punches are never changed. A Super Admin correction (mandatory reason) overrides the day; the
 *    original punches stay visible.
 *  - Overtime: a day with a check-out AFTER the overtime time (default 21:15, Settings) is an overtime
 *    day; the overtime is counted from that time (or from the check-in, if later) to the check-out.
 *    21:15 exactly is not overtime. A check-out after midnight belongs to the same working day (before
 *    the day start), so it simply counts on. Overtime is derived from the effective check-out — the
 *    punches, or a Super Admin correction — and never stored, so records are never changed. A day
 *    without a check-out (missing check-out) has no overtime: it cannot be measured.
 *  - No payroll, leave or holiday calculations.
 */
import { validationError, notFound } from '../lib/errors.js'
import { SALON_TZ, localDate, localDayStartIso, addDays, assertLocalDate } from '../lib/localTime.js'
import { getSetting, OWNER_SETTINGS } from './settings.js'
import { audit } from './audit.js'

export const FINGERS = {
  right_thumb: 'Right thumb',
  right_index: 'Right index',
  right_middle: 'Right middle',
  right_ring: 'Right ring',
  right_little: 'Right little',
  left_thumb: 'Left thumb',
  left_index: 'Left index',
  left_middle: 'Left middle',
  left_ring: 'Left ring',
  left_little: 'Left little'
}
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

const setting = (db, key) => getSetting(db, key, OWNER_SETTINGS[key].default)

/** Current attendance configuration (from Settings). */
export function attendanceConfig(db) {
  return {
    enabled: setting(db, 'attendance_enabled') === true,
    dayStart: setting(db, 'attendance_day_start'),
    graceMinutes: setting(db, 'attendance_late_grace_minutes'),
    duplicateSeconds: setting(db, 'attendance_duplicate_seconds'),
    confirmSeconds: setting(db, 'attendance_confirm_seconds'),
    overtimeAfter: setting(db, 'attendance_overtime_after'),
    threshold: setting(db, 'attendance_match_threshold'),
    enrolImpressions: setting(db, 'attendance_enrol_impressions'),
    enrolMinAgreement: setting(db, 'attendance_enrol_min_agreement')
  }
}

// ------------------------------------------------------------------ time helpers

const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: SALON_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** 'HH:MM' Pakistan time of an ISO instant. */
export const localTime = (iso) => (iso ? timeFmt.format(new Date(iso)) : null)

/** The Pakistan working day an instant belongs to, given the day-start time ('HH:MM'). */
export function workDateFor(instant, dayStart = '04:00') {
  const ms = new Date(instant).getTime()
  return localDate(ms - minutesOf(dayStart) * 60_000)
}

/** UTC instant of 'HH:MM' on a working day (times before the day start fall on the next calendar date). */
export function instantOn(workDate, hhmm, dayStart = '04:00') {
  if (!HHMM.test(hhmm)) throw validationError('Time must be HH:MM (24-hour).')
  const m = minutesOf(hhmm)
  const date = m < minutesOf(dayStart) ? addDays(workDate, 1) : workDate
  return new Date(new Date(localDayStartIso(date)).getTime() + m * 60_000).toISOString()
}

const weekdayOf = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay()

/**
 * Overtime minutes of one working day: from the overtime time (e.g. 21:15) — or the check-in, if
 * later — until the check-out. 0 when there is no check-out or it is at/before the overtime time.
 */
export function overtimeMinutes(workDate, checkIn, checkOut, { overtimeAfter = '21:15', dayStart = '04:00' } = {}) {
  if (!checkIn || !checkOut) return 0
  const from = Math.max(new Date(instantOn(workDate, overtimeAfter, dayStart)).getTime(), new Date(checkIn).getTime())
  const mins = Math.floor((new Date(checkOut).getTime() - from) / 60_000)
  return mins > 0 ? mins : 0
}

/** "1 h 45 min", "15 min" */
export const durationText = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`)

// ------------------------------------------------------------------ schedules

/** The schedule that applies to an employee on a date: their own if any, else the salon-wide one. */
export function scheduleFor(db, staffId, workDate) {
  const pick = db.prepare(
    `SELECT id FROM work_schedules WHERE ${staffId ? 'staff_id = ?' : 'staff_id IS NULL'} AND effective_from <= ?
     ORDER BY effective_from DESC, id DESC LIMIT 1`
  )
  const own = staffId ? pick.get(staffId, workDate) : null
  const salon = db.prepare(`SELECT id FROM work_schedules WHERE staff_id IS NULL AND effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1`).get(workDate)
  const chosen = own ?? salon
  if (!chosen) return null
  const day = db.prepare('SELECT is_working, start_time, end_time FROM work_schedule_days WHERE schedule_id = ? AND weekday = ?').get(chosen.id, weekdayOf(workDate))
  if (!day) return null
  return { scheduleId: chosen.id, source: own ? 'employee' : 'salon', isWorking: day.is_working === 1, start: day.start_time, end: day.end_time }
}

export function listSchedules(db) {
  const rows = db
    .prepare(
      `SELECT ws.id, ws.staff_id AS staffId, s.full_name AS staffName, ws.effective_from AS effectiveFrom, ws.created_at AS createdAt
       FROM work_schedules ws LEFT JOIN staff s ON s.id = ws.staff_id ORDER BY ws.effective_from DESC, ws.id DESC`
    )
    .all()
  const days = db.prepare('SELECT weekday, is_working, start_time, end_time FROM work_schedule_days WHERE schedule_id = ? ORDER BY weekday')
  return rows.map((r) => ({ ...r, days: days.all(r.id).map((d) => ({ weekday: d.weekday, isWorking: d.is_working === 1, start: d.start_time, end: d.end_time })) }))
}

/**
 * Add a schedule (schedules are never edited — a newer one takes over from its effective date).
 * @param {{ staffId?: number|null, effectiveFrom: string, days: { weekday: number, isWorking: boolean, start?: string, end?: string }[] }} input
 */
export function addSchedule(db, user, { staffId = null, effectiveFrom, days }) {
  assertLocalDate(effectiveFrom, 'Effective from')
  if (staffId !== null) {
    const s = db.prepare('SELECT id, full_name FROM staff WHERE id = ?').get(staffId)
    if (!s) throw notFound('Employee not found.')
  }
  if (!Array.isArray(days) || days.length !== 7) throw validationError('A schedule must list all seven days.')
  const seen = new Set()
  const clean = days.map((d) => {
    if (!d || typeof d !== 'object') throw validationError('Invalid day.')
    const wd = d.weekday
    if (!Number.isInteger(wd) || wd < 0 || wd > 6 || seen.has(wd)) throw validationError('Each weekday must appear once.')
    seen.add(wd)
    if (typeof d.isWorking !== 'boolean') throw validationError('Choose working day or day off.')
    if (!d.isWorking) return { weekday: wd, isWorking: false, start: null, end: null }
    if (!HHMM.test(d.start ?? '') || !HHMM.test(d.end ?? '')) throw validationError(`${WEEKDAYS[wd]}: start and end times must be HH:MM.`)
    if (d.start === d.end) throw validationError(`${WEEKDAYS[wd]}: start and end time cannot be the same.`)
    return { weekday: wd, isWorking: true, start: d.start, end: d.end }
  })
  return db.transaction(() => {
    const { lastInsertRowid } = db.prepare('INSERT INTO work_schedules (staff_id, effective_from, created_by) VALUES (?, ?, ?)').run(staffId, effectiveFrom, user.id)
    const ins = db.prepare('INSERT INTO work_schedule_days (schedule_id, weekday, is_working, start_time, end_time) VALUES (?, ?, ?, ?, ?)')
    for (const d of clean) ins.run(lastInsertRowid, d.weekday, d.isWorking ? 1 : 0, d.start, d.end)
    audit(db, user, 'attendance.schedule_added', {
      entityType: 'work_schedule',
      entityId: Number(lastInsertRowid),
      details: {
        scope: staffId ? 'employee' : 'salon',
        staffId,
        effectiveFrom,
        days: clean.map((d) => `${WEEKDAYS[d.weekday].slice(0, 3)} ${d.isWorking ? `${d.start}–${d.end}` : 'off'}`)
      }
    })
    return Number(lastInsertRowid)
  })()
}

// ------------------------------------------------------------------ punches

/**
 * Record an accepted fingerprint punch (called after a successful 1:N match).
 * @returns {{ kind: 'check_in'|'check_out'|'duplicate', workDate: string, at: string, previousAt?: string }}
 */
export function recordPunch(db, { staffId, enrollmentId, score, at = new Date().toISOString() }) {
  const cfg = attendanceConfig(db)
  return db.transaction(() => {
    const last = db.prepare('SELECT punched_at FROM attendance_punches WHERE staff_id = ? ORDER BY punched_at DESC, id DESC LIMIT 1').get(staffId)
    if (last && Math.abs(new Date(at) - new Date(last.punched_at)) < cfg.duplicateSeconds * 1000) {
      return { kind: 'duplicate', workDate: workDateFor(last.punched_at, cfg.dayStart), at, previousAt: last.punched_at }
    }
    const workDate = workDateFor(at, cfg.dayStart)
    const before = effectiveDay(db, staffId, workDate)
    db.prepare('INSERT INTO attendance_punches (staff_id, punched_at, work_date, enrollment_id, score) VALUES (?, ?, ?, ?, ?)').run(staffId, at, workDate, enrollmentId, score)
    return { kind: before.checkIn ? 'check_out' : 'check_in', workDate, at }
  })()
}

/** Check-in/out for one employee and working day: from the latest correction if any, else from punches. */
export function effectiveDay(db, staffId, workDate) {
  const punches = db.prepare('SELECT punched_at FROM attendance_punches WHERE staff_id = ? AND work_date = ? ORDER BY punched_at, id').all(staffId, workDate).map((p) => p.punched_at)
  const correction = db
    .prepare(
      `SELECT c.id, c.check_in_at, c.check_out_at, c.reason, c.created_at, u.display_name AS byName
       FROM attendance_corrections c LEFT JOIN users u ON u.id = c.created_by
       WHERE c.staff_id = ? AND c.work_date = ? ORDER BY c.id DESC LIMIT 1`
    )
    .get(staffId, workDate)
  if (correction) {
    return { checkIn: correction.check_in_at, checkOut: correction.check_out_at, punches, corrected: true, correction: { id: correction.id, reason: correction.reason, at: correction.created_at, byName: correction.byName } }
  }
  return { checkIn: punches[0] ?? null, checkOut: punches.length > 1 ? punches[punches.length - 1] : null, punches, corrected: false, correction: null }
}

/** Full picture of one employee's working day. */
export function daySummary(db, staffId, workDate, { today = currentWorkDate(db) } = {}) {
  const cfg = attendanceConfig(db)
  const day = effectiveDay(db, staffId, workDate)
  const sched = scheduleFor(db, staffId, workDate)
  let status = 'none'
  if (day.checkIn && day.checkOut) status = 'present'
  else if (day.checkIn) status = workDate >= today ? 'checked_in' : 'missing_out'
  let lateMinutes = null
  if (day.checkIn && sched?.isWorking) {
    const startAt = new Date(instantOn(workDate, sched.start, cfg.dayStart)).getTime()
    const diff = Math.floor((new Date(day.checkIn).getTime() - startAt) / 60_000)
    if (diff > cfg.graceMinutes) lateMinutes = diff
  }
  const workedMinutes = day.checkIn && day.checkOut ? Math.max(0, Math.round((new Date(day.checkOut) - new Date(day.checkIn)) / 60_000)) : null
  const ot = overtimeMinutes(workDate, day.checkIn, day.checkOut, cfg)
  return {
    staffId,
    workDate,
    status,
    statusLabel: STATUS_LABEL[status],
    checkIn: day.checkIn,
    checkOut: day.checkOut,
    checkInTime: localTime(day.checkIn),
    checkOutTime: localTime(day.checkOut),
    workedMinutes,
    overtime: ot > 0,
    overtimeMinutes: ot,
    overtimeAfter: cfg.overtimeAfter,
    // A check-out after midnight (still this working day): shown as "00:45 (next day)".
    checkOutNextDay: !!day.checkOut && localDate(new Date(day.checkOut).getTime()) !== workDate,
    late: lateMinutes !== null,
    lateMinutes,
    scheduledOff: sched ? !sched.isWorking : false,
    scheduledStart: sched?.isWorking ? sched.start : null,
    corrected: day.corrected,
    correction: day.correction,
    punchTimes: day.punches.map(localTime)
  }
}
export const STATUS_LABEL = { none: 'No attendance recorded', checked_in: 'Checked in', missing_out: 'Missing check-out', present: 'Present' }

export const currentWorkDate = (db, now = Date.now()) => workDateFor(now, attendanceConfig(db).dayStart)

/** Employees to show on a day: active ones, plus inactive ones who have attendance that day. */
function staffForDay(db, workDate) {
  return db
    .prepare(
      `SELECT s.id, s.full_name AS name, s.is_active AS active FROM staff s
       WHERE s.is_active = 1
          OR EXISTS (SELECT 1 FROM attendance_punches p WHERE p.staff_id = s.id AND p.work_date = ?)
          OR EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.staff_id = s.id AND c.work_date = ?)
       ORDER BY s.full_name COLLATE NOCASE`
    )
    .all(workDate, workDate)
}

/** Super Admin daily report. */
export function dailyReport(db, workDate) {
  assertLocalDate(workDate)
  const today = currentWorkDate(db)
  const rows = staffForDay(db, workDate).map((s) => ({ name: s.name, active: s.active === 1, ...daySummary(db, s.id, workDate, { today }) }))
  return {
    workDate,
    today,
    overtimeAfter: attendanceConfig(db).overtimeAfter,
    totals: { overtimeEmployees: rows.filter((r) => r.overtime).length, overtimeMinutes: rows.reduce((n, r) => n + r.overtimeMinutes, 0) },
    rows
  }
}

/** Admin "Today" view: name, check-in, check-out, Present / Not checked in — nothing else. */
export function todayForAdmin(db) {
  const workDate = currentWorkDate(db)
  return {
    workDate,
    rows: db
      .prepare('SELECT id, full_name AS name FROM staff WHERE is_active = 1 ORDER BY full_name COLLATE NOCASE')
      .all()
      .map((s) => {
        const d = effectiveDay(db, s.id, workDate)
        return { name: s.name, checkIn: localTime(d.checkIn), checkOut: localTime(d.checkOut), status: d.checkIn ? 'Present' : 'Not checked in' }
      })
  }
}

/** Super Admin monthly report: employees × days plus totals. */
export function monthlyReport(db, month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) throw validationError('Month must be YYYY-MM.')
  const first = `${month}-01`
  const days = []
  for (let d = first; d.slice(0, 7) === month; d = addDays(d, 1)) days.push(d)
  const today = currentWorkDate(db)
  const staff = db
    .prepare(
      `SELECT s.id, s.full_name AS name, s.is_active AS active FROM staff s
       WHERE s.is_active = 1
          OR EXISTS (SELECT 1 FROM attendance_punches p WHERE p.staff_id = s.id AND p.work_date BETWEEN ? AND ?)
          OR EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.staff_id = s.id AND c.work_date BETWEEN ? AND ?)
       ORDER BY s.full_name COLLATE NOCASE`
    )
    .all(first, days[days.length - 1], first, days[days.length - 1])
  const rows = staff.map((s) => {
    const cells = days.map((d) => (d > today ? null : daySummary(db, s.id, d, { today })))
    const real = cells.filter(Boolean)
    return {
      staffId: s.id,
      name: s.name,
      active: s.active === 1,
      cells: cells.map((c) => (c ? { status: c.status, in: c.checkInTime, out: c.checkOutTime, late: c.late, corrected: c.corrected, off: c.scheduledOff, ot: c.overtimeMinutes, nextDay: c.checkOutNextDay } : null)),
      totals: {
        daysWithAttendance: real.filter((c) => c.checkIn).length,
        workedMinutes: real.reduce((n, c) => n + (c.workedMinutes ?? 0), 0),
        lateArrivals: real.filter((c) => c.late).length,
        missingCheckOuts: real.filter((c) => c.status === 'missing_out').length,
        overtimeDays: real.filter((c) => c.overtime).length,
        overtimeMinutes: real.reduce((n, c) => n + c.overtimeMinutes, 0)
      }
    }
  })
  return { month, days, today, overtimeAfter: attendanceConfig(db).overtimeAfter, rows }
}

/** One employee's days in a date range (newest first). */
export function employeeHistory(db, staffId, from, to) {
  assertLocalDate(from, 'From')
  assertLocalDate(to, 'To')
  if (from > to) throw validationError('From must be before To.')
  const s = db.prepare('SELECT id, full_name AS name, is_active AS active FROM staff WHERE id = ?').get(staffId)
  if (!s) throw notFound('Employee not found.')
  const today = currentWorkDate(db)
  const days = []
  for (let d = to; d >= from && days.length < 400; d = addDays(d, -1)) if (d <= today) days.push(daySummary(db, s.id, d, { today }))
  const corrections = db
    .prepare(
      `SELECT c.work_date AS workDate, c.check_in_at AS checkIn, c.check_out_at AS checkOut, c.reason, c.created_at AS createdAt, u.display_name AS byName
       FROM attendance_corrections c LEFT JOIN users u ON u.id = c.created_by
       WHERE c.staff_id = ? AND c.work_date BETWEEN ? AND ? ORDER BY c.id DESC`
    )
    .all(s.id, from, to)
    .map((c) => ({ ...c, checkInTime: localTime(c.checkIn), checkOutTime: localTime(c.checkOut) }))
  const totals = {
    daysWithAttendance: days.filter((d) => d.checkIn).length,
    workedMinutes: days.reduce((n, d) => n + (d.workedMinutes ?? 0), 0),
    overtimeDays: days.filter((d) => d.overtime).length,
    overtimeMinutes: days.reduce((n, d) => n + d.overtimeMinutes, 0),
    lateArrivals: days.filter((d) => d.late).length
  }
  return { staff: { id: s.id, name: s.name, active: s.active === 1 }, from, to, overtimeAfter: attendanceConfig(db).overtimeAfter, totals, days, corrections }
}

/**
 * Super Admin correction of one working day. Times are Pakistan 'HH:MM' on that working day (times
 * before the day start belong to the next calendar date). Either may be null.
 */
export function correctDay(db, user, { staffId, workDate, checkIn, checkOut, reason }) {
  assertLocalDate(workDate, 'Working day')
  const s = db.prepare('SELECT id, full_name FROM staff WHERE id = ?').get(staffId)
  if (!s) throw notFound('Employee not found.')
  const why = typeof reason === 'string' ? reason.trim().replace(/\s+/g, ' ') : ''
  if (why.length < 3) throw validationError('A reason is required for every correction.')
  if (why.length > 300) throw validationError('Reason must be at most 300 characters.')
  if (workDate > currentWorkDate(db)) throw validationError('Future days cannot be corrected.')
  const cfg = attendanceConfig(db)
  const inAt = checkIn ? instantOn(workDate, checkIn, cfg.dayStart) : null
  const outAt = checkOut ? instantOn(workDate, checkOut, cfg.dayStart) : null
  if (outAt && !inAt) throw validationError('A check-out needs a check-in.')
  if (outAt && outAt <= inAt) throw validationError('Check-out must be after check-in.')
  if (outAt && new Date(outAt) > Date.now()) throw validationError('Check-out cannot be in the future.')
  return db.transaction(() => {
    const before = effectiveDay(db, s.id, workDate)
    const { lastInsertRowid } = db
      .prepare('INSERT INTO attendance_corrections (staff_id, work_date, check_in_at, check_out_at, reason, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(s.id, workDate, inAt, outAt, why, user.id)
    audit(db, user, 'attendance.corrected', {
      entityType: 'staff',
      entityId: s.id,
      details: {
        employee: s.full_name,
        workDate,
        from: { checkIn: localTime(before.checkIn), checkOut: localTime(before.checkOut) },
        to: { checkIn: localTime(inAt), checkOut: localTime(outAt) },
        reason: why
      }
    })
    return Number(lastInsertRowid)
  })()
}

// ------------------------------------------------------------------ CSV

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s
}
const csv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n')
const hm = (m) => (m === null || m === undefined ? '' : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`)

export function dailyCsv(db, workDate) {
  const r = dailyReport(db, workDate)
  return csv([
    ['Working day', 'Employee', 'Check-in', 'Check-out', 'Hours worked', 'Status', 'Late (minutes)', `Overtime after ${r.overtimeAfter} (h:mm)`, 'Scheduled off-day', 'Corrected'],
    ...r.rows.map((x) => [workDate, x.name, x.checkInTime, x.checkOutTime ? `${x.checkOutTime}${x.checkOutNextDay ? ' (next day)' : ''}` : '', hm(x.workedMinutes), x.statusLabel, x.lateMinutes ?? '', x.overtimeMinutes ? hm(x.overtimeMinutes) : '', x.scheduledOff ? 'Yes' : '', x.corrected ? 'Yes' : ''])
  ])
}

export function monthlyCsv(db, month) {
  const r = monthlyReport(db, month)
  return csv([
    ['Employee', 'Days with attendance', 'Hours worked', 'Late arrivals', 'Missing check-outs', 'Overtime days', `Overtime after ${r.overtimeAfter} (h:mm)`, ...r.days.map((d) => d.slice(8))],
    ...r.rows.map((x) => [
      x.name,
      x.totals.daysWithAttendance,
      hm(x.totals.workedMinutes),
      x.totals.lateArrivals,
      x.totals.missingCheckOuts,
      x.totals.overtimeDays,
      hm(x.totals.overtimeMinutes),
      ...x.cells.map((c) => (!c ? '' : c.in ? `${c.in}-${c.out ?? '?'}${c.late ? ' L' : ''}${c.ot ? ` OT${hm(c.ot)}` : ''}${c.corrected ? ' C' : ''}` : '—'))
    ])
  ])
}
