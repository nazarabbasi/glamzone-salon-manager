/**
 * Advanced Staff Management and CNIC (migration 011).
 *
 * Employee profiles (required/optional fields, job roles, service assignments), CNIC validation,
 * encryption, masking and the audited "Show CNIC"; the CNIC key (Windows-protected copy on this
 * computer + a copy sealed with the owner's recovery key), including restore on another computer,
 * failed attempts, recovery-key changes and older backups, and a lost recovery key (a new CNIC key,
 * nothing deleted); correcting a CNIC; service assignments from both the employee and the service
 * side; visits limited to assigned employees; employee logins with generated temporary passwords;
 * deactivation that disables the login.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createTestApp, ok, addEmployee, testCnic } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { parseCnic, maskCnic } from '../src/main/security/cnic.js'

const OWNER = 1
const ADMIN = 2
const OTHER = 3
const OWNER_PW = 'Glamzone2026'
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 300)}`), res.error)
const auditRows = (db, action) => db.prepare('SELECT action, username, details FROM audit_log WHERE action LIKE ? ORDER BY id').all(action)
const allAuditText = (db) => db.prepare('SELECT action, details, entity_type FROM audit_log').all().map((r) => JSON.stringify(r)).join('\n')
const digitsOnly = (c) => c.replace(/-/g, '')

/** Owner + catalogue (Haircut, Colour, Facial) + a signed-in Admin. */
async function salon(options = {}) {
  const app = await createTestApp(options)
  const setup = ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Nazar Abbasi', password: OWNER_PW }))
  const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
  const skin = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Skin' })).id
  const svc = {
    cut: ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' })).id,
    colour: ok(await app.call(OWNER, 'catalog:createService', { name: 'Colour', categoryId: hair, price: '4500' })).id,
    facial: ok(await app.call(OWNER, 'catalog:createService', { name: 'Facial', categoryId: skin, price: '3000' })).id
  }
  const adminAcct = ok(await app.call(OWNER, 'users:create', { username: 'frontdesk', displayName: 'Sana Front Desk' }))
  ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: adminAcct.temporaryPassword }))
  ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: adminAcct.temporaryPassword, newPassword: 'Salon2026safe' }))
  return { app, svc, recoveryKey: setup.recoveryKey, setup }
}

async function makeRole(app, name) {
  const existing = ok(await app.call(OWNER, 'jobRoles:list', {})).find((r) => r.name === name)
  return existing ?? ok(await app.call(OWNER, 'jobRoles:create', { name }))
}

// ======================================================================= CNIC format

describe('CNIC format', () => {
  test('13 digits as XXXXX-XXXXXXX-X; dashes optional when typed; everything else refused', () => {
    assert.equal(parseCnic('35202-1234567-1'), '3520212345671')
    assert.equal(parseCnic('3520212345671'), '3520212345671')
    assert.equal(parseCnic(' 35202-1234567-1 '), '3520212345671')
    for (const bad of ['', '35202-123456-1', '35202-12345678-1', '3520-21234567-1', '35202_1234567_1', 'ABCDE-1234567-1', '35202-1234567-12', '00000-0000000-0', '1111111111111']) {
      assert.throws(() => parseCnic(bad), /CNIC|valid/, bad)
    }
    assert.equal(maskCnic('5671'), '*****-****567-1')
  })
})

// ======================================================================= employee profiles

