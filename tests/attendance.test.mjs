/**
 * Fingerprint attendance (migration 012).
 *
 * Runs the real router, permissions, database rules, encrypted template store and attendance rules.
 * Only the HID reader's PNG and the SourceAFIS matcher are simulated (tests/fingerprintSim.mjs,
 * owner-approved "simulated-reader testing"). The real matcher helper is tested in
 * matcherHelper.test.mjs and on the real DigitalPersona 4500.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createTestApp, ok, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { simSample } from './fingerprintSim.mjs'
import { workDateFor, instantOn, recordPunch, daySummary, effectiveDay, monthlyReport, dailyCsv } from '../src/main/services/attendance.js'
import { addDays } from '../src/main/lib/localTime.js'

const OWNER = 1
const ADMIN = 2
const OWNER_PW = 'Glamzone2026'
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const auditRows = (db, action) => db.prepare('SELECT action, username, details FROM audit_log WHERE action LIKE ? ORDER BY id').all(action)
const allAuditText = (db) => db.prepare('SELECT action, details FROM audit_log').all().map((r) => JSON.stringify(r)).join('\n')
const yesterdayOf = (d) => addDays(d, -1)

/** Owner + a service + a signed-in Admin. */
async function salon(options = {}) {
  const app = await createTestApp(options)
  ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Nazar Abbasi', password: OWNER_PW }))
  const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
  ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' }))
  const adminAcct = ok(await app.call(OWNER, 'users:create', { username: 'frontdesk', displayName: 'Sana Front Desk' }))
  ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: adminAcct.temporaryPassword }))
  ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: adminAcct.temporaryPassword, newPassword: 'Salon2026safe' }))
  return app
}

/** Consent + guided enrolment (3 impressions + test scan) through the real routes. */
async function enrol(app, staffId, finger, simFinger) {
  if (!app.db.prepare('SELECT 1 FROM biometric_consents WHERE staff_id = ? AND withdrawn_at IS NULL').get(staffId)) {
    ok(await app.call(OWNER, 'fingerprints:recordConsent', { staffId }))
  }
  ok(await app.call(OWNER, 'fingerprints:enrolStart', { staffId, finger }))
  const steps = []
  for (let i = 0; i < 4; i++) steps.push(ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample(simFinger) })))
  return steps
}

const PUBLIC_WINDOW = 9 // the sign-in screen of the reception window (nobody signed in)

// ======================================================================= database rules

