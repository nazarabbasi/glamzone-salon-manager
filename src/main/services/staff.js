/**
 * Employee (staff) profiles, job roles and service assignments.
 *
 *  - Profiles are never deleted — they are deactivated, so visit history keeps its names.
 *  - Profiles are separate from login accounts (a login may be linked to one profile).
 *  - New employees need: full name, CNIC, job role and at least one service (owner decision C2/C5).
 *    Employees from before this feature may have no CNIC/job role yet ("CNIC missing") until the
 *    Super Admin completes their profile; once set, a CNIC or job role cannot be removed.
 *  - CNIC: encrypted (security/cnic.js). Admins never receive anything about it — not even the
 *    masked form (C6). The Super Admin sees the masked form; the full number only through
 *    revealStaffCnic (password + Activity Log). A recorded CNIC is changed only through
 *    correctStaffCnic (password + Activity Log). The number never goes into the Activity Log.
 *  - Deactivating an employee with an active login also disables that login, after the Super
 *    Admin confirms (C4). Reactivating never re-enables the login.
 */
import { AppError, conflict, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, bool, secret } from '../lib/validate.js'
import { assertLocalDate } from '../lib/localTime.js'
import { parseCnic, protectCnic, revealCnic, cnicLookup, maskCnic, formatCnic, kidOfCipher } from '../security/cnic.js'
import { audit } from './audit.js'

const nowIso = () => new Date().toISOString()
const PHONE = { pattern: /^[0-9+\-() ]+$/, patternMessage: 'Phone numbers may contain only digits, spaces and + - ( ).' }
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// ------------------------------------------------------------------ reading

const BASE_SELECT = `
  SELECT s.*, r.name AS job_role, u.id AS login_id, u.username AS login_username, u.is_active AS login_active,
         (SELECT COUNT(*) FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
           WHERE vs.staff_id = s.id AND v.status = 'completed') AS services_performed
    FROM staff s
    LEFT JOIN job_roles r ON r.id = s.job_role_id
    LEFT JOIN users u ON u.staff_id = s.id`

function serviceIdsByStaff(db) {
  const map = new Map()
  for (const r of db.prepare('SELECT staff_id, service_id FROM staff_services ORDER BY service_id').all()) {
    if (!map.has(r.staff_id)) map.set(r.staff_id, [])
    map.get(r.staff_id).push(r.service_id)
  }
  return map
}

/**
 * Super Admin view: everything except the CNIC number itself.
 * cnicLocked: a CNIC is recorded but its key cannot be opened on this computer right now.
 */
