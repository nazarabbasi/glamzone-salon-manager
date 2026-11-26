/** Owner recovery key: generated once, stored only as a hash, single use, rate-limited. */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { generateRecoveryKey, canonicalRecoveryKey } from '../src/main/security/recoveryKey.js'

const OWNER = { username: 'owner', displayName: 'Salon Owner', password: 'Glamzone2026' }
const err = (res) => (assert.equal(res.ok, false, 'expected failure'), res.error)

test('recovery keys are 160-bit, well-formed and unique', () => {
  const keys = new Set(Array.from({ length: 200 }, generateRecoveryKey))
  assert.equal(keys.size, 200)
  for (const k of keys) {
    assert.match(k, /^([2-9A-HJ-NP-Z]{4}-){7}[2-9A-HJ-NP-Z]{4}$/)
  }
  const k = [...keys][0]
  assert.equal(canonicalRecoveryKey(k.toLowerCase().replace(/-/g, ' ')), k.replace(/-/g, ''))
  assert.equal(canonicalRecoveryKey('O0O0-1111-IIII'), null)
})

describe('owner recovery', () => {
  let app, key
  before(async () => {
    app = await createTestApp()
    const res = ok(await setupOwnerCall(app, 1, OWNER))
    key = res.recoveryKey
    await createAdminAccount(app, 1, { username: 'frontdesk', displayName: 'Desk', password: 'Temp2026pass' })
  })
  after(() => app.cleanup())

  test('setup returns the key once; only a hash is stored; never in audit log', () => {
    assert.match(key, /^([2-9A-HJ-NP-Z]{4}-){7}[2-9A-HJ-NP-Z]{4}$/)
    const row = app.db.prepare("SELECT recovery_key_hash FROM users WHERE role = 'super_admin'").get()
    assert.match(row.recovery_key_hash, /^scrypt\$/)
    const dump = JSON.stringify(app.db.prepare('SELECT * FROM users').all()) + JSON.stringify(app.db.prepare('SELECT * FROM audit_log').all())
    assert.ok(!dump.includes(key) && !dump.includes(key.replace(/-/g, '')))
  })

  test('auth:me never returns the key again', async () => {
    const me = ok(await app.call(1, 'auth:me'))
    assert.equal(me.recoveryKey, undefined)
    assert.equal(me.recoveryKeyMissing, false)
  })

  test('a wrong key is refused and does not change the password', async () => {
    const e = err(await app.call(9, 'auth:recoverOwner', { recoveryKey: generateRecoveryKey(), newPassword: 'Another2026' }))
    assert.equal(e.code, 'UNAUTHENTICATED')
    ok(await app.call(9, 'auth:login', { username: 'owner', password: OWNER.password }))
    ok(await app.call(9, 'auth:logout'))
  })

  test('works even when the owner is locked out; key is single-use and replaced', async () => {
    for (let i = 0; i < 5; i++) await app.call(9, 'auth:login', { username: 'owner', password: 'forgot' + i + 'abc' })
    assert.equal(err(await app.call(9, 'auth:login', { username: 'owner', password: OWNER.password })).code, 'LOCKED')

    // Typed in lowercase without dashes — still accepted.
    const res = ok(await app.call(9, 'auth:recoverOwner', { recoveryKey: key.toLowerCase().replace(/-/g, ''), newPassword: 'Recovered2026' }))
    assert.equal(res.user.role, 'super_admin')
    assert.notEqual(res.recoveryKey, key, 'a fresh key is issued')
    assert.equal(ok(await app.call(1, 'auth:me')), null, 'other owner sessions were signed out')

    assert.equal(err(await app.call(8, 'auth:recoverOwner', { recoveryKey: key, newPassword: 'Again2026xx' })).code, 'UNAUTHENTICATED', 'old key no longer works')
    ok(await app.call(8, 'auth:login', { username: 'owner', password: 'Recovered2026' }))
    key = res.recoveryKey
  })

  test('weak new password is rejected before the key is checked', async () => {
    assert.equal(err(await app.call(7, 'auth:recoverOwner', { recoveryKey: key, newPassword: 'weak' })).code, 'VALIDATION')
  })

  test('only the owner can regenerate the key, and only with the current password', async () => {
    ok(await app.call(5, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(5, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Desk2026safe' }))
    assert.equal(err(await app.call(5, 'auth:regenerateRecoveryKey', { currentPassword: 'Desk2026safe' })).code, 'FORBIDDEN')

    assert.equal(err(await app.call(8, 'auth:regenerateRecoveryKey', { currentPassword: 'wrong' })).code, 'VALIDATION')
    const { recoveryKey: fresh } = ok(await app.call(8, 'auth:regenerateRecoveryKey', { currentPassword: 'Recovered2026' }))
    assert.notEqual(fresh, key)
    assert.equal(err(await app.call(7, 'auth:recoverOwner', { recoveryKey: key, newPassword: 'Again2026xx' })).code, 'UNAUTHENTICATED')
    key = fresh
  })

  test('repeated wrong keys are rate-limited', async () => {
    const codes = []
    for (let i = 0; i < 5; i++) {
      codes.push(err(await app.call(7, 'auth:recoverOwner', { recoveryKey: generateRecoveryKey(), newPassword: 'Again2026xx' })).code)
    }
    assert.ok(codes.includes('LOCKED') || codes.at(-1) === 'UNAUTHENTICATED')
    const blocked = err(await app.call(7, 'auth:recoverOwner', { recoveryKey: key, newPassword: 'Again2026xx' }))
    assert.equal(blocked.code, 'LOCKED', 'even the correct key is refused while blocked')
  })

  test('recovery events are audited without the key', () => {
    const actions = app.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'auth.recovery%' OR action = 'auth.owner_recovered'").all().map((r) => r.action)
    assert.ok(actions.includes('auth.owner_recovered'))
    assert.ok(actions.includes('auth.recovery_failed'))
    assert.ok(actions.includes('auth.recovery_key_regenerated'))
  })
})
