/**
 * Configurable idle timeout: owner-only setting (10 / 15 / 30 / 60 minutes, default 30), stored
 * in the database, enforced by the backend on every request, applied immediately, and never
 * extended by background checks — only by real requests or reported user activity.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { openDatabase, closeDatabase } from '../src/main/db/database.js'
import { idleTimeoutMs } from '../src/main/services/settings.js'

const OWNER = 1
const ADMIN = 2
const MIN = 60_000
const err = (res) => (assert.equal(res.ok, false, `expected failure, got ${JSON.stringify(res).slice(0, 200)}`), res.error)

describe('idle timeout', () => {
  let app
  const adminLogin = async () => ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Salon2026safe' }))
  const ownerLogin = async () => ok(await app.call(OWNER, 'auth:login', { username: 'owner', password: 'Glamzone2026' }))
  const adminWorks = async () => (await app.call(ADMIN, 'customers:search', {})).ok
  const setTimeoutMinutes = async (m) => ok(await app.call(OWNER, 'settings:update', { idleTimeoutMinutes: m }))

  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
  })
  after(() => app.cleanup())

  test('default is 30 minutes, stored in the settings table', async () => {
    assert.equal(JSON.parse(app.db.prepare("SELECT value FROM settings WHERE key = 'idle_timeout_minutes'").get().value), 30)
    assert.equal(ok(await app.call(OWNER, 'settings:get')).idleTimeoutMinutes, 30)
    assert.equal(ok(await app.call(ADMIN, 'auth:sessionStatus')).timeoutMs, 30 * MIN)
    assert.equal(ok(await app.call(ADMIN, 'auth:sessionStatus')).timeoutMinutes, 30)
  })

  test('only the owner can change it, and only to 10, 15, 30 or 60 minutes', async () => {
    for (const bad of [20, '10', 0, 5, 120, null, true]) {
      assert.equal(err(await app.call(OWNER, 'settings:update', { idleTimeoutMinutes: bad })).code, 'VALIDATION', String(bad))
    }
    assert.equal(err(await app.call(ADMIN, 'settings:update', { idleTimeoutMinutes: 60 })).code, 'FORBIDDEN')
    assert.equal(err(await app.call(ADMIN, 'settings:get')).code, 'FORBIDDEN')
    for (const m of [10, 15, 60, 30]) assert.equal((await setTimeoutMinutes(m)).idleTimeoutMinutes, m)
    const changes = app.db.prepare("SELECT details FROM audit_log WHERE action = 'settings.update'").all().map((r) => JSON.parse(r.details).idleTimeoutMinutes)
    assert.deepEqual(changes, [{ from: 30, to: 10 }, { from: 10, to: 15 }, { from: 15, to: 60 }, { from: 60, to: 30 }])
  })

  test('with 10 minutes: work keeps the session alive; 10 idle minutes end it, and the backend refuses everything', async () => {
    await setTimeoutMinutes(10)
    app.clock.advance(9 * MIN)
    assert.ok(await adminWorks(), 'after 9 minutes')
    app.clock.advance(9 * MIN)
    assert.ok(await adminWorks(), '9 minutes after the last request')
    app.clock.advance(10 * MIN + 1000)
    const e = err(await app.call(ADMIN, 'customers:search', {}))
    assert.equal(e.code, 'UNAUTHENTICATED')
    assert.match(e.message, /session expired/)
    for (const ch of ['visits:list', 'inventory:listProducts', 'checkout:openBills', 'auth:activity']) {
      assert.equal(err(await app.call(ADMIN, ch, {})).code, 'UNAUTHENTICATED', ch)
    }
    const expiries = app.db.prepare("SELECT username FROM audit_log WHERE action = 'auth.session_expired'").all().map((r) => r.username)
    assert.ok(expiries.includes('frontdesk'), 'automatic sign-out recorded')
    assert.equal(ok(await app.call(ADMIN, 'auth:me')), null)
  })

  test('background checks never extend the session; reported activity does', async () => {
    await adminLogin()
    for (let i = 0; i < 11; i++) {
      app.clock.advance(MIN)
      await app.call(ADMIN, 'auth:sessionStatus')
      await app.call(ADMIN, 'auth:me')
      await app.call(ADMIN, 'inventory:summary')
      await app.call(ADMIN, 'dashboard:summary', { dayStart: new Date().toISOString(), dayEnd: new Date().toISOString() })
    }
    assert.equal(await adminWorks(), false, 'polling every minute for 11 minutes did not keep it alive')

    await adminLogin()
    app.clock.advance(4 * MIN)
    const st = ok(await app.call(ADMIN, 'auth:sessionStatus'))
    assert.deepEqual([st.signedIn, st.timeoutMs], [true, 10 * MIN])
    assert.ok(Math.abs(st.remainingMs - 6 * MIN) < 2000, `about 6 minutes left (${st.remainingMs} ms)`)
    ok(await app.call(ADMIN, 'auth:activity')) // the status check itself did not count as activity
    for (let i = 0; i < 3; i++) {
      app.clock.advance(8 * MIN)
      ok(await app.call(ADMIN, 'auth:activity')) // mouse / keyboard / touch reported by the window
    }
    assert.ok(await adminWorks(), '24 minutes of activity reports kept it alive')
  })

  test('a new value applies immediately to people already signed in', async () => {
    await ownerLogin() // the owner's own session also timed out while the clock moved on
    await setTimeoutMinutes(30)
    await adminLogin()
    app.clock.advance(12 * MIN)
    await ownerLogin()
    const left = ok(await app.call(ADMIN, 'auth:sessionStatus')).remainingMs
    assert.ok(Math.abs(left - 18 * MIN) < 2000, `about 18 minutes left (${left} ms)`) // real time also passes during the test
    await setTimeoutMinutes(10) // the Admin has been idle 12 minutes
    assert.equal(await adminWorks(), false)
  })

  test('the setting survives a restart (it lives in the database)', async () => {
    await ownerLogin()
    await setTimeoutMinutes(15)
    closeDatabase(app.db)
    const reopened = await openDatabase(app.file)
    app.db = reopened.db // cleanup() closes this one
    assert.equal(idleTimeoutMs(reopened.db), 15 * MIN)
    // A damaged value can never disable the timeout: it falls back to 30 minutes.
    reopened.db.prepare("UPDATE settings SET value = '0' WHERE key = 'idle_timeout_minutes'").run()
    assert.equal(idleTimeoutMs(reopened.db), 30 * MIN)
  })
})