describe('employee profiles', () => {
  let s, app, roleId, hina
  const hinaCnic = '35202-1234567-1'
  before(async () => {
    s = await salon()
    app = s.app
    roleId = (await makeRole(app, 'Senior Stylist')).id
  })
  after(() => app.cleanup())

  test('a new employee needs full name, CNIC, job role and at least one service', async () => {
    const base = { fullName: 'Hina Malik', cnic: hinaCnic, jobRoleId: roleId, serviceIds: [s.svc.cut, s.svc.colour] }
    assert.match(err(await app.call(OWNER, 'staff:create', { ...base, fullName: '' })).message, /Full name/)
    assert.match(err(await app.call(OWNER, 'staff:create', { ...base, cnic: undefined })).message, /CNIC is required/)
    assert.match(err(await app.call(OWNER, 'staff:create', { ...base, cnic: '35202-123-1' })).message, /13 digits/)
    assert.match(err(await app.call(OWNER, 'staff:create', { ...base, jobRoleId: undefined })).message, /job role/)
    assert.match(err(await app.call(OWNER, 'staff:create', { ...base, serviceIds: [] })).message, /at least one service/)
    assert.equal(err(await app.call(OWNER, 'staff:create', { ...base, serviceIds: [99999] })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'staff:create', { ...base, email: 'not-an-email' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'staff:create', { ...base, joiningDate: '2026-02-30' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'staff:create', { ...base, salary: '50000' })).code, 'VALIDATION', 'no salary/payroll fields')
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM staff').get().n, 0, 'nothing was saved')

    hina = ok(await app.call(OWNER, 'staff:create', {
      ...base,
      phone: '0321 7654321',
      email: 'hina@example.com',
      address: 'House 12, Street 4, Lahore',
      joiningDate: '2025-03-01',
      emergencyName: 'Asif Malik',
      emergencyPhone: '0300 1112223',
      emergencyRelationship: 'Brother',
      notes: 'Bridal specialist'
    }))
    assert.equal(hina.jobRole, 'Senior Stylist')
    assert.deepEqual(hina.serviceIds.sort(), [s.svc.cut, s.svc.colour].sort())
    assert.equal(hina.cnicMasked, '*****-****567-1')
    assert.equal(hina.cnicMissing, false)
    assert.equal(hina.emergencyRelationship, 'Brother')
    assert.equal(hina.cnic, undefined, 'the full CNIC is never part of a profile')
  })

  test('the CNIC is stored encrypted: not in the database file, not in the fingerprint, not in the log', async () => {
    const row = app.db.prepare('SELECT cnic_cipher, cnic_lookup, cnic_last4 FROM staff WHERE id = ?').get(hina.id)
    const digits = digitsOnly(hinaCnic)
    assert.ok(!row.cnic_cipher.includes(digits) && !row.cnic_lookup.includes(digits))
    assert.match(row.cnic_lookup, /^[0-9a-f]{64}$/)
    assert.equal(row.cnic_last4, '5671')
    app.db.pragma('wal_checkpoint(TRUNCATE)')
    const file = readFileSync(app.file)
    assert.equal(file.indexOf(Buffer.from(digits)), -1, 'digits not in the database file')
    assert.equal(file.indexOf(Buffer.from(hinaCnic)), -1, 'formatted CNIC not in the database file')
    const log = allAuditText(app.db)
    assert.ok(!log.includes(digits) && !log.includes(hinaCnic) && !log.includes('1234567'))
    const created = JSON.parse(auditRows(app.db, 'staff.create')[0].details)
    assert.equal(created.identity, 'CNIC recorded')
    assert.deepEqual(created.services.sort(), ['Colour', 'Haircut'])
  })

  test('duplicate CNICs are refused (with or without dashes), on create and on correction', async () => {
    const base = { fullName: 'Someone Else', jobRoleId: roleId, serviceIds: [s.svc.cut] }
    assert.match(err(await app.call(OWNER, 'staff:create', { ...base, cnic: hinaCnic })).message, /already has this CNIC/)
    assert.equal(err(await app.call(OWNER, 'staff:create', { ...base, cnic: digitsOnly(hinaCnic) })).code, 'CONFLICT')
    const zara = ok(await app.call(OWNER, 'staff:create', { ...base, fullName: 'Zara Ahmed', cnic: '42101-7654321-2' }))
    // A recorded CNIC is never changed through Edit; only through Correct CNIC (password).
    assert.match(err(await app.call(OWNER, 'staff:update', { id: zara.id, fullName: 'Zara Ahmed', jobRoleId: roleId, serviceIds: [s.svc.cut], cnic: hinaCnic })).message, /Correct CNIC/)
    assert.equal(err(await app.call(OWNER, 'staff:correctCnic', { id: zara.id, cnic: hinaCnic, password: OWNER_PW })).code, 'CONFLICT')
    // Saving the whole profile again (the edit form always sends it) changes nothing.
    const full = {
      id: hina.id, fullName: 'Hina Malik', jobRoleId: roleId, serviceIds: [s.svc.cut, s.svc.colour],
      phone: '0321 7654321', email: 'hina@example.com', address: 'House 12, Street 4, Lahore', joiningDate: '2025-03-01',
      emergencyName: 'Asif Malik', emergencyPhone: '0300 1112223', emergencyRelationship: 'Brother', notes: 'Bridal specialist'
    }
    ok(await app.call(OWNER, 'staff:update', full))
    const d = JSON.parse(auditRows(app.db, 'staff.update').at(-1).details)
    assert.deepEqual([d.before, d.after, d.identity], [{}, {}, undefined], 'nothing changed, nothing claimed')
  })

  test('Admins never receive CNIC information (not even masked or "missing") and cannot manage employees', async () => {
    const list = ok(await app.call(ADMIN, 'staff:list', { includeInactive: true }))
    for (const e of list) assert.deepEqual(Object.keys(e).sort(), ['fullName', 'id', 'jobRole', 'serviceIds'])
    assert.ok(!JSON.stringify(list).match(/cnic|5671|\*{5}/i))
    for (const [channel, payload] of [
      ['staff:get', { id: hina.id }],
      ['staff:create', { fullName: 'X' }],
      ['staff:update', { id: hina.id }],
      ['staff:setActive', { id: hina.id, active: false }],
      ['staff:revealCnic', { id: hina.id, password: 'Salon2026safe' }],
      ['staff:cnicStatus', {}],
      ['staff:unlockCnic', { recoveryKey: s.recoveryKey }],
      ['staff:correctCnic', { id: hina.id, cnic: '35202-1234567-9', password: 'Salon2026safe' }],
      ['staff:unlockCnicFromBackup', { recoveryKey: s.recoveryKey, fromFile: true }],
      ['catalog:updateService', { id: s.svc.cut, name: 'Haircut', categoryId: 1, price: '1500', isActive: true, staffIds: [hina.id] }],
      ['jobRoles:list', {}],
      ['jobRoles:create', { name: 'X' }],
      ['jobRoles:update', { id: roleId, name: 'X', isActive: true }]
    ]) {
      assert.equal(err(await app.call(ADMIN, channel, payload)).code, 'FORBIDDEN', channel)
    }
  })

  test('Show CNIC: Super Admin only, after the password; every view and failure is in the log (without the number)', async () => {
    assert.match(err(await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: 'wrong-password' })).message, /password is not correct/)
    assert.equal(auditRows(app.db, 'staff.cnic_view_failed').length, 1)
    const shown = ok(await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW }))
    assert.equal(shown.cnic, hinaCnic)
    const viewed = auditRows(app.db, 'staff.cnic_viewed')
    assert.equal(viewed.length, 1)
    assert.equal(viewed[0].username, 'owner')
    assert.ok(!allAuditText(app.db).includes(digitsOnly(hinaCnic)))
    // Five wrong passwords block the action for a while (even with the right password).
    for (let i = 0; i < 5; i++) await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: 'wrong' + i })
    assert.equal(err(await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW })).code, 'LOCKED')
    assert.ok(ok(await app.call(OWNER, 'staff:list', {})).length >= 1)
  })

  test('edits are recorded field by field; services added/removed by name; the CNIC is not touched by Edit', async () => {
    ok(await app.call(OWNER, 'staff:update', {
      id: hina.id, fullName: 'Hina Malik', jobRoleId: roleId, serviceIds: [s.svc.cut, s.svc.facial],
      phone: '0321 0000000', email: 'hina@example.com', address: 'House 12, Street 4, Lahore', joiningDate: '2025-03-01',
      emergencyName: 'Asif Malik', emergencyPhone: '0300 1112223', emergencyRelationship: 'Brother', notes: 'Bridal specialist'
    }))
    const d = JSON.parse(auditRows(app.db, 'staff.update').at(-1).details)
    assert.deepEqual(d.before, { phone: '0321 7654321' })
    assert.deepEqual(d.after, { phone: '0321 0000000' })
    assert.equal(d.identity, undefined)
    assert.deepEqual(d.servicesAdded, ['Facial'])
    assert.deepEqual(d.servicesRemoved, ['Colour'])
    assert.equal(ok(await app.call(OWNER, 'staff:get', { id: hina.id })).cnicMasked, '*****-****567-1')
    // Omitting the CNIC keeps it; a CNIC cannot be removed.
    ok(await app.call(OWNER, 'staff:update', { id: hina.id, fullName: 'Hina Malik', jobRoleId: roleId, serviceIds: [s.svc.cut, s.svc.facial], cnic: '' }))
    assert.equal(ok(await app.call(OWNER, 'staff:get', { id: hina.id })).cnicMissing, false)
    assert.match(err(await app.call(OWNER, 'staff:update', { id: hina.id, fullName: 'Hina Malik', serviceIds: [s.svc.cut] })).message, /job role/)
  })

  test('job roles: add, rename, no duplicates; a role in use cannot be retired; retired roles are not offered', async () => {
    assert.equal(err(await app.call(OWNER, 'jobRoles:create', { name: 'senior stylist' })).code, 'CONFLICT')
    const recep = ok(await app.call(OWNER, 'jobRoles:create', { name: 'Receptionist' }))
    ok(await app.call(OWNER, 'jobRoles:update', { id: recep.id, name: 'Front Desk', isActive: true }))
    assert.match(err(await app.call(OWNER, 'jobRoles:update', { id: roleId, name: 'Senior Stylist', isActive: false })).message, /active employee/)
    ok(await app.call(OWNER, 'jobRoles:update', { id: recep.id, name: 'Front Desk', isActive: false }))
    assert.match(err(await app.call(OWNER, 'staff:create', { fullName: 'New', cnic: testCnic(), jobRoleId: recep.id, serviceIds: [s.svc.cut] })).message, /no longer in use/)
    const actions = auditRows(app.db, 'job_role.%').map((r) => r.action)
    assert.deepEqual(actions.filter((a) => a === 'job_role.create').length >= 2, true)
    assert.ok(actions.includes('job_role.update'))
  })
})

// ======================================================================= deactivation and logins