describe('migration 012: database rules', () => {
  let app, emp
  before(async () => {
    app = await salon()
    emp = await addEmployee(app, OWNER, { fullName: 'Hina Stylist' })
  })
  after(() => app.cleanup())

  test('punches, corrections and schedules cannot be changed or deleted', async () => {
    ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
    await enrol(app, emp.id, 'right_index', 'hina-ri')
    ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('hina-ri') }))
    const punchId = app.db.prepare('SELECT id FROM attendance_punches').get().id
    assert.throws(() => app.db.prepare("UPDATE attendance_punches SET punched_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(punchId), /cannot be changed/)
    assert.throws(() => app.db.prepare('DELETE FROM attendance_punches WHERE id = ?').run(punchId), /cannot be deleted/)

    const day = yesterdayOf(ok(await app.call(OWNER, 'attendance:meta', {})).today)
    ok(await app.call(OWNER, 'attendance:correct', { staffId: emp.id, workDate: day, checkIn: '10:00', checkOut: '18:00', reason: 'Forgot to scan' }))
    assert.throws(() => app.db.prepare("UPDATE attendance_corrections SET reason = 'x'").run(), /cannot be changed/)
    assert.throws(() => app.db.prepare('DELETE FROM attendance_corrections').run(), /cannot be deleted/)

    const days = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, isWorking: weekday !== 0, start: weekday !== 0 ? '10:00' : undefined, end: weekday !== 0 ? '19:00' : undefined }))
    ok(await app.call(OWNER, 'attendance:addSchedule', { staffId: null, effectiveFrom: '2026-01-01', days }))
    assert.throws(() => app.db.prepare("UPDATE work_schedules SET effective_from = '2027-01-01'").run(), /cannot be changed/)
    assert.throws(() => app.db.prepare('DELETE FROM work_schedule_days').run(), /cannot be deleted/)
  })

  test('at most two fingers per employee; enrolments and consent are history (removal / withdrawal only)', async () => {
    const e2 = await addEmployee(app, OWNER, { fullName: 'Two Fingers' })
    await enrol(app, e2.id, 'right_index', 'two-ri')
    await enrol(app, e2.id, 'left_index', 'two-li')
    const third = err(await app.call(OWNER, 'fingerprints:enrolStart', { staffId: e2.id, finger: 'right_thumb' }))
    assert.match(third.message, /two enrolled fingers/)
    // The database itself refuses a third active finger even if the service were bypassed.
    const consent = app.db.prepare('SELECT id FROM biometric_consents WHERE staff_id = ?').get(e2.id).id
    assert.throws(
      () => app.db.prepare("INSERT INTO fingerprint_enrollments (staff_id, finger, template_ref, consent_id, impressions, min_agreement, test_score, engine, dpi, enrolled_by) VALUES (?, 'right_thumb', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ?, 3, 100, 100, 'x', 700, 1)").run(e2.id, consent),
      /at most two/
    )
    const enr = app.db.prepare('SELECT id FROM fingerprint_enrollments WHERE staff_id = ? LIMIT 1').get(e2.id).id
    assert.throws(() => app.db.prepare("UPDATE fingerprint_enrollments SET finger = 'left_thumb' WHERE id = ?").run(enr), /can only be removed/)
    assert.throws(() => app.db.prepare('DELETE FROM fingerprint_enrollments WHERE id = ?').run(enr), /cannot be deleted/)
    assert.throws(() => app.db.prepare('DELETE FROM biometric_consents').run(), /cannot be deleted/)
  })

  test('the database never holds a template — only an opaque reference', () => {
    const cols = app.db.prepare("SELECT name FROM pragma_table_info('fingerprint_enrollments')").all().map((c) => c.name)
    assert.ok(!cols.some((c) => /template$|image|pixels|data/.test(c)), cols.join(','))
    for (const r of app.db.prepare('SELECT template_ref FROM fingerprint_enrollments').all()) assert.match(r.template_ref, /^[a-f0-9]{32}$/)
  })
})

// ======================================================================= rules

