import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseMoney,
  formatMoney,
  parseQuantity,
  formatQuantity,
  lineTotal,
  taxFor
} from '../src/main/lib/decimal.js'

test('parseMoney converts rupees to paisa exactly', () => {
  assert.equal(parseMoney('1,250.50'), 125050)
  assert.equal(parseMoney('19.99'), 1999)
  assert.equal(parseMoney('0.1'), 10)
  assert.equal(parseMoney('  500 '), 50000)
  assert.equal(parseMoney(0.29), 29) // a float that is 0.28999... in binary
  assert.equal(parseMoney('.5'), 50)
})

test('parseMoney rejects invalid input', () => {
  for (const bad of ['', 'abc', '1.234', '1..2', '-5', null, undefined, '1e5', 'Rs 100']) {
    assert.throws(() => parseMoney(bad), { code: 'VALIDATION' }, `should reject ${bad}`)
  }
  assert.equal(parseMoney('-5', { allowNegative: true }), -500)
})

test('formatMoney', () => {
  assert.equal(formatMoney(125050), 'Rs 1,250.50')
  assert.equal(formatMoney(5), 'Rs 0.05')
  assert.equal(formatMoney(0), 'Rs 0.00')
  assert.equal(formatMoney(-150000), 'Rs -1,500.00')
})

test('quantities support up to 3 decimals', () => {
  assert.equal(parseQuantity('2.5'), 2500)
  assert.equal(parseQuantity('250'), 250000)
  assert.equal(parseQuantity('0.125'), 125)
  assert.throws(() => parseQuantity('0.1255'))
  assert.equal(formatQuantity(2500), '2.5')
  assert.equal(formatQuantity(250000), '250')
})

test('lineTotal and taxFor round half-up to the paisa', () => {
  assert.equal(lineTotal(1999, 3000), 5997) // 3 x Rs 19.99
  assert.equal(lineTotal(1000, 333), 333) // 0.333 x Rs 10.00 = 3.33
  assert.equal(lineTotal(1, 500), 1) // 0.5 paisa rounds up
  assert.equal(taxFor(100000, 1600), 16000) // 16% of Rs 1000
  assert.equal(taxFor(333, 1600), 53) // 53.28 -> 53
})