describe('employee logins and deactivation', () => {
  let s, app, emp, login
  before(async () => {
    s = await salon()
    app = s.app
    emp = await addEmployee(app, OWNER, { fullName: 'Rabia Aslam' })
  })
  after(() => app.cleanup())

  test('an optional login for an employee: generated 12-character temporary password, changed at first sign-in', async () => {
    login = ok(await app.call(OWNER, 'users:create', { username: 'rabia', displayName: 'Rabia Aslam', staffId: emp.id }))
    assert.equal(login.staffName, 'Rabia Aslam')
    assert.equal(login.temporaryPassword.length, 12)
    const pw = login.temporaryPassword
    assert.ok(!pw.toLowerCase().includes('rabia') && !pw.includes(digitsOnly(testCnic()).slice(0, 5)))
    assert.equal(ok(await app.call(OWNER, 'staff:get', { id: emp.id })).linkedLogin.username, 'rabia')
    const res = ok(await app.call(OTHER, 'auth:login', { username: 'rabia', password: pw }))
    assert.equal(res.user.mustChangePassword, true)
    assert.equal(err(await app.call(OTHER, 'staff:list', {})).code, 'PASSWORD_CHANGE_REQUIRED')
    ok(await app.call(OTHER, 'auth:changePassword', { currentPassword: pw, newPassword: 'Salon2026own' }))
    assert.ok(ok(await app.call(OTHER, 'staff:list', {})).length >= 1)
    // Staff profile and login remain separate records.
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM staff').get().n, 1)
  })

  test('deactivating an employee with an active login asks for confirmation, then disables the login and signs it out', async () => {
    const e = err(await app.call(OWNER, 'staff:setActive', { id: emp.id, active: false }))
    assert.equal(e.code, 'CONFIRM_REQUIRED')
    assert.match(e.message, /rabia/)
    assert.equal(ok(await app.call(OWNER, 'staff:get', { id: emp.id })).isActive, true, 'nothing changed yet')
    ok(await app.call(OWNER, 'staff:setActive', { id: emp.id, active: false, disableLogin: true }))
    const after_ = ok(await app.call(OWNER, 'staff:get', { id: emp.id }))
    assert.equal(after_.isActive, false)
    assert.equal(after_.linkedLogin.isActive, false)
    assert.equal(ok(await app.call(OTHER, 'auth:me')), null, 'signed out immediately')
    assert.equal(err(await app.call(OTHER, 'auth:login', { username: 'rabia', password: 'Salon2026own' })).code, 'FORBIDDEN')
    const deact = auditRows(app.db, 'user.deactivate')
    assert.equal(JSON.parse(deact.at(-1).details).reason, 'Employee deactivated')
    // A login of a deactivated employee cannot be enabled.
    assert.match(err(await app.call(OWNER, 'users:setActive', { id: login.id, active: true })).message, /Reactivate the employee first/)
  })

  test('reactivating the employee does not re-enable the login; the owner enables it explicitly', async () => {
    ok(await app.call(OWNER, 'staff:setActive', { id: emp.id, active: true }))
    const st = ok(await app.call(OWNER, 'staff:get', { id: emp.id }))
    assert.equal(st.isActive, true)
    assert.equal(st.linkedLogin.isActive, false)
    assert.equal(err(await app.call(OTHER, 'auth:login', { username: 'rabia', password: 'Salon2026own' })).code, 'FORBIDDEN')
    ok(await app.call(OWNER, 'users:setActive', { id: login.id, active: true }))
    ok(await app.call(OTHER, 'auth:login', { username: 'rabia', password: 'Salon2026own' }))
    const acts = auditRows(app.db, 'staff.%').map((r) => r.action)
    assert.ok(acts.includes('staff.deactivate') && acts.includes('staff.activate'))
  })

  test('a login cannot be newly linked to a deactivated employee', async () => {
    const left = await addEmployee(app, OWNER, { fullName: 'Left Salon' })
    ok(await app.call(OWNER, 'staff:setActive', { id: left.id, active: false }))
    assert.match(err(await app.call(OWNER, 'users:create', { username: 'leftlogin', displayName: 'Left', staffId: left.id })).message, /Reactivate the employee first/)
    const free = ok(await app.call(OWNER, 'users:create', { username: 'spare', displayName: 'Spare Desk' }))
    assert.match(err(await app.call(OWNER, 'users:update', { id: free.id, displayName: 'Spare Desk', staffId: left.id })).message, /Reactivate the employee first/)
  })

  test('the owner-typed temporary password is not accepted anywhere', async () => {
    assert.equal(err(await app.call(OWNER, 'users:create', { username: 'x1', displayName: 'X', password: 'Typed2026pass' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'users:resetPassword', { id: login.id, newPassword: 'Typed2026pass' })).code, 'VALIDATION')
    const reset = ok(await app.call(OWNER, 'users:resetPassword', { id: login.id }))
    assert.equal(reset.temporaryPassword.length, 12)
    assert.equal(reset.mustChangePassword, true)
  })
})

// ======================================================================= visits use assignments

describe('visits: only employees assigned to the service', () => {
  let s, app, hina, zara, customer
  before(async () => {
    s = await salon()
    app = s.app
    hina = await addEmployee(app, OWNER, { fullName: 'Hina', serviceIds: [s.svc.cut, s.svc.colour] })
    zara = await addEmployee(app, OWNER, { fullName: 'Zara', serviceIds: [s.svc.facial] })
    customer = ok(await app.call(ADMIN, 'customers:create', { fullName: 'Ayesha Khan' })).id
  })
  after(() => app.cleanup())

  test('the Admin list tells the visit form who performs which service', async () => {
    const list = ok(await app.call(ADMIN, 'staff:list', {}))
    assert.deepEqual(list.find((e) => e.id === hina.id).serviceIds.sort(), [s.svc.cut, s.svc.colour].sort())
    assert.deepEqual(list.find((e) => e.id === zara.id).serviceIds, [s.svc.facial])
  })

  test('several services by different employees; each service keeps its own employee; unassigned refused', async () => {
    assert.match(err(await app.call(ADMIN, 'visits:create', { customerId: customer, services: [{ serviceId: s.svc.facial, staffId: hina.id }] })).message, /Hina is not assigned to Facial/)
    const v = ok(await app.call(ADMIN, 'visits:create', {
      customerId: customer,
      services: [{ serviceId: s.svc.cut, staffId: hina.id }, { serviceId: s.svc.facial, staffId: zara.id }, { serviceId: s.svc.colour, staffId: hina.id }]
    }))
    const lines = app.db.prepare('SELECT service_name, staff_id FROM visit_services WHERE visit_id = ? ORDER BY id').all(v.id)
    assert.deepEqual(lines.map((l) => [l.service_name, l.staff_id]), [['Haircut', hina.id], ['Facial', zara.id], ['Colour', hina.id]])
    s.visitId = v.id
  })

  test('corrections: a different employee must be assigned; an unchanged line keeps its employee after assignments change', async () => {
    const visit = ok(await app.call(ADMIN, 'visits:get', { id: s.visitId }))
    const lines = visit.services
    // The owner removes Colour from Hina's services afterwards.
    ok(await app.call(OWNER, 'staff:update', { id: hina.id, fullName: 'Hina', jobRoleId: ok(await app.call(OWNER, 'staff:get', { id: hina.id })).jobRoleId, serviceIds: [s.svc.cut] }))
    const keep = lines.map((l) => ({ lineId: l.id, serviceId: l.serviceId, staffId: l.staffId }))
    // Moving the facial to Hina (not assigned) is refused.
    const moved = keep.map((l) => (l.serviceId === s.svc.facial ? { ...l, staffId: hina.id } : l))
    assert.match(err(await app.call(ADMIN, 'visits:correct', { id: s.visitId, reason: 'wrong stylist', customerId: customer, services: moved })).message, /not assigned to Facial/)
    // Removing the haircut while the Colour line (Hina, no longer assigned) stays unchanged: accepted.
    const fewer = keep.filter((l) => l.serviceId !== s.svc.cut)
    ok(await app.call(ADMIN, 'visits:correct', { id: s.visitId, reason: 'no haircut', customerId: customer, services: fewer }))
    const after_ = app.db.prepare('SELECT service_name, staff_id FROM visit_services WHERE visit_id = ? ORDER BY id').all(s.visitId)
    assert.deepEqual(after_.map((l) => [l.service_name, l.staff_id]), [['Facial', zara.id], ['Colour', hina.id]])
  })

  test('deactivated employees vanish from the lists but history keeps their names', async () => {
    ok(await app.call(OWNER, 'staff:setActive', { id: zara.id, active: false }))
    assert.ok(!ok(await app.call(ADMIN, 'staff:list', {})).some((e) => e.id === zara.id))
    assert.match(err(await app.call(ADMIN, 'visits:create', { customerId: customer, services: [{ serviceId: s.svc.facial, staffId: zara.id }] })).message, /not available/)
    const visit = ok(await app.call(ADMIN, 'visits:get', { id: s.visitId }))
    assert.equal(visit.services.find((l) => l.serviceName === 'Facial').staffName, 'Zara')
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM staff_services WHERE staff_id = ?').get(zara.id).n, 1, 'assignments kept for reactivation')
  })
})

// ======================================================================= the CNIC key

describe('CNIC key: new installation, restart, and protection of the key', () => {
  let s, app
  before(async () => {
    s = await salon()
    app = s.app
  })
  after(() => app.cleanup())

  test('setting up Glamzone creates the CNIC key, sealed with the recovery key; nothing readable is stored', async () => {
    assert.equal(s.setup.cnicKeyState, 'ready')
    assert.equal(ok(await app.call(OWNER, 'staff:cnicStatus', {})).state, 'ready')
    assert.equal(auditRows(app.db, 'cnic.storage_created').length, 1)
    const record = JSON.parse(app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    assert.deepEqual(Object.keys(record).sort(), ['activeKid', 'seals', 'version'])
    assert.equal(record.seals.length, 1)
    assert.deepEqual(Object.keys(record.seals[0]).sort(), ['ct', 'current', 'format', 'id', 'iv', 'kids', 'salt', 'sealedAt', 'tag'])
    assert.deepEqual(record.seals[0].kids, [record.activeKid])
    record.seal = record.seals[0]
    const settings = JSON.stringify(app.db.prepare('SELECT * FROM settings').all())
    const rk = s.recoveryKey.replace(/-/g, '')
    assert.ok(!settings.includes(rk) && !settings.includes(s.recoveryKey), 'recovery key not stored')
    const keyFile = readFileSync(join(app.dir, 'cnic-keys.json'), 'utf8')
    assert.ok(!keyFile.includes(record.seal.ct))
    assert.ok(!keyFile.includes(rk))
  })

  test('after a restart this computer opens the key by itself (no recovery key needed)', async () => {
    const e = await addEmployee(app, OWNER, { fullName: 'Before Restart', cnic: '35202-1111111-1' })
    app.cnicKeys.forgetOpenKeys() // like closing and reopening Glamzone
    assert.equal(ok(await app.call(OWNER, 'staff:cnicStatus', {})).state, 'ready')
    assert.equal(ok(await app.call(OWNER, 'staff:revealCnic', { id: e.id, password: OWNER_PW })).cnic, '35202-1111111-1')
  })

  test('a copied key file is useless on another computer (Windows protection)', async () => {
    const other = await createTestApp({ computer: 'computer-B' })
    copyFileSync(join(app.dir, 'cnic-keys.json'), join(other.dir, 'cnic-keys.json'))
    copyFileSync(app.file, join(other.dir, 'copied.db'))
    // Same database record, other computer: the protected copy cannot be opened.
    const record = app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value
    other.db.prepare("INSERT INTO settings (key, value) VALUES ('cnic_key', ?)").run(record)
    assert.equal(other.cnicKeys.status(other.db).state, 'locked')
    other.cleanup()
  })

  test('a new recovery key reseals the CNIC key: the old key no longer opens it, the new one does', async () => {
    const before_ = JSON.parse(app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    const { recoveryKey: newKey } = ok(await app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW }))
    const after_ = JSON.parse(app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    assert.equal(after_.activeKid, before_.activeKid, 'same CNIC key, so existing CNICs and older backups stay readable')
    assert.equal(after_.seals.length, 1, 'nothing locked, so no earlier seal needs keeping')
    assert.notEqual(after_.seals[0].ct, before_.seals[0].ct)
    // Check both keys against the sealed copy on a computer that has no protected copy.
    const other = await createTestApp({ computer: 'computer-B' })
    other.db.prepare("INSERT INTO settings (key, value) VALUES ('cnic_key', ?)").run(JSON.stringify(after_))
    assert.equal(await other.cnicKeys.unlock(other.db, s.recoveryKey), null, 'old recovery key does not open the new seal')
    assert.deepEqual(await other.cnicKeys.unlock(other.db, newKey), [after_.activeKid], 'new recovery key opens it')
    other.cleanup()
    s.recoveryKey = newKey
  })
})

describe('CNIC key: restoring a backup on another computer', () => {
  let a, b, aEmp, aRecovery
  before(async () => {
    a = await salon({ computer: 'computer-A' })
    aRecovery = a.recoveryKey
    aEmp = await addEmployee(a.app, OWNER, { fullName: 'Hina from A', cnic: '35202-2222222-2' })
    const backup = ok(await a.app.call(OWNER, 'backups:backupNow', {}))
    // Computer B: its own Glamzone (its own owner and CNIC key).
    b = await salon({ computer: 'computer-B' })
    const carried = join(b.app.dir, 'usb')
    mkdirSync(carried)
    for (const f of [backup.file, backup.file.replace('.db', '.json')]) copyFileSync(join(a.app.dir, 'backups', f), join(carried, f))
    b.app.dialogs.file = join(carried, backup.file)
    const p = ok(await b.app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
    ok(await b.app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE', confirmOtherInstallation: true }))
    ok(await b.app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW })) // A's owner account now
  })
  after(() => {
    a.app.cleanup()
    b.app.cleanup()
  })

  test('after the restore CNIC access is locked; masked numbers still show; nothing can be revealed or added', async () => {
    const me = ok(await b.app.call(OWNER, 'auth:me'))
    assert.equal(me.cnicKeyState, 'locked')
    const st = ok(await b.app.call(OWNER, 'staff:cnicStatus', {}))
    assert.equal(st.state, 'locked')
    assert.equal(st.withCnic, 1)
    const emp = ok(await b.app.call(OWNER, 'staff:list', { includeInactive: true })).find((e) => e.fullName === 'Hina from A')
    assert.equal(emp.cnicMasked, '*****-****222-2')
    assert.equal(err(await b.app.call(OWNER, 'staff:revealCnic', { id: emp.id, password: OWNER_PW })).code, 'CNIC_LOCKED')
    assert.equal(err(await b.app.call(OWNER, 'staff:create', { fullName: 'New', cnic: testCnic(), jobRoleId: emp.jobRoleId, serviceIds: emp.serviceIds })).code, 'CNIC_LOCKED')
    // A new recovery key is not made silently while locked: unlock first, or explicitly start a new CNIC key.
    const e = err(await b.app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW }))
    assert.equal(e.code, 'CNIC_LOCKED')
    assert.match(e.message, /I no longer have that recovery key/)
    // Locked CNICs say which recovery key opens them.
    assert.equal(emp.cnicLocked, true)
    assert.equal(st.lockedRecords, 1)
    assert.equal(st.lockedKeyDates.length, 1)
  })

  test('wrong recovery keys are refused and recorded', async () => {
    assert.match(err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: b.recoveryKey })).message, /does not unlock/, "computer B's own (old) key")
    assert.equal(err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: 'not a key' })).code, 'VALIDATION')
    assert.equal(err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH' })).code, 'VALIDATION')
    assert.equal(auditRows(b.app.db, 'cnic.unlock_failed').length, 3)
    assert.equal(ok(await b.app.call(OWNER, 'staff:cnicStatus', {})).state, 'locked')
  })

  test("the owner's recovery key (from computer A) unlocks CNIC access on computer B, and it stays unlocked", async () => {
    assert.equal(ok(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: aRecovery })).state, 'ready')
    const emp = ok(await b.app.call(OWNER, 'staff:list', {})).find((e) => e.fullName === 'Hina from A')
    assert.equal(ok(await b.app.call(OWNER, 'staff:revealCnic', { id: emp.id, password: OWNER_PW })).cnic, '35202-2222222-2')
    // Duplicate detection works with the restored employees.
    assert.equal(err(await b.app.call(OWNER, 'staff:create', { fullName: 'Copy', cnic: '3520222222222', jobRoleId: emp.jobRoleId, serviceIds: emp.serviceIds })).code, 'CONFLICT')
    // New employees can be added again.
    ok(await b.app.call(OWNER, 'staff:create', { fullName: 'New on B', cnic: testCnic(), jobRoleId: emp.jobRoleId, serviceIds: emp.serviceIds }))
    // Remembered on this computer: still unlocked after a restart.
    b.app.cnicKeys.forgetOpenKeys()
    assert.equal(ok(await b.app.call(OWNER, 'staff:cnicStatus', {})).state, 'ready')
    assert.ok(existsSync(join(b.app.dir, 'cnic-keys.json')))
    void aEmp
  })
})