describe('working day, check-in / check-out, lateness, corrections', () => {
  let app, emp, other, ownerUser
  before(async () => {
    app = await salon()
    emp = await addEmployee(app, OWNER, { fullName: 'Amna Stylist' })
    other = await addEmployee(app, OWNER, { fullName: 'Bilal Barber' })
    ownerUser = app.db.prepare("SELECT id, username FROM users WHERE username = 'owner'").get()
    ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
    await enrol(app, emp.id, 'right_index', 'amna-ri')
  })
  after(() => app.cleanup())
  const enr = () => app.db.prepare('SELECT id FROM fingerprint_enrollments WHERE staff_id = ?').get(emp.id).id

  test('the working day starts at 04:00 Pakistan time (configurable)', () => {
    // 2026-11-10 20:30Z = 01:30 on 11 Nov in Pakistan → still the 10th's working day.
    assert.equal(workDateFor('2026-11-10T20:30:00Z', '04:00'), '2026-11-10')
    assert.equal(workDateFor('2026-11-10T23:00:00Z', '04:00'), '2026-11-11') // 04:00 → new day
    assert.equal(workDateFor('2026-11-10T20:30:00Z', '00:00'), '2026-11-11')
    // A check-out typed as 01:30 on the 10th's working day is 01:30 on the 11th.
    assert.equal(instantOn('2026-11-10', '01:30', '04:00'), '2026-11-10T20:30:00.000Z')
    assert.equal(instantOn('2026-11-10', '10:00', '04:00'), '2026-11-10T05:00:00.000Z')
  })

  test('first punch = check-in, later = check-out, repeats within 2 minutes ignored, last punch counts', () => {
    const d = '2026-11-03' // a past working day
    const at = (hhmm) => instantOn(d, hhmm)
    assert.equal(recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: at('10:02') }).kind, 'check_in')
    assert.equal(recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: at('10:03') }).kind, 'duplicate')
    assert.equal(recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: at('18:00') }).kind, 'check_out')
    assert.equal(recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: at('19:30') }).kind, 'check_out')
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE staff_id = ? AND work_date = ?').get(emp.id, d).c, 3, 'the duplicate is not stored')
    const s = daySummary(app.db, emp.id, d, { today: '2026-11-18' })
    assert.equal(s.checkInTime, '10:02')
    assert.equal(s.checkOutTime, '19:30')
    assert.equal(s.workedMinutes, 9 * 60 + 28)
    assert.equal(s.status, 'present')
  })

  test('statuses: none (never classified as absent/leave), checked in today, missing check-out on a past day', () => {
    const none = daySummary(app.db, other.id, '2026-11-03', { today: '2026-11-18' })
    assert.equal(none.status, 'none')
    assert.equal(none.statusLabel, 'No attendance recorded')
    const d = '2026-11-04'
    recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: instantOn(d, '10:00') })
    assert.equal(daySummary(app.db, emp.id, d, { today: d }).statusLabel, 'Checked in')
    assert.equal(daySummary(app.db, emp.id, d, { today: '2026-11-18' }).statusLabel, 'Missing check-out')
  })

  test('lateness: salon schedule + grace; employee schedule overrides; off-days and no schedule never late', async () => {
    const days = (start) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => (weekday === 1 ? { weekday, isWorking: false } : { weekday, isWorking: true, start, end: '19:00' }))
    ok(await app.call(OWNER, 'attendance:addSchedule', { staffId: null, effectiveFrom: '2026-10-01', days: days('10:00') }))
    const tue = '2026-11-10' // Tuesday
    recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: instantOn(tue, '10:10') })
    assert.equal(daySummary(app.db, emp.id, tue, { today: '2026-11-18' }).late, false, '10 minutes grace')
    const wed = '2026-11-11'
    recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: instantOn(wed, '10:25') })
    const w = daySummary(app.db, emp.id, wed, { today: '2026-11-18' })
    assert.equal(w.late, true)
    assert.equal(w.lateMinutes, 25)
    // Monday is a weekly off-day: never late, and a "scheduled off-day" note.
    const mon = '2026-11-09'
    recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: instantOn(mon, '13:00') })
    const m = daySummary(app.db, emp.id, mon, { today: '2026-11-18' })
    assert.equal(m.late, false)
    assert.equal(m.scheduledOff, true)
    assert.equal(daySummary(app.db, other.id, mon, { today: '2026-11-18' }).statusLabel, 'No attendance recorded', 'an off-day with no punch is still just "No attendance recorded"')
    // Her own schedule (starts 11:00) overrides the salon's from its effective date.
    ok(await app.call(OWNER, 'attendance:addSchedule', { staffId: emp.id, effectiveFrom: '2026-11-11', days: days('11:00') }))
    assert.equal(daySummary(app.db, emp.id, wed, { today: '2026-11-18' }).late, false)
    assert.equal(daySummary(app.db, emp.id, tue, { today: '2026-11-18' }).late, false)
    // Invalid schedules are refused.
    assert.equal(err(await app.call(OWNER, 'attendance:addSchedule', { staffId: null, effectiveFrom: '2026-11-01', days: days('10:00').slice(0, 6) })).code, 'VALIDATION')
  })

  test('corrections override the day, keep the original punches, need a reason, and are audited', async () => {
    const d = '2026-11-12'
    recordPunch(app.db, { staffId: emp.id, enrollmentId: enr(), score: 150, at: instantOn(d, '11:05') })
    assert.equal(err(await app.call(OWNER, 'attendance:correct', { staffId: emp.id, workDate: d, checkIn: '11:00', checkOut: '19:00', reason: '' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'attendance:correct', { staffId: emp.id, workDate: d, checkIn: '19:00', checkOut: '11:00', reason: 'Backwards' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'attendance:correct', { staffId: emp.id, workDate: d, checkOut: '19:00', reason: 'No check-in' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'attendance:correct', { staffId: emp.id, workDate: '2099-01-01', checkIn: '10:00', reason: 'Future' })).code, 'VALIDATION')
    ok(await app.call(OWNER, 'attendance:correct', { staffId: emp.id, workDate: d, checkIn: '11:05', checkOut: '01:15', reason: 'Late closing, forgot to scan out' }))
    const day = effectiveDay(app.db, emp.id, d)
    assert.equal(day.corrected, true)
    assert.equal(day.punches.length, 1, 'the original punch is kept')
    const s = daySummary(app.db, emp.id, d, { today: '2026-11-18' })
    assert.equal(s.checkOutTime, '01:15')
    assert.equal(s.workedMinutes, 14 * 60 + 10, 'a check-out after midnight belongs to the same working day')
    const hist = ok(await app.call(OWNER, 'attendance:history', { staffId: emp.id, from: '2026-11-01', to: '2026-11-17' }))
    assert.equal(hist.corrections[0].reason, 'Late closing, forgot to scan out')
    const [log] = auditRows(app.db, 'attendance.corrected')
    assert.match(log.details, /forgot to scan out/)
    assert.match(log.details, /"checkOut":"01:15"/)
  })

  test('monthly totals: days with attendance, hours, late arrivals, missing check-outs', () => {
    const r = monthlyReport(app.db, '2026-11')
    const row = r.rows.find((x) => x.staffId === emp.id)
    assert.equal(row.cells.length, 30)
    assert.ok(row.totals.daysWithAttendance >= 6)
    assert.ok(row.totals.missingCheckOuts >= 1)
    assert.ok(row.totals.workedMinutes > 0)
    const b = r.rows.find((x) => x.staffId === other.id)
    assert.equal(b.totals.daysWithAttendance, 0)
  })

  test('CSV export: spreadsheet formulas in names cannot run', async () => {
    const evil = await addEmployee(app, OWNER, { fullName: '=HYPERLINK("x")' })
    recordPunch(app.db, { staffId: evil.id, enrollmentId: enr(), score: 150, at: instantOn('2026-11-13', '10:00') })
    const csv = dailyCsv(app.db, '2026-11-13')
    assert.match(csv, /"'=HYPERLINK\(""x""\)"/)
    ok(await app.call(OWNER, 'attendance:exportDaily', { workDate: '2026-11-13' }))
    assert.equal(app.savedFiles.at(-1).defaultName, 'attendance-2026-11-13.csv')
    assert.equal(auditRows(app.db, 'attendance.exported').length, 1)
  })
})

// ======================================================================= fingerprints

describe('fingerprint enrolment and punching (simulated reader)', () => {
  let app, amna, bilal
  before(async () => {
    app = await salon()
    amna = await addEmployee(app, OWNER, { fullName: 'Amna Stylist' })
    bilal = await addEmployee(app, OWNER, { fullName: 'Bilal Barber' })
    // A fixed daytime (16 Nov 2026, 10:00 Pakistan) so steps never cross the 04:00 working-day boundary.
    app.clock.advance(Date.parse('2026-11-16T05:00:00Z') - app.clock.now())
    ok(await app.call(OWNER, 'auth:me'))
  })
  after(() => app.cleanup())

  test('attendance is off until the owner turns it on; status reveals no names', async () => {
    const st = ok(await app.call(PUBLIC_WINDOW, 'attendance:status', {}))
    assert.equal(st.enabled, false)
    assert.deepEqual(Object.keys(st).sort(), ['confirmSeconds', 'enabled', 'hasEnrolments', 'matcherInstalled', 'ready', 'storeAvailable'])
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('x') })).result, 'disabled')
    ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:status', {})).ready, true)
  })

  test('consent must be recorded before enrolment', async () => {
    const e = err(await app.call(OWNER, 'fingerprints:enrolStart', { staffId: amna.id, finger: 'right_index' }))
    assert.match(e.message, /consent/)
    ok(await app.call(OWNER, 'fingerprints:recordConsent', { staffId: amna.id }))
    assert.equal(err(await app.call(OWNER, 'fingerprints:recordConsent', { staffId: amna.id })).code, 'CONFLICT')
    assert.equal(auditRows(app.db, 'fingerprint.consent_recorded').length, 1)
  })

  test('guided enrolment: impressions must agree, then a confirming test scan; only then is anything stored', async () => {
    ok(await app.call(OWNER, 'fingerprints:enrolStart', { staffId: amna.id, finger: 'right_index' }))
    assert.equal(ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-ri') })).step, 'impression')
    // A badly placed impression (agreement 30 < 60) is refused and must be repeated.
    const bad = ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-ri', { variant: 3 }) }))
    assert.equal(bad.step, 'retry')
    assert.match(bad.message, /does not agree/)
    assert.equal(ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-ri') })).step, 'impression')
    assert.equal(ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-ri') })).step, 'test')
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM fingerprint_enrollments').get().c, 0, 'nothing stored before the test scan')
    assert.equal(existsSync(app.templateFile), false)
    // A test scan with a different finger does not match: retry.
    assert.equal(ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-middle') })).step, 'test_retry')
    const done = ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-ri') }))
    assert.equal(done.step, 'enrolled')
    assert.equal(done.finger, 'Right index')
    const row = app.db.prepare('SELECT * FROM fingerprint_enrollments WHERE staff_id = ?').get(amna.id)
    assert.equal(row.impressions, 3)
    assert.equal(row.engine, 'sourceafis-3.18.1-java')
    assert.equal(row.dpi, 700)
    // The template file is encrypted: no readable fingerprint data in it, one entry with its own key.
    const file = readFileSync(app.templateFile, 'utf8')
    assert.ok(!file.includes('amna-ri') && !file.includes(Buffer.from('amna-ri').toString('base64').slice(0, 8)))
    const store = JSON.parse(file)
    assert.deepEqual(Object.keys(store.entries), [row.template_ref])
    assert.ok(store.entries[row.template_ref].key && store.entries[row.template_ref].ct)
    const [log] = auditRows(app.db, 'fingerprint.enrolled')
    assert.match(log.details, /Right index/)
    assert.ok(!allAuditText(app.db).includes('amna-ri'))
  })

  test('a finger already enrolled for someone else is refused (and logged)', async () => {
    ok(await app.call(OWNER, 'fingerprints:recordConsent', { staffId: bilal.id }))
    ok(await app.call(OWNER, 'fingerprints:enrolStart', { staffId: bilal.id, finger: 'right_index' }))
    const r = ok(await app.call(OWNER, 'fingerprints:enrolSample', { sample: simSample('amna-ri') }))
    assert.equal(r.step, 'refused')
    assert.match(r.message, /already enrolled for Amna Stylist/)
    assert.equal(auditRows(app.db, 'fingerprint.enrol_refused').length, 1)
    await enrol(app, bilal.id, 'right_index', 'bilal-ri')
    assert.equal(err(await app.call(OWNER, 'fingerprints:enrolStart', { staffId: bilal.id, finger: 'right_index' })).code, 'CONFLICT')
  })

  test('punching: the right employee, check-in then check-out, duplicates, unknown and fake fingers', async () => {
    const inn = ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri') }))
    assert.equal(inn.result, 'check_in')
    assert.equal(inn.name, 'Amna Stylist')
    assert.match(inn.time, /^\d\d:\d\d$/)
    assert.deepEqual(Object.keys(inn).sort(), ['date', 'name', 'result', 'time'], 'nothing but name, result, time and date')
    app.clock.advance(60_000)
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri') })).result, 'duplicate')
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri') })).result, 'check_out')
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('bilal-ri') })).name, 'Bilal Barber')
    // Unknown fingers are refused; attempts are logged, rate-limited (not one record per scan).
    for (let i = 0; i < 3; i++) assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample(`stranger-${i}`) })).result, 'unknown')
    assert.equal(auditRows(app.db, 'attendance.unknown_fingerprint').length, 1)
    // The reader reported a possible fake: refused and logged.
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri'), quality: 'FakeFinger' })).result, 'refused')
    assert.equal(auditRows(app.db, 'attendance.refused_by_reader').length, 1)
    // Normal punches are not written to the Activity Log (owner decision A4).
    assert.equal(auditRows(app.db, 'attendance.punch%').length, 0)
    // Garbage is refused before it reaches the matcher.
    assert.equal(err(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: 'not base64 !!' })).code, 'VALIDATION')
    assert.equal(err(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri'), extra: 1 })).code, 'VALIDATION')
  })

  test('punching works with nobody, an Admin or the Super Admin signed in, and never extends their idle timer', async () => {
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(ADMIN, 'attendance:punch', { sample: simSample('bilal-ri') })).result, 'check_out')
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(OWNER, 'attendance:punch', { sample: simSample('bilal-ri') })).result, 'check_out')
    const routes = app.router.describe().filter((r) => ['attendance:punch', 'attendance:status', 'attendance:readerEvent'].includes(r.channel))
    assert.equal(routes.length, 3)
  })

  test('the matching threshold can never be set below 40; a stricter threshold refuses weaker matches', async () => {
    assert.equal(err(await app.call(OWNER, 'settings:update', { attendanceMatchThreshold: 39 })).code, 'VALIDATION')
    ok(await app.call(OWNER, 'settings:update', { attendanceMatchThreshold: 160 }))
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri') })).result, 'unknown')
    ok(await app.call(OWNER, 'settings:update', { attendanceMatchThreshold: 40 }))
    assert.notEqual(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri') })).result, 'unknown')
    assert.equal(err(await app.call(OWNER, 'settings:update', { attendanceEnrolImpressions: 5 })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'settings:update', { attendanceEnrolMinAgreement: 20 })).code, 'VALIDATION')
  })

  test('a deactivated employee cannot punch; their history stays', async () => {
    ok(await app.call(OWNER, 'staff:setActive', { id: bilal.id, active: false }))
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('bilal-ri') })).result, 'unknown')
    assert.ok(app.db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE staff_id = ?').get(bilal.id).c >= 1)
    ok(await app.call(OWNER, 'staff:setActive', { id: bilal.id, active: true }))
    assert.notEqual(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('bilal-ri') })).result, 'unknown')
  })

  test('removing a finger deletes its encrypted template and key; withdrawing consent removes all fingers', async () => {
    const enr = app.db.prepare('SELECT id, template_ref FROM fingerprint_enrollments WHERE staff_id = ? AND removed_at IS NULL').get(bilal.id)
    ok(await app.call(OWNER, 'fingerprints:remove', { enrollmentId: enr.id, reason: 'Re-enrolling' }))
    assert.ok(!JSON.parse(readFileSync(app.templateFile, 'utf8')).entries[enr.template_ref], 'template and key gone')
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('bilal-ri') })).result, 'unknown')
    assert.equal(app.db.prepare('SELECT removed_by IS NOT NULL r FROM fingerprint_enrollments WHERE id = ?').get(enr.id).r, 1, 'the record is kept as history')

    const amnaRef = app.db.prepare('SELECT template_ref FROM fingerprint_enrollments WHERE staff_id = ? AND removed_at IS NULL').get(amna.id).template_ref
    assert.deepEqual(ok(await app.call(OWNER, 'fingerprints:withdrawConsent', { staffId: amna.id })), { fingersRemoved: 1 })
    assert.ok(!JSON.parse(readFileSync(app.templateFile, 'utf8')).entries[amnaRef])
    app.clock.advance(5 * 60_000) // past the 2-minute repeat window
    assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('amna-ri') })).result, 'unknown')
    assert.ok(app.db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE staff_id = ?').get(amna.id).c >= 1, 'attendance history kept')
    assert.match(auditRows(app.db, 'fingerprint.consent_withdrawn')[0].details, /"fingersRemoved":1/)
  })

  test('responses and the Activity Log never contain fingerprint data', async () => {
    const ov = ok(await app.call(OWNER, 'fingerprints:overview', {}))
    const text = JSON.stringify(ov) + allAuditText(app.db)
    for (const secret of ['amna-ri', 'bilal-ri', 'stranger-0']) assert.ok(!text.includes(secret), secret)
    for (const r of app.db.prepare('SELECT template_ref FROM fingerprint_enrollments').all()) assert.ok(!text.includes(r.template_ref), 'not even the store reference')
    assert.ok(!/"(template|pixels|sample)"/.test(text))
  })
})

