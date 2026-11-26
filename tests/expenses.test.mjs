/**
 * Expenses: owner-only, categories (no inventory purchases), edits with a permanent
 * before/after history and reason, soft delete with reason.
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createTestApp, ok, createAdminAccount, addEmployee } from './helpers.mjs'
import { setupOwnerCall } from './helpers.mjs'
import { localDate, addDays } from '../src/main/lib/localTime.js'

const OWNER = 1
const ADMIN = 2
const err = (res) => {
  assert.equal(res.ok, false, 'expected an error')
  return res.error
}

describe('expenses', () => {
  let app
  const ids = {}
  before(async () => {
    app = await createTestApp()
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    await createAdminAccount(app, OWNER, { username: 'frontdesk', displayName: 'Front Desk', password: 'Temp2026pass' })
    ok(await app.call(ADMIN, 'auth:login', { username: 'frontdesk', password: 'Temp2026pass' }))
    ok(await app.call(ADMIN, 'auth:changePassword', { currentPassword: 'Temp2026pass', newPassword: 'Salon2026safe' }))
    const hair = ok(await app.call(OWNER, 'catalog:createCategory', { name: 'Hair' })).id
    ok(await app.call(OWNER, 'catalog:createService', { name: 'Haircut', categoryId: hair, price: '1500' }))
    ids.hina = (await addEmployee(app, OWNER, { fullName: 'Hina' })).id
  })
  after(() => app.cleanup())

  const cat = (name) => app.db.prepare('SELECT id FROM expense_categories WHERE name = ?').get(name).id

  test('default categories exist; inventory purchase categories are refused', async () => {
    const cats = ok(await app.call(OWNER, 'expenses:listCategories', {})).map((c) => c.name)
    for (const n of ['Rent', 'Salaries & wages', 'Electricity', 'Maintenance & repairs', 'Miscellaneous']) assert.ok(cats.includes(n), n)
    for (const name of ['Inventory purchases', 'Stock', 'Product purchase']) {
      assert.match(err(await app.call(OWNER, 'expenses:createCategory', { name })).message, /Receive stock/, name)
    }
    const c = ok(await app.call(OWNER, 'expenses:createCategory', { name: 'Cleaning supplies' }))
    assert.equal(c.isActive, true)
    assert.equal(err(await app.call(OWNER, 'expenses:createCategory', { name: 'cleaning SUPPLIES' })).code, 'CONFLICT')
    assert.match(err(await app.call(OWNER, 'expenses:updateCategory', { id: c.id, name: 'Stock top-up', isActive: true })).message, /Receive stock/)
    const off = ok(await app.call(OWNER, 'expenses:updateCategory', { id: c.id, name: 'Cleaning', isActive: false }))
    assert.equal(off.isActive, false)
    assert.ok(!ok(await app.call(OWNER, 'expenses:listCategories', {})).some((x) => x.id === c.id))
    ids.inactiveCat = c.id
  })

  test('create an expense with optional details; validation', async () => {
    const today = localDate()
    const e = ok(await app.call(OWNER, 'expenses:create', {
      categoryId: cat('Salaries & wages'), amount: '35000', date: today, description: 'November salary',
      paymentMethod: 'bank', payee: 'Hina', reference: 'TRX-9', staffId: ids.hina
    }))
    assert.equal(e.amountMinor, 3500000)
    assert.equal(e.staffName, 'Hina')
    assert.equal(e.history.length, 1)
    assert.equal(e.history[0].action, 'create')
    ids.salary = e.id

    const base = { categoryId: cat('Rent'), amount: '60000', date: today, description: 'Shop rent' }
    assert.match(err(await app.call(OWNER, 'expenses:create', { ...base, date: addDays(today, 1) })).message, /future/)
    assert.match(err(await app.call(OWNER, 'expenses:create', { ...base, date: '2026-02-30' })).message, /not valid/)
    assert.match(err(await app.call(OWNER, 'expenses:create', { ...base, amount: '0' })).message, /more than zero/)
    assert.equal(err(await app.call(OWNER, 'expenses:create', { ...base, description: ' ' })).code, 'VALIDATION')
    assert.equal(err(await app.call(OWNER, 'expenses:create', { ...base, paymentMethod: 'cheque' })).code, 'VALIDATION')
    assert.match(err(await app.call(OWNER, 'expenses:create', { ...base, categoryId: ids.inactiveCat })).message, /inactive/)
    assert.equal(err(await app.call(OWNER, 'expenses:create', { ...base, createdBy: 2 })).code, 'VALIDATION')
    ids.rent = ok(await app.call(OWNER, 'expenses:create', { ...base, date: addDays(today, -40) })).id
  })

  test('editing requires a reason and keeps previous values, new values, user and time', async () => {
    const cur = ok(await app.call(OWNER, 'expenses:get', { id: ids.salary }))
    const payload = {
      id: ids.salary, categoryId: cur.categoryId, amount: '36000', date: cur.date, description: cur.description,
      paymentMethod: cur.paymentMethod, payee: cur.payee, reference: cur.reference, staffId: cur.staffId
    }
    assert.equal(err(await app.call(OWNER, 'expenses:update', payload)).code, 'VALIDATION', 'reason required')
    assert.match(err(await app.call(OWNER, 'expenses:update', { ...payload, amount: '35000', reason: 'x' })).message, /Nothing has changed/)
    const e = ok(await app.call(OWNER, 'expenses:update', { ...payload, reason: 'Included overtime' }))
    assert.equal(e.amountMinor, 3600000)
    assert.equal(e.editCount, 1)
    const h = e.history[1]
    assert.equal(h.action, 'edit')
    assert.equal(h.reason, 'Included overtime')
    assert.equal(h.by, 'Owner')
    assert.equal(h.before.amountMinor, 3500000)
    assert.equal(h.after.amountMinor, 3600000)
    assert.equal(h.before.staff, 'Hina')
    assert.ok(h.at)
    const a = app.db.prepare("SELECT details FROM audit_log WHERE action = 'expense.update'").get()
    assert.deepEqual(JSON.parse(a.details), { reason: 'Included overtime', before: { amount_minor: 3500000 }, after: { amount_minor: 3600000 } })
  })

  test('deleting needs a reason, keeps the record, and blocks further edits', async () => {
    assert.equal(err(await app.call(OWNER, 'expenses:delete', { id: ids.rent })).code, 'VALIDATION')
    const e = ok(await app.call(OWNER, 'expenses:delete', { id: ids.rent, reason: 'Entered twice' }))
    assert.equal(e.isDeleted, true)
    assert.equal(e.deleteReason, 'Entered twice')
    assert.equal(e.history.at(-1).action, 'delete')
    assert.equal(err(await app.call(OWNER, 'expenses:delete', { id: ids.rent, reason: 'x' })).code, 'CONFLICT')
    assert.equal(err(await app.call(OWNER, 'expenses:update', { id: ids.rent, reason: 'x', categoryId: cat('Rent'), amount: '1', date: localDate(), description: 'x' })).code, 'CONFLICT')
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM expenses WHERE id = ?').get(ids.rent).n, 1, 'never physically removed')
  })

  test('list filters: period, category, search, deleted; totals exclude deleted', async () => {
    const all = ok(await app.call(OWNER, 'expenses:list', {}))
    assert.equal(all.count, 1)
    assert.equal(all.amountMinor, 3600000)
    const withDeleted = ok(await app.call(OWNER, 'expenses:list', { includeDeleted: true }))
    assert.equal(withDeleted.count, 2)
    assert.equal(withDeleted.amountMinor, 3600000)
    const today = localDate()
    assert.equal(ok(await app.call(OWNER, 'expenses:list', { from: addDays(today, -1), to: today })).count, 1)
    assert.equal(ok(await app.call(OWNER, 'expenses:list', { categoryId: cat('Rent') })).count, 0)
    assert.equal(ok(await app.call(OWNER, 'expenses:list', { query: 'overtime' })).count, 0)
    assert.equal(ok(await app.call(OWNER, 'expenses:list', { query: 'TRX' })).count, 1)
  })

  test('Admin has no access to any expense route', async () => {
    for (const [ch, p] of [
      ['expenses:listCategories', {}], ['expenses:createCategory', { name: 'x' }], ['expenses:updateCategory', { id: 1, name: 'x', isActive: true }],
      ['expenses:list', {}], ['expenses:get', { id: ids.salary }], ['expenses:create', {}], ['expenses:update', { id: ids.salary }],
      ['expenses:delete', { id: ids.salary, reason: 'x' }]
    ]) {
      assert.equal(err(await app.call(ADMIN, ch, p)).code, 'FORBIDDEN', ch)
    }
  })
})