describe('CNIC key: unlock route, owner password recovery and a lost recovery key', () => {
  async function lockedCopy() {
    const a = await salon({ computer: 'computer-A' })
    await addEmployee(a.app, OWNER, { fullName: 'Hina', cnic: '35202-3333333-3' })
    const backup = ok(await a.app.call(OWNER, 'backups:backupNow', {}))
    const b = await salon({ computer: 'computer-B' })
    const carried = join(b.app.dir, 'usb')
    mkdirSync(carried)
    for (const f of [backup.file, backup.file.replace('.db', '.json')]) copyFileSync(join(a.app.dir, 'backups', f), join(carried, f))
    b.app.dialogs.file = join(carried, backup.file)
    const p = ok(await b.app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
    ok(await b.app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE', confirmOtherInstallation: true }))
    ok(await b.app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))
    return { a, b }
  }

  test('five wrong recovery keys block unlocking for a while, even with the right key', async () => {
    const { a, b } = await lockedCopy()
    for (let i = 0; i < 5; i++) await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHH' + 'JKLMNPQRS'[i] })
    assert.equal(auditRows(b.app.db, 'cnic.unlock_failed').length, 5)
    const e = err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: a.recoveryKey }))
    assert.equal(e.code, 'LOCKED')
    assert.match(e.message, /Try again in 15 minutes/)
    assert.equal(ok(await b.app.call(OWNER, 'staff:cnicStatus', {})).state, 'locked')
    a.app.cleanup()
    b.app.cleanup()
  })

  test('the unlock route opens CNIC access with the right recovery key and records it', async () => {
    const { a, b } = await lockedCopy()
    const res = ok(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: a.recoveryKey.toLowerCase().replace(/-/g, ' ') }))
    assert.equal(res.state, 'ready')
    assert.equal(auditRows(b.app.db, 'cnic.unlocked').length, 1)
    assert.ok(!allAuditText(b.app.db).includes(a.recoveryKey))
    assert.equal(err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: a.recoveryKey })).code, 'VALIDATION', 'not locked any more')
    a.app.cleanup()
    b.app.cleanup()
  })

  test('forgotten owner password on the new computer: the recovery key also unlocks CNICs and moves them to the new key', async () => {
    const { a, b } = await lockedCopy()
    const rec = ok(await b.app.call(OTHER, 'auth:recoverOwner', { recoveryKey: a.recoveryKey, newPassword: 'Fresh2026pass' }))
    assert.equal(rec.cnicKeyState, 'ready')
    const emp = ok(await b.app.call(OTHER, 'staff:list', {})).find((e) => e.fullName === 'Hina')
    assert.equal(ok(await b.app.call(OTHER, 'staff:revealCnic', { id: emp.id, password: 'Fresh2026pass' })).cnic, '35202-3333333-3')
    // The sealed copy now answers to the NEW recovery key only.
    const other = await createTestApp({ computer: 'computer-C' })
    other.db.prepare("INSERT INTO settings (key, value) VALUES ('cnic_key', ?)").run(b.app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    assert.equal(await other.cnicKeys.unlock(other.db, a.recoveryKey), null)
    assert.equal((await other.cnicKeys.unlock(other.db, rec.recoveryKey)).length, 1)
    other.cleanup()
    a.app.cleanup()
    b.app.cleanup()
  })

  test('recovery key lost: a NEW CNIC key is started for new entries; nothing is deleted; the earlier CNICs come back with the earlier key', async () => {
    const { a, b } = await lockedCopy()
    const hinaRow = () => b.app.db.prepare("SELECT cnic_cipher, cnic_lookup, cnic_last4 FROM staff WHERE full_name = 'Hina'").get()
    const before_ = hinaRow()
    const recordBefore = JSON.parse(b.app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    // Wrong password: nothing changes.
    assert.equal(err(await b.app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: 'wrong', startNewCnicKey: true })).code, 'VALIDATION')
    // The owner confirms the recovery key is lost: new recovery key + new CNIC key.
    const res = ok(await b.app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW, startNewCnicKey: true }))
    assert.match(res.recoveryKey, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){7}$/)
    const st = ok(await b.app.call(OWNER, 'staff:cnicStatus', {}))
    assert.equal(st.state, 'ready', 'new CNICs can be stored again')
    assert.equal(st.lockedRecords, 1, 'the earlier CNIC is kept, locked')
    assert.deepEqual(hinaRow(), before_, 'the encrypted CNIC is untouched')
    const record = JSON.parse(b.app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    assert.notEqual(record.activeKid, recordBefore.activeKid)
    assert.equal(record.seals.length, 2, 'the earlier seal is kept')
    assert.deepEqual(record.seals[1].kids, [recordBefore.activeKid])
    assert.equal(record.seals[1].current, false)
    assert.equal(JSON.parse(auditRows(b.app.db, 'cnic.new_key_started')[0].details).lockedRecords, 1)
    const hina = ok(await b.app.call(OWNER, 'staff:list', {})).find((e) => e.fullName === 'Hina')
    assert.equal(hina.cnicMissing, false)
    assert.equal(hina.cnicLocked, true)
    assert.equal(hina.cnicMasked, '*****-****333-3')
    assert.match(err(await b.app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW })).message, /recovery key created on/)
    // Not offered when nothing is locked.
    assert.equal(err(await b.app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW, startNewCnicKey: true })).code, 'VALIDATION')

    // Meanwhile someone is added with the same CNIC (cannot be checked while the earlier key is locked).
    const dup = ok(await b.app.call(OWNER, 'staff:create', { fullName: 'Dup', cnic: '35202-3333333-3', jobRoleId: hina.jobRoleId, serviceIds: hina.serviceIds }))
    // The earlier recovery key turns up: the earlier CNIC opens again.
    assert.match(err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: b.recoveryKey })).message, /created on/)
    const un = ok(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: a.recoveryKey }))
    assert.equal(un.lockedRecords, 0)
    assert.equal(ok(await b.app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW })).cnic, '35202-3333333-3')
    assert.equal(JSON.parse(auditRows(b.app.db, 'cnic.unlocked').at(-1).details).unlockedRecords, 1)
    // The duplicate across keys is now reported (by name only) and further duplicates are refused.
    assert.deepEqual(un.duplicates, [['Hina', 'Dup']])
    assert.equal(err(await b.app.call(OWNER, 'staff:create', { fullName: 'Third', cnic: '3520233333333', jobRoleId: hina.jobRoleId, serviceIds: hina.serviceIds })).code, 'CONFLICT')
    ok(await b.app.call(OWNER, 'staff:correctCnic', { id: dup.id, cnic: '35202-3333334-4', password: OWNER_PW }))
    assert.deepEqual(ok(await b.app.call(OWNER, 'staff:cnicStatus', {})).duplicates, [])
    // The next recovery key seals both keys together: one key opens everything, elsewhere too.
    const next = ok(await b.app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW }))
    const merged = JSON.parse(b.app.db.prepare("SELECT value FROM settings WHERE key = 'cnic_key'").get().value)
    assert.equal(merged.seals.length, 1)
    assert.equal(merged.seals[0].kids.length, 2)
    const other = await createTestApp({ computer: 'computer-C' })
    other.db.prepare("INSERT INTO settings (key, value) VALUES ('cnic_key', ?)").run(JSON.stringify(merged))
    assert.equal((await other.cnicKeys.unlock(other.db, next.recoveryKey)).length, 2)
    other.cleanup()
    assert.ok(!allAuditText(b.app.db).includes('3333333'))
    a.app.cleanup()
    b.app.cleanup()
  })
})