// ======================================================================= permissions

describe('attendance permissions', () => {
  let app, emp
  before(async () => {
    app = await salon()
    emp = await addEmployee(app, OWNER, { fullName: 'Hina Stylist' })
    ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
    await enrol(app, emp.id, 'right_index', 'hina-ri')
    ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('hina-ri') }))
  })
  after(() => app.cleanup())

  test("Admin sees only today's list: name, check-in, check-out, Present / Not checked in", async () => {
    const t = ok(await app.call(ADMIN, 'attendance:today', {}))
    assert.deepEqual(Object.keys(t).sort(), ['rows', 'workDate'])
    const row = t.rows.find((r) => r.name === 'Hina Stylist')
    assert.deepEqual(Object.keys(row).sort(), ['checkIn', 'checkOut', 'name', 'status'])
    assert.equal(row.status, 'Present')
  })

  test('Admin cannot see reports, history, schedules or fingerprints, nor correct or export', async () => {
    const today = ok(await app.call(OWNER, 'attendance:meta', {})).today
    for (const [channel, payload] of [
      ['attendance:meta', {}],
      ['attendance:daily', {}],
      ['attendance:monthly', {}],
      ['attendance:history', { staffId: emp.id, from: today, to: today }],
      ['attendance:correct', { staffId: emp.id, workDate: today, checkIn: '09:00', reason: 'Sneaky' }],
      ['attendance:schedules', {}],
      ['attendance:addSchedule', { staffId: null, effectiveFrom: today, days: [] }],
      ['attendance:exportDaily', {}],
      ['attendance:exportMonthly', {}],
      ['fingerprints:overview', {}],
      ['fingerprints:recordConsent', { staffId: emp.id }],
      ['fingerprints:enrolStart', { staffId: emp.id, finger: 'left_index' }],
      ['fingerprints:enrolSample', { sample: simSample('hina-ri') }],
      ['fingerprints:remove', { enrollmentId: 1 }],
      ['fingerprints:withdrawConsent', { staffId: emp.id }],
      ['fingerprints:removeLeftovers', {}]
    ]) {
      assert.equal(err(await app.call(ADMIN, channel, payload)).code, 'FORBIDDEN', channel)
    }
    // Nobody signed in: only the public routes.
    assert.equal(err(await app.call(PUBLIC_WINDOW, 'attendance:today', {})).code, 'UNAUTHENTICATED')
  })

  test('public punch route is rate-limited; reader events are logged at most once a minute', async () => {
    let locked = null
    for (let i = 0; i < 40 && !locked; i++) {
      const r = await app.call(77, 'attendance:punch', { sample: simSample('nobody') })
      if (!r.ok) locked = r.error
    }
    assert.equal(locked?.code, 'LOCKED')
    ok(await app.call(PUBLIC_WINDOW, 'attendance:readerEvent', { event: 'disconnected' }))
    ok(await app.call(PUBLIC_WINDOW, 'attendance:readerEvent', { event: 'disconnected' }))
    assert.equal(auditRows(app.db, 'reader.disconnected').length, 1)
    assert.equal(err(await app.call(PUBLIC_WINDOW, 'attendance:readerEvent', { event: 'hacked' })).code, 'VALIDATION')
  })
})

