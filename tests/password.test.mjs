import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hashPassword, verifyPassword, assertPasswordPolicy } from '../src/main/security/password.js'

test('hashes are salted scrypt and never contain the password', async () => {
  const a = await hashPassword('Salon2026!')
  const b = await hashPassword('Salon2026!')
  assert.match(a, /^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/)
  assert.notEqual(a, b, 'same password must produce different hashes (random salt)')
  assert.ok(!a.includes('Salon2026'))
})

test('verifyPassword accepts only the right password', async () => {
  const h = await hashPassword('Salon2026!')
  assert.equal(await verifyPassword('Salon2026!', h), true)
  assert.equal(await verifyPassword('salon2026!', h), false)
  assert.equal(await verifyPassword('Salon2026! ', h), false)
  assert.equal(await verifyPassword('', h), false)
})

test('verifyPassword fails safely on malformed or foreign hashes', async () => {
  for (const bad of ['', 'plaintext', 'scrypt$1$2$3', 'bcrypt$2b$10$abc', null, undefined]) {
    assert.equal(await verifyPassword('x', bad), false)
  }
  const h = await hashPassword('Salon2026!')
  assert.equal(await verifyPassword('Salon2026!', h.replace('scrypt$32768', 'scrypt$999999999')), false)
})

test('unicode passwords are normalised consistently', async () => {
  const composed = 'Cafépass1'
  const decomposed = 'Cafépass1'
  assert.equal(await verifyPassword(decomposed, await hashPassword(composed)), true)
})

test('password policy', () => {
  for (const weak of ['short1', 'abcdefgh', '12345678', '11111111', 'a'.repeat(129) + '1']) {
    assert.throws(() => assertPasswordPolicy(weak), { code: 'VALIDATION' }, weak)
  }
  assert.throws(() => assertPasswordPolicy('owner2026x', { username: 'owner' }), /username/)
  assert.doesNotThrow(() => assertPasswordPolicy('Glamzone2026'))
})