// ======================================================================= recovery-key changes and older backups

describe('CNIC key: backups made before a recovery-key change stay recoverable', () => {
  let a, b, backup1, backup2, R1, R2
  async function carry(target, from, backup) {
    const dir = join(target.app.dir, 'usb')
    mkdirSync(dir, { recursive: true })
    for (const f of [backup.file, backup.file.replace('.db', '.json')]) copyFileSync(join(from.app.dir, 'backups', f), join(dir, f))
    return join(dir, backup.file)
  }
  before(async () => {
    a = await salon({ computer: 'computer-A' })
    R1 = a.recoveryKey
    await addEmployee(a.app, OWNER, { fullName: 'Hina', cnic: '35202-6666666-6' })
    backup1 = ok(await a.app.call(OWNER, 'backups:backupNow', {})) // sealed with R1
    R2 = ok(await a.app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW })).recoveryKey
    await addEmployee(a.app, OWNER, { fullName: 'Zara', cnic: '35202-7777777-7' })
    backup2 = ok(await a.app.call(OWNER, 'backups:backupNow', {})) // sealed with R2, same CNIC key
    b = await salon({ computer: 'computer-B' })
    b.app.dialogs.file = await carry(b, a, backup1)
    const p = ok(await b.app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
    ok(await b.app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE', confirmOtherInstallation: true }))
    ok(await b.app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))
  })
  after(() => {
    a.app.cleanup()
    b.app.cleanup()
  })

  test('an older backup on another computer names the recovery key it needs; today’s key alone does not open it', async () => {
    const st = ok(await b.app.call(OWNER, 'staff:cnicStatus', {}))
    assert.equal(st.state, 'locked')
    assert.equal(st.lockedKeyDates.length, 1)
    const e = err(await b.app.call(OWNER, 'staff:unlockCnic', { recoveryKey: R2 }))
    assert.match(e.message, /protected by the recovery key created on .* newer backup/)
  })

  test('unlock with a newer backup + today’s recovery key (the wrong key for that backup is refused)', async () => {
    b.app.dialogs.file = await carry(b, a, backup2)
    assert.match(err(await b.app.call(OWNER, 'staff:unlockCnicFromBackup', { recoveryKey: R1, fromFile: true })).message, /does not open the chosen backup/)
    const res = ok(await b.app.call(OWNER, 'staff:unlockCnicFromBackup', { recoveryKey: R2, fromFile: true }))
    assert.equal(res.chosen, true)
    assert.equal(res.state, 'ready')
    const hina = ok(await b.app.call(OWNER, 'staff:list', {})).find((x) => x.fullName === 'Hina')
    assert.equal(ok(await b.app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW })).cnic, '35202-6666666-6')
    const ev = JSON.parse(auditRows(b.app.db, 'cnic.unlocked').at(-1).details)
    assert.equal(ev.usingBackup, backup2.file)
    assert.ok(!allAuditText(b.app.db).includes(R2) && !allAuditText(b.app.db).includes(R1))
  })

  test('the recovery key in use when the backup was made also opens it directly', async () => {
    const c = await createTestApp({ computer: 'computer-C' })
    const { readSettingFromFile } = await import('../src/main/backup/backupFiles.js')
    c.db.prepare("INSERT INTO settings (key, value) VALUES ('cnic_key', ?)").run(readSettingFromFile(join(a.app.dir, 'backups', backup1.file), 'cnic_key'))
    assert.equal(await c.cnicKeys.unlock(c.db, R2), null)
    assert.equal((await c.cnicKeys.unlock(c.db, R1)).length, 1)
    c.cleanup()
  })

  test('on the computer that made it, an older backup opens by itself', async () => {
    const p = ok(await a.app.call(OWNER, 'backups:prepareRestore', { id: backup1.file, location: 'local' }))
    ok(await a.app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE' }))
    ok(await a.app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))
    assert.equal(ok(await a.app.call(OWNER, 'staff:cnicStatus', {})).state, 'ready')
    const hina = ok(await a.app.call(OWNER, 'staff:list', {})).find((x) => x.fullName === 'Hina')
    assert.equal(ok(await a.app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW })).cnic, '35202-6666666-6')
  })

  test('a backup of a different salon cannot unlock this data', async () => {
    const d = await salon({ computer: 'computer-D' })
    const foreign = ok(await d.app.call(OWNER, 'backups:backupNow', {}))
    const c = await salon({ computer: 'computer-E' })
    c.app.dialogs.file = await carry(c, a, backup1)
    const p = ok(await c.app.call(OWNER, 'backups:prepareRestore', { fromFile: true }))
    ok(await c.app.call(OWNER, 'backups:confirmRestore', { token: p.token, password: OWNER_PW, confirmText: 'RESTORE', confirmOtherInstallation: true }))
    ok(await c.app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))
    c.app.dialogs.file = await carry(c, d, foreign)
    assert.match(err(await c.app.call(OWNER, 'staff:unlockCnicFromBackup', { recoveryKey: d.recoveryKey, fromFile: true })).message, /does not hold the CNIC key/)
    assert.equal(ok(await c.app.call(OWNER, 'staff:cnicStatus', {})).state, 'locked')
    c.app.dialogs.file = null
    assert.equal(ok(await c.app.call(OWNER, 'staff:unlockCnicFromBackup', { recoveryKey: R2, fromFile: true })).chosen, false, 'dialog cancelled')
    d.app.cleanup()
    c.app.cleanup()
  })
})