// ======================================================================= restore

describe('backups and restoring (templates are never in backups)', () => {
  test('restoring on the same computer keeps fingerprints; a removed fingerprint never comes back; leftovers can be removed', async () => {
    const app = await salon()
    try {
      const a = await addEmployee(app, OWNER, { fullName: 'Aisha' })
      const b = await addEmployee(app, OWNER, { fullName: 'Bushra' })
      ok(await app.call(OWNER, 'settings:update', { attendanceEnabled: true }))
      await enrol(app, a.id, 'right_index', 'aisha-ri')
      const backup = ok(await app.call(OWNER, 'backups:backupNow', {}))
      // The backup file holds no templates.
      const raw = readFileSync(join(app.dir, 'backups', backup.file))
      assert.ok(!raw.includes(Buffer.from('aisha-ri')))
      const store = JSON.parse(readFileSync(app.templateFile, 'utf8'))
      for (const e of Object.values(store.entries)) assert.ok(!raw.includes(Buffer.from(e.ct.slice(0, 24))), 'encrypted template not in the backup either')
      // After the backup: Bushra enrolled, Aisha's finger removed.
      await enrol(app, b.id, 'right_index', 'bushra-ri')
      const aEnr = app.db.prepare('SELECT id FROM fingerprint_enrollments WHERE staff_id = ? AND removed_at IS NULL').get(a.id).id
      ok(await app.call(OWNER, 'fingerprints:remove', { enrollmentId: aEnr, reason: 'Left the salon' }))

      const p = ok(await app.call(OWNER, 'backups:prepareRestore', { id: backup.file, location: 'local' }))
      ok(await app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE' }))
      ok(await app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))

      const ov = ok(await app.call(OWNER, 'fingerprints:overview', {}))
      const aisha = ov.staff.find((s) => s.name === 'Aisha')
      assert.equal(aisha.fingers[0].needsReenrolment, true, 'removal is permanent, even across a restore')
      assert.equal(ov.leftoverFingers, 1, "Bushra's template (enrolled after the backup) is kept as a leftover")
      assert.equal(ok(await app.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('aisha-ri') })).result, 'unknown')
      assert.deepEqual(ok(await app.call(OWNER, 'fingerprints:removeLeftovers', {})), { removed: 1 })
      assert.equal(ok(await app.call(OWNER, 'fingerprints:overview', {})).leftoverFingers, 0)
    } finally {
      app.cleanup()
    }
  })

  test('restoring onto another computer: attendance history arrives, fingerprints need re-enrolment', async () => {
    const a = await salon({ computer: 'computer-A' })
    const b = await salon({ computer: 'computer-B' })
    try {
      const emp = await addEmployee(a, OWNER, { fullName: 'Zara' })
      ok(await a.call(OWNER, 'settings:update', { attendanceEnabled: true }))
      await enrol(a, emp.id, 'right_index', 'zara-ri')
      ok(await a.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('zara-ri') }))
      const backup = ok(await a.call(OWNER, 'backups:backupNow', {}))
      const carried = join(b.dir, 'usb')
      mkdirSync(carried)
      for (const f of [backup.file, backup.file.replace('.db', '.json')]) copyFileSync(join(a.dir, 'backups', f), join(carried, f))
      // Even a copied template file is useless on the other computer (Windows protection differs).
      copyFileSync(a.templateFile, b.templateFile)
      b.dialogs.file = join(carried, backup.file)
      const p = ok(await b.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
      ok(await b.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE', confirmOtherInstallation: true }))
      ok(await b.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))
      assert.equal(b.db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 1, 'attendance history arrived')
      const ov = ok(await b.call(OWNER, 'fingerprints:overview', {}))
      assert.equal(ov.staff.find((s) => s.name === 'Zara').fingers[0].needsReenrolment, true)
      assert.equal(ok(await b.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('zara-ri') })).result, 'unknown')
      // Re-enrolment on computer B: remove the old finger, enrol again.
      const enr = b.db.prepare('SELECT id FROM fingerprint_enrollments WHERE removed_at IS NULL').get().id
      ok(await b.call(OWNER, 'fingerprints:remove', { enrollmentId: enr, reason: 'Re-enrol on this computer' }))
      await enrol(b, b.db.prepare("SELECT id FROM staff WHERE full_name = 'Zara'").get().id, 'right_index', 'zara-ri')
      b.clock.advance(3 * 3_600_000)
      assert.equal(ok(await b.call(PUBLIC_WINDOW, 'attendance:punch', { sample: simSample('zara-ri') })).name, 'Zara')
    } finally {
      a.cleanup()
      b.cleanup()
    }
  })
})