function toFull(r, serviceIds, openKids) {
  return {
    id: r.id,
    fullName: r.full_name,
    jobRoleId: r.job_role_id,
    jobRole: r.job_role ?? null,
    jobRoleMissing: !r.job_role_id,
    designation: r.designation, // legacy free text, kept for history
    phone: r.phone,
    email: r.email,
    address: r.address,
    joiningDate: r.joining_date,
    emergencyName: r.emergency_name,
    emergencyPhone: r.emergency_phone,
    emergencyRelationship: r.emergency_relationship,
    notes: r.notes,
    cnicMasked: maskCnic(r.cnic_last4),
    cnicMissing: !r.cnic_cipher,
    cnicLocked: !!r.cnic_cipher && !!openKids && !openKids.has(kidOfCipher(r.cnic_cipher)),
    isActive: r.is_active === 1,
    linkedLogin: r.login_id ? { id: r.login_id, username: r.login_username, isActive: r.login_active === 1 } : null,
    linkedUsername: r.login_username ?? null,
    serviceIds: serviceIds ?? [],
    servicesPerformed: r.services_performed ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

/** Everyone who registers visits: active employees, names and the services they perform. */
function toBasic(r, serviceIds) {
  return { id: r.id, fullName: r.full_name, jobRole: r.job_role ?? null, serviceIds: serviceIds ?? [] }
}

const openKidSet = (db, cnicKeys) => (cnicKeys ? new Set(cnicKeys.openKeys(db).map((k) => k.kid)) : null)

/**
 * @param {{ full?: boolean, includeInactive?: boolean, cnicKeys?: object }} opts
 *   full: Super Admin (staff.manage) — contact details, masked CNIC, login, stats
 */
export function listStaff(db, { full = false, includeInactive = false, cnicKeys = null } = {}) {
  const rows = db
    .prepare(`${BASE_SELECT} WHERE (? = 1 OR s.is_active = 1) ORDER BY s.is_active DESC, s.full_name COLLATE NOCASE`)
    .all(full && includeInactive ? 1 : 0)
  const services = serviceIdsByStaff(db)
  const openKids = full ? openKidSet(db, cnicKeys) : null
  return rows.map((r) => (full ? toFull(r, services.get(r.id), openKids) : toBasic(r, services.get(r.id))))
}

export function getStaff(db, staffId, { cnicKeys = null } = {}) {
  const r = db.prepare(`${BASE_SELECT} WHERE s.id = ?`).get(staffId)
  if (!r) throw notFound('Employee not found.')
  return toFull(r, serviceIdsByStaff(db).get(staffId), openKidSet(db, cnicKeys))
}

// ------------------------------------------------------------------ input

const PROFILE_FIELDS = ['fullName', 'cnic', 'jobRoleId', 'serviceIds', 'phone', 'email', 'address', 'joiningDate', 'emergencyName', 'emergencyPhone', 'emergencyRelationship', 'notes']

function readProfile(p) {
  const email = text(p.email, { label: 'Email address', max: 120, optional: true })
  if (email && !EMAIL.test(email)) throw validationError('Email address is not valid.')
  const joiningDate = p.joiningDate === undefined || p.joiningDate === null || p.joiningDate === '' ? null : assertLocalDate(p.joiningDate, 'Joining date')
  const notes = typeof p.notes === 'string' ? p.notes.trim() || null : p.notes == null ? null : (() => { throw validationError('Notes must be text.') })()
  if (notes && notes.length > 1000) throw validationError('Notes must be at most 1000 characters.')
  return {
    fullName: text(p.fullName, { label: 'Full name', max: 120 }),
    phone: text(p.phone, { label: 'Mobile number', max: 30, optional: true, ...PHONE }),
    email,
    address: text(p.address, { label: 'Residential address', max: 300, optional: true }),
    joiningDate,
    emergencyName: text(p.emergencyName, { label: 'Emergency contact name', max: 120, optional: true }),
    emergencyPhone: text(p.emergencyPhone, { label: 'Emergency contact phone', max: 30, optional: true, ...PHONE }),
    emergencyRelationship: text(p.emergencyRelationship, { label: 'Relationship with emergency contact', max: 60, optional: true }),
    notes
  }
}

function readServiceIds(db, v) {
  if (!Array.isArray(v) || v.length === 0) throw validationError('Assign at least one service this employee performs.')
  if (v.length > 500) throw validationError('Too many services.')
  const ids = [...new Set(v.map((x) => validId(x, { label: 'Service' })))]
  const exists = db.prepare('SELECT id, name FROM services WHERE id = ?')
  return ids.map((sid) => {
    const s = exists.get(sid)
    if (!s) throw validationError('One of the selected services does not exist.')
    return s
  })
}

function readJobRole(db, v, { allowInactiveId = null } = {}) {
  const roleId = validId(v, { label: 'Job role' })
  const role = db.prepare('SELECT id, name, is_active FROM job_roles WHERE id = ?').get(roleId)
  if (!role) throw validationError('Selected job role does not exist.')
  if (!role.is_active && role.id !== allowInactiveId) throw validationError('That job role is no longer in use.')
  return role
}

/**
 * Encrypt a CNIC with the current key, refusing a number another employee already has — checked
 * under every CNIC key this computer can open (CNICs recorded under an earlier key included).
 * @param {string} digits from parseCnic()
 */
function prepareCnic(db, cnicKeys, digits, exceptStaffId = null) {
  const keys = cnicKeys.keys(db)
  const taken = db.prepare('SELECT id FROM staff WHERE cnic_lookup = ? AND id IS NOT ?')
  for (const k of cnicKeys.openKeys(db)) {
    if (taken.get(cnicLookup(k, digits), exceptStaffId)) throw conflict('Another employee already has this CNIC number.')
  }
  return protectCnic(keys, digits)
}

function setServices(db, staffId, services) {
  const before = db.prepare('SELECT service_id FROM staff_services WHERE staff_id = ?').all(staffId).map((r) => r.service_id)
  const want = new Set(services.map((s) => s.id))
  const del = db.prepare('DELETE FROM staff_services WHERE staff_id = ? AND service_id = ?')
  const ins = db.prepare('INSERT OR IGNORE INTO staff_services (staff_id, service_id) VALUES (?, ?)')
  for (const sid of before) if (!want.has(sid)) del.run(staffId, sid)
  for (const sid of want) ins.run(staffId, sid)
  const had = new Set(before)
  const name = (sid) => db.prepare('SELECT name FROM services WHERE id = ?').get(sid)?.name ?? `#${sid}`
  return {
    added: [...want].filter((sid) => !had.has(sid)).map(name),
    removed: before.filter((sid) => !want.has(sid)).map(name)
  }
}

/**
 * The employees assigned to ONE service — the service form's side of the same staff_services
 * rows the employee form edits. Active employees can be added; deactivated employees can be
 * removed but not newly added. An active employee is never left without any service.
 * Call inside the transaction that saves the service.
 * @returns {{ added: string[], removed: string[] }} employee names
 */
export function setServiceStaff(db, serviceId, staffIds) {
  if (!Array.isArray(staffIds)) throw validationError('Assigned employees must be a list.')
  if (staffIds.length > 1000) throw validationError('Too many employees.')
  const want = new Set(staffIds.map((x) => validId(x, { label: 'Employee' })))
  const before = db.prepare('SELECT staff_id FROM staff_services WHERE service_id = ?').all(serviceId).map((r) => r.staff_id)
  const had = new Set(before)
  const emp = db.prepare('SELECT id, full_name, is_active FROM staff WHERE id = ?')
  const serviceCount = db.prepare('SELECT COUNT(*) AS n FROM staff_services WHERE staff_id = ?')
  const added = []
  const removed = []
  for (const sid of want) {
    if (had.has(sid)) continue
    const e = emp.get(sid)
    if (!e) throw validationError('One of the selected employees does not exist.')
    if (!e.is_active) throw validationError(`${e.full_name} is deactivated and cannot be assigned to services.`)
    added.push(e)
  }
  for (const sid of before) {
    if (want.has(sid)) continue
    const e = emp.get(sid)
    if (e.is_active && serviceCount.get(sid).n <= 1) {
      throw validationError(`${e.full_name} performs no other service. Every employee needs at least one service: assign another service to ${e.full_name} first (Staff & Accounts → Employees).`)
    }
    removed.push(e)
  }
  const del = db.prepare('DELETE FROM staff_services WHERE staff_id = ? AND service_id = ?')
  const ins = db.prepare('INSERT OR IGNORE INTO staff_services (staff_id, service_id) VALUES (?, ?)')
  for (const e of removed) del.run(e.id, serviceId)
  for (const e of added) ins.run(e.id, serviceId)
  return { added: added.map((e) => e.full_name), removed: removed.map((e) => e.full_name) }
}

// ------------------------------------------------------------------ create / update

/** @param {{ cnicKeys: ReturnType<import('../security/cnic.js').createCnicKeyring> }} deps */
export function createStaff(db, actor, payload, { cnicKeys }) {
  const p = fields(payload, PROFILE_FIELDS)
  const s = readProfile(p)
  if (p.cnic === undefined || p.cnic === null || p.cnic === '') throw validationError('CNIC is required for a new employee.')
  if (p.jobRoleId === undefined || p.jobRoleId === null || p.jobRoleId === '') throw validationError('Choose a job role.')

  const id = db.transaction(() => {
    const role = readJobRole(db, p.jobRoleId)
    const services = readServiceIds(db, p.serviceIds)
    const cnic = prepareCnic(db, cnicKeys, parseCnic(p.cnic))
    const newId = db
      .prepare(
        `INSERT INTO staff (full_name, phone, email, address, joining_date, emergency_name, emergency_phone,
                            emergency_relationship, notes, job_role_id, cnic_cipher, cnic_lookup, cnic_last4)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(s.fullName, s.phone, s.email, s.address, s.joiningDate, s.emergencyName, s.emergencyPhone, s.emergencyRelationship, s.notes, role.id, cnic.cipher, cnic.lookup, cnic.last4)
      .lastInsertRowid
    setServices(db, newId, services)
    audit(db, actor, 'staff.create', {
      entityType: 'staff',
      entityId: newId,
      details: { fullName: s.fullName, jobRole: role.name, services: services.map((x) => x.name), identity: 'CNIC recorded' }
    })
    return newId
  })()
  return getStaff(db, id, { cnicKeys })
}

const AUDITED = {
  fullName: 'full_name',
  phone: 'phone',
  email: 'email',
  address: 'address',
  joiningDate: 'joining_date',
  emergencyName: 'emergency_name',
  emergencyPhone: 'emergency_phone',
  emergencyRelationship: 'emergency_relationship',
  notes: 'notes'
}

/**
 * Edit a profile. `cnic`: omitted/empty = unchanged (an existing employee without a CNIC stays
 * "CNIC missing"); a value is accepted only to ADD a missing CNIC — a recorded CNIC is changed
 * only through correctStaffCnic (password). `jobRoleId` is required once set.
 */
export function updateStaff(db, actor, payload, { cnicKeys }) {
  const p = fields(payload, ['id', ...PROFILE_FIELDS])
  const staffId = validId(p.id, { label: 'Employee' })
  const s = readProfile(p)

  db.transaction(() => {
    const before = db.prepare('SELECT s.*, r.name AS job_role FROM staff s LEFT JOIN job_roles r ON r.id = s.job_role_id WHERE s.id = ?').get(staffId)
    if (!before) throw notFound('Employee not found.')
    const noRole = p.jobRoleId === undefined || p.jobRoleId === null || p.jobRoleId === ''
    if (noRole && before.job_role_id) throw validationError('Choose a job role.')
    const role = noRole ? null : readJobRole(db, p.jobRoleId, { allowInactiveId: before.job_role_id })
    const services = readServiceIds(db, p.serviceIds)
    const cnicGiven = !(p.cnic === undefined || p.cnic === null || p.cnic === '')
    if (cnicGiven && before.cnic_cipher) {
      throw validationError('This employee already has a CNIC recorded. To change it, use “Correct CNIC” on the employee’s profile (your password is required).')
    }
    const newCnic = cnicGiven ? prepareCnic(db, cnicKeys, parseCnic(p.cnic), staffId) : null

    db.prepare(
      `UPDATE staff SET full_name = ?, phone = ?, email = ?, address = ?, joining_date = ?, emergency_name = ?,
              emergency_phone = ?, emergency_relationship = ?, notes = ?, job_role_id = ?, updated_at = ? WHERE id = ?`
    ).run(s.fullName, s.phone, s.email, s.address, s.joiningDate, s.emergencyName, s.emergencyPhone, s.emergencyRelationship, s.notes, role ? role.id : before.job_role_id, nowIso(), staffId)
    let identity = null
    if (newCnic) {
      db.prepare('UPDATE staff SET cnic_cipher = ?, cnic_lookup = ?, cnic_last4 = ? WHERE id = ?').run(newCnic.cipher, newCnic.lookup, newCnic.last4, staffId)
      identity = 'CNIC added'
    }
    const svc = setServices(db, staffId, services)

    const b = {}
    const a = {}
    for (const [k, col] of Object.entries(AUDITED)) {
      if ((before[col] ?? null) !== (s[k] ?? null)) {
        b[k] = before[col] ?? null
        a[k] = s[k] ?? null
      }
    }
    if (role && role.id !== before.job_role_id) {
      b.jobRole = before.job_role ?? null
      a.jobRole = role.name
    }
    const details = { before: b, after: a }
    if (svc.added.length) details.servicesAdded = svc.added
    if (svc.removed.length) details.servicesRemoved = svc.removed
    if (identity) details.identity = identity // never the number
    audit(db, actor, 'staff.update', { entityType: 'staff', entityId: staffId, details })
  })()
  return getStaff(db, staffId, { cnicKeys })
}

/**
 * Deactivate / reactivate. Deactivating an employee whose login is active requires
 * `disableLogin: true` (the Super Admin confirmed); that login is disabled in the same step.
 * @returns {{ staff: object, signOutUserId: number|null }}
 */
export function setStaffActive(db, actor, payload, { cnicKeys = null } = {}) {
  const p = fields(payload, ['id', 'active', 'disableLogin'])
  const staffId = validId(p.id, { label: 'Employee' })
  const active = bool(p.active, { label: 'Active' })
  const confirmLogin = p.disableLogin === true

  let signOutUserId = null
  db.transaction(() => {
    const st = db.prepare('SELECT * FROM staff WHERE id = ?').get(staffId)
    if (!st) throw notFound('Employee not found.')
    if ((st.is_active === 1) === active) return
    const login = db.prepare("SELECT id, username, is_active, role FROM users WHERE staff_id = ?").get(staffId)
    if (!active && login && login.is_active === 1) {
      if (login.role !== 'admin') throw validationError('This employee is linked to the owner account, which cannot be disabled.')
      if (!confirmLogin) {
        throw new AppError('CONFIRM_REQUIRED', `${st.full_name} has an active login (${login.username}). Deactivating the employee also disables that login.`, { username: login.username })
      }
    }
    // Reactivating an employee without a CNIC is allowed; the profile keeps showing "CNIC missing".
    db.prepare('UPDATE staff SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, nowIso(), staffId)
    audit(db, actor, active ? 'staff.activate' : 'staff.deactivate', { entityType: 'staff', entityId: staffId, details: { fullName: st.full_name } })
    if (!active && login && login.is_active === 1) {
      db.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?').run(nowIso(), login.id)
      audit(db, actor, 'user.deactivate', { entityType: 'user', entityId: login.id, details: { reason: 'Employee deactivated', employee: st.full_name } })
      signOutUserId = login.id
    }
  })()
  return { staff: getStaff(db, staffId, { cnicKeys }), signOutUserId }
}

// ------------------------------------------------------------------ CNIC: show / key

/**
 * Super Admin only: the full CNIC, after re-entering their password. Every view is recorded
 * (without the number). Wrong passwords count towards a temporary block.
 */
export async function revealStaffCnic(db, actor, payload, { cnicKeys, limiter, verifyPassword }) {
  const p = fields(payload, ['id', 'password'])
  const staffId = validId(p.id, { label: 'Employee' })
  const blocked = limiter.blockedMinutes()
  if (blocked) throw new AppError('LOCKED', `Too many incorrect passwords. Try again in ${blocked} minute${blocked === 1 ? '' : 's'}.`)
  const password = secret(p.password, { label: 'Password' })
  const st = db.prepare('SELECT id, full_name, cnic_cipher, cnic_lookup FROM staff WHERE id = ?').get(staffId)
  if (!st) throw notFound('Employee not found.')
  const me = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(actor.id)
  if (!(await verifyPassword(password, me?.password_hash))) {
    limiter.fail()
    audit(db, actor, 'staff.cnic_view_failed', { entityType: 'staff', entityId: staffId, details: { fullName: st.full_name } })
    throw validationError('The password is not correct.')
  }
  limiter.reset()
  if (!st.cnic_cipher) throw validationError('No CNIC has been recorded for this employee yet.')
  const keys = cnicKeys.keysFor(kidOfCipher(st.cnic_cipher))
  if (!keys) throw new AppError('CNIC_LOCKED', lockedMessage(db, cnicKeys))
  const digits = revealCnic(keys, st.cnic_cipher, st.cnic_lookup)
  if (!digits) throw new AppError('CNIC_UNREADABLE', 'This CNIC record is damaged and cannot be opened. Use “Correct CNIC” to record it again.')
  audit(db, actor, 'staff.cnic_viewed', { entityType: 'staff', entityId: staffId, details: { fullName: st.full_name } })
  return { cnic: formatCnic(digits) }
}

/** A date as the owner reads it (Pakistan time). */
export const fmtKeyDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' }) : null

function lockedMessage(db, cnicKeys) {
  const when = cnicKeys.status(db).lockedKeyDates.map(fmtKeyDate).filter(Boolean)
  return `This CNIC is locked on this computer. Unlock it in CNIC security (Staff & Accounts → Employees)${
    when.length ? ` with the recovery key created on ${when.join(' or ')}, or with a newer backup` : ''
  }.`
}

/**
 * Two employees with the same CNIC can only arise across different CNIC keys (an employee added
 * while an earlier key was locked). Checked when more than one key is in use.
 * @returns {string[][]} names of employees sharing a CNIC (never the number)
 */
function crossKeyDuplicates(db, cnicKeys) {
  const rows = db.prepare('SELECT full_name, cnic_cipher, cnic_lookup FROM staff WHERE cnic_cipher IS NOT NULL').all()
  if (new Set(rows.map((r) => kidOfCipher(r.cnic_cipher))).size < 2) return []
  const current = cnicKeys.keys(db)
  const groups = new Map()
  for (const r of rows) {
    const keys = cnicKeys.keysFor(kidOfCipher(r.cnic_cipher))
    const digits = keys && revealCnic(keys, r.cnic_cipher, r.cnic_lookup)
    if (!digits) continue
    const fp = cnicLookup(current, digits) // grouped by fingerprint, not by the number
    groups.set(fp, [...(groups.get(fp) ?? []), r.full_name])
  }
  return [...groups.values()].filter((g) => g.length > 1)
}

/** What the Super Admin needs on the CNIC security panel. */
export function cnicOverview(db, cnicKeys) {
  const c = db.prepare('SELECT COUNT(*) AS total, SUM(cnic_cipher IS NOT NULL) AS withCnic FROM staff').get()
  const status = cnicKeys.status(db)
  return {
    ...status,
    employees: c.total,
    withCnic: c.withCnic ?? 0,
    missing: c.total - (c.withCnic ?? 0),
    duplicates: status.state === 'ready' ? crossKeyDuplicates(db, cnicKeys) : []
  }
}

function assertSomethingLocked(db, cnicKeys) {
  const st = cnicKeys.status(db)
  if (st.state !== 'locked' && st.lockedRecords === 0) throw validationError('CNIC access is not locked on this computer.')
  return st
}

function assertNotBlocked(limiter) {
  const blocked = limiter.blockedMinutes()
  if (blocked) throw new AppError('LOCKED', `Too many incorrect recovery keys. Try again in ${blocked} minute${blocked === 1 ? '' : 's'}.`)
}

/**
 * Open locked CNICs with a recovery key: today's, or the one in use when the backup was made
 * (every seal in this database is tried, earlier ones included).
 */
export async function unlockCnic(db, actor, payload, { cnicKeys, limiter }) {
  const p = fields(payload, ['recoveryKey'])
  assertNotBlocked(limiter)
  const key = secret(p.recoveryKey, { label: 'Recovery key' })
  const before = assertSomethingLocked(db, cnicKeys)
  const opened = await cnicKeys.unlock(db, key)
  if (!opened) {
    limiter.fail()
    audit(db, actor, 'cnic.unlock_failed', {})
    const when = before.lockedKeyDates.map(fmtKeyDate).filter(Boolean)
    throw validationError(
      `That recovery key does not unlock the CNIC data in this database.${
        when.length ? ` This data is protected by the recovery key created on ${when.join(' or ')}.` : ''
      } If you only have a newer recovery key, use “Unlock with a newer backup” instead.`
    )
  }
  limiter.reset()
  const after = cnicKeys.status(db)
  audit(db, actor, 'cnic.unlocked', { details: { unlockedRecords: before.lockedRecords - after.lockedRecords, stillLocked: after.lockedRecords } })
  return cnicOverview(db, cnicKeys)
}

/**
 * Unlock with a NEWER backup of this salon: its seal — made with a recovery key the owner still
 * has — holds the same CNIC key. `readBackupKeyRecord(payload)` (main process) picks the backup
 * from the backup list or a file dialog — the screen never supplies a file path — and returns
 * { fileName, record } (record: that backup's `cnic_key` setting), or null if nothing was chosen.
 */
export async function unlockCnicFromBackup(db, actor, payload, { cnicKeys, limiter, readBackupKeyRecord }) {
  const p = fields(payload, ['recoveryKey', 'id', 'location', 'fromFile'])
  assertNotBlocked(limiter)
  const key = secret(p.recoveryKey, { label: 'Recovery key' })
  const before = assertSomethingLocked(db, cnicKeys)
  const backup = await readBackupKeyRecord({ id: p.id, location: p.location, fromFile: p.fromFile === true })
  if (!backup) return { chosen: false }
  if (!backup.record) throw validationError('That backup contains no CNIC key (it was made before CNIC numbers were stored).')
  const opened = await cnicKeys.unlockFromBackupRecord(db, backup.record, key)
  if (!opened) {
    limiter.fail()
    audit(db, actor, 'cnic.unlock_failed', { details: { backup: backup.fileName } })
    throw validationError('That recovery key does not open the chosen backup. Use the recovery key that was current when that backup was made.')
  }
  limiter.reset()
  const after = cnicKeys.status(db)
  const unlockedRecords = before.lockedRecords - after.lockedRecords
  if (unlockedRecords === 0 && after.state === before.state) {
    throw validationError('The chosen backup does not hold the CNIC key this data needs. Choose a backup of this salon made after this data.')
  }
  audit(db, actor, 'cnic.unlocked', { details: { unlockedRecords, stillLocked: after.lockedRecords, usingBackup: backup.fileName } })
  return { chosen: true, ...cnicOverview(db, cnicKeys) }
}

/**
 * Correct a wrongly entered CNIC (Super Admin, password required). Works even when the recorded
 * CNIC is locked under an earlier key. The Activity Log records that it was corrected — never
 * the old or the new number.
 */
export async function correctStaffCnic(db, actor, payload, { cnicKeys, limiter, verifyPassword }) {
  const p = fields(payload, ['id', 'cnic', 'password'])
  const staffId = validId(p.id, { label: 'Employee' })
  const blocked = limiter.blockedMinutes()
  if (blocked) throw new AppError('LOCKED', `Too many incorrect passwords. Try again in ${blocked} minute${blocked === 1 ? '' : 's'}.`)
  const digits = parseCnic(p.cnic)
  const password = secret(p.password, { label: 'Password' })
  const st = db.prepare('SELECT id, full_name, cnic_cipher, cnic_lookup FROM staff WHERE id = ?').get(staffId)
  if (!st) throw notFound('Employee not found.')
  if (!st.cnic_cipher) throw validationError('No CNIC is recorded for this employee yet. Add it with Edit.')
  cnicKeys.keys(db) // the current key must be usable before anything is checked or recorded
  const me = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(actor.id)
  if (!(await verifyPassword(password, me?.password_hash))) {
    limiter.fail()
    audit(db, actor, 'staff.cnic_correct_failed', { entityType: 'staff', entityId: staffId, details: { fullName: st.full_name } })
    throw validationError('The password is not correct.')
  }
  limiter.reset()
  db.transaction(() => {
    const oldKeys = cnicKeys.keysFor(kidOfCipher(st.cnic_cipher))
    const previous = oldKeys ? revealCnic(oldKeys, st.cnic_cipher, st.cnic_lookup) : null
    if (previous === digits) throw validationError('That is the CNIC already recorded for this employee.')
    const next = prepareCnic(db, cnicKeys, digits, staffId)
    db.prepare('UPDATE staff SET cnic_cipher = ?, cnic_lookup = ?, cnic_last4 = ?, updated_at = ? WHERE id = ?').run(next.cipher, next.lookup, next.last4, nowIso(), staffId)
    const details = { fullName: st.full_name }
    if (!oldKeys) details.note = 'The previous CNIC was locked under an earlier CNIC key'
    audit(db, actor, 'staff.cnic_corrected', { entityType: 'staff', entityId: staffId, details })
  })()
  return getStaff(db, staffId, { cnicKeys })
}

// ------------------------------------------------------------------ job roles

export function listJobRoles(db, { includeInactive = true } = {}) {
  return db
    .prepare(
      `SELECT r.id, r.name, r.is_active AS isActive,
              (SELECT COUNT(*) FROM staff s WHERE s.job_role_id = r.id AND s.is_active = 1) AS activeEmployees
         FROM job_roles r WHERE (? = 1 OR r.is_active = 1) ORDER BY r.is_active DESC, r.name COLLATE NOCASE`
    )
    .all(includeInactive ? 1 : 0)
    .map((r) => ({ ...r, isActive: r.isActive === 1 }))
}

export function createJobRole(db, actor, payload) {
  const p = fields(payload, ['name'])
  const name = text(p.name, { label: 'Job role', max: 80 })
  const id = db.transaction(() => {
    if (db.prepare('SELECT 1 FROM job_roles WHERE name = ?').get(name)) throw conflict('That job role already exists.')
    const newId = db.prepare('INSERT INTO job_roles (name) VALUES (?)').run(name).lastInsertRowid
    audit(db, actor, 'job_role.create', { entityType: 'job_role', entityId: newId, details: { name } })
    return newId
  })()
  return listJobRoles(db).find((r) => r.id === id)
}

/** Rename and/or (de)activate. A role still used by active employees cannot be deactivated. */
export function updateJobRole(db, actor, payload) {
  const p = fields(payload, ['id', 'name', 'isActive'])
  const roleId = validId(p.id, { label: 'Job role' })
  const name = text(p.name, { label: 'Job role', max: 80 })
  const isActive = bool(p.isActive, { label: 'Active' })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM job_roles WHERE id = ?').get(roleId)
    if (!before) throw notFound('Job role not found.')
    if (db.prepare('SELECT 1 FROM job_roles WHERE name = ? AND id <> ?').get(name, roleId)) throw conflict('That job role already exists.')
    if (!isActive && before.is_active) {
      const n = db.prepare('SELECT COUNT(*) AS n FROM staff WHERE job_role_id = ? AND is_active = 1').get(roleId).n
      if (n) throw validationError(`${n} active employee${n === 1 ? ' has' : 's have'} this job role. Give them another role first.`)
    }
    db.prepare('UPDATE job_roles SET name = ?, is_active = ?, updated_at = ? WHERE id = ?').run(name, isActive ? 1 : 0, nowIso(), roleId)
    const change = diff({ name: before.name, isActive: before.is_active === 1 }, { name, isActive })
    audit(db, actor, 'job_role.update', { entityType: 'job_role', entityId: roleId, details: { name, ...change } })
  })()
  return listJobRoles(db).find((r) => r.id === roleId)
}

// ------------------------------------------------------------------ visits: who may perform what

/** Is this employee active and assigned to this service? (used by visits and corrections) */
export function canPerform(db, staffId, serviceId) {
  return !!db
    .prepare('SELECT 1 FROM staff s JOIN staff_services ss ON ss.staff_id = s.id WHERE s.id = ? AND s.is_active = 1 AND ss.service_id = ?')
    .get(staffId, serviceId)
}

/** Only the fields that changed, as { before: {...}, after: {...} }. */
export function diff(before, after) {
  const b = {}
  const a = {}
  for (const k of Object.keys(after)) {
    if (before[k] !== after[k]) {
      b[k] = before[k] ?? null
      a[k] = after[k] ?? null
    }
  }
  return { before: b, after: a }
}