// ======================================================================= correcting a CNIC

describe('correcting a wrongly entered CNIC', () => {
  let s, app, hina, zara, legacy
  before(async () => {
    s = await salon()
    app = s.app
    hina = await addEmployee(app, OWNER, { fullName: 'Hina', cnic: '35202-8888888-1' })
    zara = await addEmployee(app, OWNER, { fullName: 'Zara', cnic: '35202-8888888-2' })
    // An employee from before CNICs existed (the database refuses NEW employees without one).
    legacy = (await addEmployee(app, OWNER, { fullName: 'Old Timer', cnic: '35202-8888888-3' })).id
    app.db.prepare('UPDATE staff SET cnic_cipher = NULL, cnic_lookup = NULL, cnic_last4 = NULL WHERE id = ?').run(legacy)
  })
  after(() => app.cleanup())

  test('needs the Super Admin password; a wrong password is refused and recorded', async () => {
    assert.match(err(await app.call(OWNER, 'staff:correctCnic', { id: hina.id, cnic: '35202-8888888-9', password: 'wrong' })).message, /password is not correct/)
    assert.equal(auditRows(app.db, 'staff.cnic_correct_failed').length, 1)
    assert.equal(ok(await app.call(OWNER, 'staff:get', { id: hina.id })).cnicMasked, '*****-****888-1', 'unchanged')
    assert.equal(err(await app.call(ADMIN, 'staff:correctCnic', { id: hina.id, cnic: '35202-8888888-9', password: 'Salon2026safe' })).code, 'FORBIDDEN')
  })

  test('format, same number, another employee’s number and a missing CNIC are refused', async () => {
    assert.match(err(await app.call(OWNER, 'staff:correctCnic', { id: hina.id, cnic: '35202-888-9', password: OWNER_PW })).message, /13 digits/)
    assert.match(err(await app.call(OWNER, 'staff:correctCnic', { id: hina.id, cnic: '3520288888881', password: OWNER_PW })).message, /already recorded/)
    assert.equal(err(await app.call(OWNER, 'staff:correctCnic', { id: hina.id, cnic: '35202-8888888-2', password: OWNER_PW })).code, 'CONFLICT')
    assert.match(err(await app.call(OWNER, 'staff:correctCnic', { id: legacy, cnic: '35202-8888888-5', password: OWNER_PW })).message, /Add it with Edit/)
    void zara
  })

  test('the corrected CNIC is stored encrypted and shown; the log says it was corrected, never the numbers', async () => {
    const res = ok(await app.call(OWNER, 'staff:correctCnic', { id: hina.id, cnic: '35202-8888888-9', password: OWNER_PW }))
    assert.equal(res.cnicMasked, '*****-****888-9')
    assert.equal(ok(await app.call(OWNER, 'staff:revealCnic', { id: hina.id, password: OWNER_PW })).cnic, '35202-8888888-9')
    const ev = auditRows(app.db, 'staff.cnic_corrected')
    assert.equal(ev.length, 1)
    assert.deepEqual(JSON.parse(ev[0].details), { fullName: 'Hina' })
    const log = allAuditText(app.db)
    for (const n of ['3520288888881', '3520288888889', '8888888', '888-1', '888-9']) assert.ok(!log.includes(n), n)
    // The old number is free again.
    ok(await app.call(OWNER, 'staff:create', { fullName: 'New', cnic: '35202-8888888-1', jobRoleId: res.jobRoleId, serviceIds: res.serviceIds }))
  })
})