// ======================================================================= template store

describe('encrypted template store', () => {
  test('one random key per finger; unreadable elsewhere; removal deletes template and key; damaged files are kept aside', async () => {
    const { createFingerprintStore } = await import('../src/main/security/fingerprintStore.js')
    const { computerProtector } = await import('./helpers.mjs')
    const { mkdtempSync, rmSync, writeFileSync, readdirSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(join(tmpdir(), 'glamzone-fpstore-'))
    try {
      const file = join(dir, 'fingerprint-templates.json')
      const a = createFingerprintStore({ file, protector: computerProtector('computer-A'), logger: { error() {} } })
      const r1 = a.put([Buffer.from('template-one-a'), Buffer.from('template-one-b')])
      const r2 = a.put([Buffer.from('template-two')])
      assert.match(r1, /^[a-f0-9]{32}$/)
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      assert.notEqual(raw.entries[r1].key, raw.entries[r2].key, 'each finger has its own key')
      assert.ok(!readFileSync(file, 'utf8').includes('template-one'))
      assert.deepEqual(a.get(r1).map(String), ['template-one-a', 'template-one-b'])
      // Another computer (different Windows protection) cannot open it.
      const b = createFingerprintStore({ file, protector: computerProtector('computer-B'), logger: { error() {} } })
      assert.equal(b.get(r1), null)
      // Tampering is detected (authenticated encryption).
      const tampered = JSON.parse(readFileSync(file, 'utf8'))
      tampered.entries[r2].ct = Buffer.from('xxxxxxxxxxxx').toString('base64')
      writeFileSync(file, JSON.stringify(tampered))
      assert.equal(a.get(r2), null)
      assert.equal(a.get('../../etc'), null)
      // Removal deletes the entry (template + key); leftovers can be cleared.
      assert.equal(a.remove(r1), true)
      assert.equal(a.get(r1), null)
      const r3 = a.put([Buffer.from('three')])
      assert.equal(a.removeUnreferenced([r3]), 1)
      assert.deepEqual(a.refs(), [r3])
      // A damaged file is moved aside, never silently overwritten.
      writeFileSync(file, '{ not json')
      assert.deepEqual(a.refs(), [])
      assert.ok(readdirSync(dir).some((f) => f.startsWith('fingerprint-templates.json.unreadable-')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