// ======================================================================= assignments from the service side

describe('service assignments: employee form and service form edit the same assignments', () => {
  let s, app, amna, sana, hira
  before(async () => {
    s = await salon()
    app = s.app
    amna = await addEmployee(app, OWNER, { fullName: 'Amna', serviceIds: [s.svc.cut] })
    sana = await addEmployee(app, OWNER, { fullName: 'Sana', serviceIds: [s.svc.cut, s.svc.facial] })
    hira = await addEmployee(app, OWNER, { fullName: 'Hira', serviceIds: [s.svc.facial] })
  })
  after(() => app.cleanup())
  const hair = () => app.db.prepare("SELECT id FROM service_categories WHERE name = 'Hair'").get().id

  test('a new service can be created with its employees; the employee profiles show it', async () => {
    const col = ok(await app.call(OWNER, 'catalog:createService', { name: 'Hair Colouring', categoryId: hair(), price: '5000', staffIds: [amna.id, sana.id, hira.id] }))
    s.colouring = col.id
    for (const e of [amna, sana, hira]) assert.ok(ok(await app.call(OWNER, 'staff:get', { id: e.id })).serviceIds.includes(col.id))
    assert.ok(ok(await app.call(ADMIN, 'staff:list', {})).find((e) => e.id === hira.id).serviceIds.includes(col.id), 'visit form sees it')
    const ev = JSON.parse(auditRows(app.db, 'service.create').at(-1).details)
    assert.deepEqual(ev.employees.sort(), ['Amna', 'Hira', 'Sana'])
    // No staffIds: the service starts with nobody, as before.
    const none = ok(await app.call(OWNER, 'catalog:createService', { name: 'Blow Dry', categoryId: hair(), price: '800' }))
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM staff_services WHERE service_id = ?').get(none.id).n, 0)
  })

  test('changing the service updates the employees, and changing the employee updates the service', async () => {
    const base = { id: s.colouring, name: 'Hair Colouring', categoryId: hair(), price: '5000', isActive: true }
    ok(await app.call(OWNER, 'catalog:updateService', { ...base, staffIds: [amna.id, sana.id] }))
    assert.ok(!ok(await app.call(OWNER, 'staff:get', { id: hira.id })).serviceIds.includes(s.colouring))
    const ev = JSON.parse(auditRows(app.db, 'service.update').at(-1).details)
    assert.deepEqual(ev.employeesRemoved, ['Hira'])
    // From the employee side: Hira gets it back.
    const h = ok(await app.call(OWNER, 'staff:get', { id: hira.id }))
    ok(await app.call(OWNER, 'staff:update', { id: hira.id, fullName: 'Hira', jobRoleId: h.jobRoleId, serviceIds: [...h.serviceIds, s.colouring] }))
    assert.ok(ok(await app.call(OWNER, 'staff:list', {})).filter((e) => e.serviceIds.includes(s.colouring)).map((e) => e.fullName).sort().join() === 'Amna,Hira,Sana')
    // Editing the service without staffIds leaves the assignments alone.
    ok(await app.call(OWNER, 'catalog:updateService', { ...base, price: '5500' }))
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM staff_services WHERE service_id = ?').get(s.colouring).n, 3)
  })

  test('an active employee is never left without services; deactivated employees cannot be newly assigned', async () => {
    const base = { id: s.svc.cut, name: 'Haircut', categoryId: hair(), price: '1500', isActive: true }
    // Amna performs Haircut and Hair Colouring; removing her from both, one at a time:
    ok(await app.call(OWNER, 'catalog:updateService', { id: s.colouring, name: 'Hair Colouring', categoryId: hair(), price: '5500', isActive: true, staffIds: [sana.id, hira.id] }))
    assert.match(err(await app.call(OWNER, 'catalog:updateService', { ...base, staffIds: [sana.id] })).message, /Amna performs no other service/)
    assert.ok(ok(await app.call(OWNER, 'staff:get', { id: amna.id })).serviceIds.includes(s.svc.cut), 'nothing changed')
    ok(await app.call(OWNER, 'staff:setActive', { id: hira.id, active: false }))
    assert.match(err(await app.call(OWNER, 'catalog:updateService', { ...base, staffIds: [amna.id, sana.id, hira.id] })).message, /Hira is deactivated/)
    assert.equal(err(await app.call(OWNER, 'catalog:updateService', { ...base, staffIds: [99999, amna.id] })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'catalog:updateService', { ...base, staffIds: 'all' })).code, 'VALIDATION')
    // A deactivated employee can be removed (even from their last service).
    ok(await app.call(OWNER, 'catalog:updateService', { id: s.svc.facial, name: 'Facial', categoryId: app.db.prepare('SELECT category_id c FROM services WHERE id = ?').get(s.svc.facial).c, price: '3000', isActive: true, staffIds: [sana.id] }))
    assert.equal(err(await app.call(ADMIN, 'catalog:updateService', { ...base, staffIds: [amna.id] })).code, 'FORBIDDEN')
  })
})

// ======================================================================= upgrading an existing installation

describe('upgrading an existing installation (schema 10 → 11)', () => {
  let app
  before(async () => {
    app = await createTestApp({
      legacy: {
        upTo: 10,
        seed(db) {
          // What a salon had before this update: staff with free-text designations, services, a visit.
          const owner = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Nazar Abbasi', 'x', 'super_admin')").run().lastInsertRowid
          db.prepare("INSERT INTO staff (full_name, designation, phone) VALUES ('Hina', 'Senior Stylist', '0321 1')").run()
          db.prepare("INSERT INTO staff (full_name, designation) VALUES ('Zara', 'senior stylist')").run()
          db.prepare("INSERT INTO staff (full_name) VALUES ('Sana')").run()
          db.prepare("INSERT INTO staff (full_name, designation, is_active) VALUES ('Left Salon', 'Beautician', 0)").run()
          const cat = db.prepare("INSERT INTO service_categories (name) VALUES ('Hair')").run().lastInsertRowid
          const off = db.prepare("INSERT INTO service_categories (name, is_active) VALUES ('Old', 0)").run().lastInsertRowid
          db.prepare("INSERT INTO services (category_id, name, price_minor) VALUES (?, 'Haircut', 150000)").run(cat)
          db.prepare("INSERT INTO services (category_id, name, price_minor) VALUES (?, 'Colour', 450000)").run(cat)
          db.prepare("INSERT INTO services (category_id, name, price_minor, is_active) VALUES (?, 'Retired', 100, 0)").run(cat)
          db.prepare("INSERT INTO services (category_id, name, price_minor) VALUES (?, 'In old category', 100)").run(off)
          const cust = db.prepare("INSERT INTO customers (full_name, name_key) VALUES ('Ayesha', 'ayesha')").run().lastInsertRowid
          const v = db.prepare("INSERT INTO visits (customer_id, visit_at, created_by) VALUES (?, '2026-11-01T10:00:00.000Z', ?)").run(cust, owner).lastInsertRowid
          db.prepare("INSERT INTO visit_services (visit_id, service_id, staff_id, service_name) VALUES (?, 1, 4, 'Haircut')").run(v)
        }
      }
    })
  })
  after(() => app.cleanup())

  test('designations become job roles; existing active employees get every active service; history untouched', () => {
    const db = app.db
    assert.deepEqual(db.prepare('SELECT name FROM job_roles ORDER BY id').all().map((r) => r.name), ['Senior Stylist', 'Beautician'])
    const staff = db.prepare('SELECT s.full_name, r.name AS role, s.cnic_cipher FROM staff s LEFT JOIN job_roles r ON r.id = s.job_role_id ORDER BY s.id').all()
    assert.deepEqual(staff.map((x) => [x.full_name, x.role]), [['Hina', 'Senior Stylist'], ['Zara', 'Senior Stylist'], ['Sana', null], ['Left Salon', 'Beautician']])
    assert.ok(staff.every((x) => x.cnic_cipher === null), 'existing employees: CNIC missing until added')
    const assigned = db.prepare('SELECT st.full_name, sv.name FROM staff_services ss JOIN staff st ON st.id = ss.staff_id JOIN services sv ON sv.id = ss.service_id ORDER BY st.id, sv.id').all()
    assert.deepEqual(assigned.map((r) => `${r.full_name}:${r.name}`), ['Hina:Haircut', 'Hina:Colour', 'Zara:Haircut', 'Zara:Colour', 'Sana:Haircut', 'Sana:Colour'])
    assert.deepEqual({ ...db.prepare('SELECT service_name, staff_id FROM visit_services').get() }, { service_name: 'Haircut', staff_id: 4 }, 'past visit (by an inactive employee) unchanged')
    assert.equal(db.prepare("SELECT designation FROM staff WHERE full_name = 'Zara'").get().designation, 'senior stylist', 'old text kept')
    assert.equal(db.pragma('foreign_key_check').length, 0)
    assert.ok(existsSync(join(app.dir, 'backups')), 'a pre-upgrade backup was taken')
  })

  test('the owner is asked for a new recovery key; until then CNICs cannot be stored', async () => {
    // Give the legacy owner a real password so they can sign in.
    const { hashPassword } = await import('../src/main/security/password.js')
    app.db.prepare("UPDATE users SET password_hash = ? WHERE username = 'owner'").run(await hashPassword(OWNER_PW))
    const session = ok(await app.call(OWNER, 'auth:login', { username: 'owner', password: OWNER_PW }))
    assert.equal(session.cnicKeyState, 'setup-needed')
    const sana = ok(await app.call(OWNER, 'staff:list', {})).find((e) => e.fullName === 'Sana')
    assert.equal(sana.cnicMissing, true)
    assert.equal(sana.jobRoleMissing, true)
    const role = ok(await app.call(OWNER, 'jobRoles:list', {}))[0]
    assert.equal(err(await app.call(OWNER, 'staff:create', { fullName: 'New', cnic: testCnic(), jobRoleId: role.id, serviceIds: sana.serviceIds })).code, 'CNIC_SETUP')
    // Existing employees can still be edited without a CNIC (e.g. narrowing services).
    ok(await app.call(OWNER, 'staff:update', { id: sana.id, fullName: 'Sana', jobRoleId: role.id, serviceIds: [sana.serviceIds[0]] }))

    const { recoveryKey } = ok(await app.call(OWNER, 'auth:regenerateRecoveryKey', { currentPassword: OWNER_PW }))
    assert.match(recoveryKey, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){7}$/)
    assert.equal(ok(await app.call(OWNER, 'auth:me')).cnicKeyState, 'ready')
    assert.equal(auditRows(app.db, 'cnic.storage_created').length, 1)
    ok(await app.call(OWNER, 'staff:update', { id: sana.id, fullName: 'Sana', jobRoleId: role.id, serviceIds: [sana.serviceIds[0]], cnic: '35202-4444444-4' }))
    assert.equal(ok(await app.call(OWNER, 'staff:get', { id: sana.id })).cnicMissing, false)
  })
})

// ======================================================================= Activity Log

describe('Activity Log descriptions', () => {
  test('staff, job-role and CNIC events read as plain English, and never contain a CNIC', async () => {
    const s = await salon()
    const app = s.app
    const e = await addEmployee(app, OWNER, { fullName: 'Hina', cnic: '35202-5555555-5' })
    ok(await app.call(OWNER, 'staff:revealCnic', { id: e.id, password: OWNER_PW }))
    ok(await app.call(OWNER, 'staff:setActive', { id: e.id, active: false }))
    const list = ok(await app.call(OWNER, 'activity:list', { group: 'accounts' }))
    const titles = list.rows.map((r) => r.title)
    for (const t of ['Added employee', 'Viewed an employee’s CNIC', 'Deactivated employee', 'Added job role']) assert.ok(titles.includes(t), t)
    // Corrections and the service side of assignments read as plain English too.
    ok(await app.call(OWNER, 'staff:setActive', { id: e.id, active: true }))
    ok(await app.call(OWNER, 'staff:correctCnic', { id: e.id, cnic: '35202-5555555-6', password: OWNER_PW }))
    const col = ok(await app.call(OWNER, 'catalog:createService', { name: 'Henna', categoryId: app.db.prepare("SELECT id FROM service_categories WHERE name = 'Skin'").get().id, price: '900' }))
    ok(await app.call(OWNER, 'catalog:updateService', { id: col.id, name: 'Henna', categoryId: col.categoryId, price: '900', isActive: true, staffIds: [e.id] }))
    const all = ok(await app.call(OWNER, 'activity:list', {})).rows
    assert.ok(all.some((r) => r.title === 'Corrected an employee’s CNIC'))
    assert.ok(all.some((r) => r.title === 'Updated service' && /Employees added: Hina/.test(r.summary ?? '')), 'service side of an assignment')
    assert.ok(!JSON.stringify(all).includes('5555555'))
    assert.ok(!JSON.stringify(list).includes('5555555'))
    const csv = ok(await app.call(OWNER, 'activity:exportCsv', {}))
    assert.ok(!JSON.stringify(csv).includes('5555555'))
    assert.ok(!app.savedFiles.map((f) => f.content).join('').includes('5555555'))
    app.cleanup()
  })
})
