/**
 * Phase 4 routes: staff profiles, customers, service catalogue, visits, dashboard counters.
 *
 * Financial fields (prices, bill totals, amounts billed) are included ONLY when the
 * signed-in user holds finance.view. Admin responses never contain them.
 */
import { fields, id as validId } from '../../lib/validate.js'
import { AppError, validationError } from '../../lib/errors.js'
import { hasPermission, P } from '../../security/permissions.js'
import {
  searchCustomers,
  getCustomer,
  findDuplicates,
  createCustomer,
  updateCustomer,
  deleteCustomer
} from '../../services/customers.js'
import {
  listCategories,
  createCategory,
  updateCategory,
  listServices,
  servicePriceList,
  createService,
  updateService
} from '../../services/catalog.js'
import { customerHistory } from '../../services/customerHistory.js'
import { createVisit, listVisits, getVisit, cancelVisit, operationalSummary } from '../../services/visits.js'
import { correctVisit, correctionEligibility, listCorrections } from '../../services/visitCorrections.js'
import { openBillCount } from '../../services/payments.js'
import { myDay } from '../../services/myDay.js'
import { canSeeCustomerPhones, isMaskedPhone } from '../../security/customerPrivacy.js'

const canSeeMoney = (user) => hasPermission(user.role, P.FINANCE_VIEW)
const canManage = (user, perm) => hasPermission(user.role, perm)

/** Visit + correction history + whether this user may correct it (and why not). */
function visitWithHistory(db, user, visitId) {
  const withFinancials = canSeeMoney(user)
  const visit = getVisit(db, visitId, { withFinancials })
  const row = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId)
  const elig = correctionEligibility(db, user, row)
  return {
    ...visit,
    corrections: listCorrections(db, visitId, { withFinancials }),
    canCorrect: elig.allowed,
    correctBlockedReason: elig.allowed ? null : elig.reason
  }
}

export function registerOperationsRoutes(router) {
  // Staff routes: see routes/staff.js.

  // ---------------------------------------------------------------- customers
  // Search by name or phone digits for every role (owner decision 2026-11-23): the match runs here;
  // the results' numbers are masked by the router for accounts without customers.phone.
  router.register('customers:search', { access: P.CUSTOMERS_VIEW }, (p, { db }) => searchCustomers(db, p))
  router.register('customers:get', { access: P.CUSTOMERS_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['id'])
    return getCustomer(db, validId(p.id, { label: 'Customer' }), { withFinancials: canSeeMoney(user) })
  })
  // Complete visit history (newest first). Amounts, payment methods and receipts only for finance.view.
  router.register('customers:history', { access: P.CUSTOMERS_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['id'])
    return customerHistory(db, validId(p.id, { label: 'Customer' }), { withFinancials: canSeeMoney(user) })
  })
  router.register('customers:checkDuplicates', { access: P.CUSTOMERS_VIEW }, (payload, { db }) => {
    const p = fields(payload, ['fullName', 'phone', 'excludeId'])
    if (p.fullName !== undefined && typeof p.fullName !== 'string') throw validationError('Invalid name.')
    if (p.phone !== undefined && p.phone !== null && typeof p.phone !== 'string') throw validationError('Invalid phone.')
    return findDuplicates(db, {
      fullName: (p.fullName ?? '').slice(0, 120),
      phone: isMaskedPhone(p.phone) ? '' : (p.phone ?? '').slice(0, 30),
      excludeId: validId(p.excludeId, { optional: true })
    })
  })
  router.register('customers:create', { access: P.CUSTOMERS_CREATE }, (p, { db, user }) => createCustomer(db, user, p))
  // Without customers.phone the form never had the number: an empty or masked phone keeps the stored
  // one; a newly typed number replaces it.
  router.register('customers:update', { access: P.CUSTOMERS_EDIT }, (p, { db, user }) => {
    if (!canSeeCustomerPhones(user) && p && typeof p === 'object' && (p.phone === undefined || p.phone === null || p.phone === '' || isMaskedPhone(p.phone))) {
      const stored = db.prepare('SELECT phone FROM customers WHERE id = ?').get(Number(p.id))
      p = { ...p, phone: stored?.phone ?? '' }
    }
    return updateCustomer(db, user, p)
  })
  router.register('customers:delete', { access: P.CUSTOMERS_DELETE }, (p, { db, user }) => deleteCustomer(db, user, p))

  // ---------------------------------------------------------------- service catalogue
  router.register('catalog:listCategories', { access: P.SERVICES_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['includeInactive'])
    return listCategories(db, { includeInactive: canManage(user, P.SERVICES_MANAGE) && p.includeInactive === true })
  })
  router.register('catalog:createCategory', { access: P.SERVICES_MANAGE }, (p, { db, user }) => createCategory(db, user, p))
  router.register('catalog:updateCategory', { access: P.SERVICES_MANAGE }, (p, { db, user }) => updateCategory(db, user, p))

  router.register('catalog:listServices', { access: P.SERVICES_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['includeInactive'])
    return listServices(db, {
      withPrices: canSeeMoney(user),
      includeInactive: canManage(user, P.SERVICES_MANAGE) && p.includeInactive === true
    })
  })
  // Assigning employees from the service form also needs staff.manage (checked here, server-side).
  const serviceStaffAllowed = (p, user) => {
    if (p && typeof p === 'object' && p.staffIds !== undefined && !hasPermission(user.role, P.STAFF_MANAGE)) {
      throw new AppError('FORBIDDEN', 'You do not have permission to assign employees.')
    }
    return p
  }
  // Read-only price list for the front desk (owner decision 2026-11-23): Admin may see the current
  // service prices here — and nowhere else; bills, payments and reports stay hidden from Admin.
  router.register('catalog:priceList', { access: P.SERVICES_VIEW }, (_p, { db }) => servicePriceList(db))
  router.register('catalog:createService', { access: P.SERVICES_MANAGE }, (p, { db, user }) => createService(db, user, serviceStaffAllowed(p, user)))
  router.register('catalog:updateService', { access: P.SERVICES_MANAGE }, (p, { db, user }) => updateService(db, user, serviceStaffAllowed(p, user)))

  // ---------------------------------------------------------------- visits
  router.register('visits:create', { access: P.VISITS_CREATE }, (p, { db, user }) => {
    const visit = createVisit(db, user, p, { canSell: hasPermission(user.role, P.INVENTORY_SELL) })
    // The visit's service bill plus, when products were bought, its linked retail bill.
    const due = db
      .prepare('SELECT COALESCE(SUM(total_minor), 0) AS t FROM bills WHERE (visit_id = ? OR linked_visit_id = ?) AND is_void = 0')
      .get(visit.id, visit.id).t
    return {
      ...visitWithHistory(db, user, visit.id),
      // Checkout exception: the payable amount of THIS new visit only (services + products bought
      // in it), so staff can collect payment. Never returned by any other route.
      checkout: { amountDueMinor: due }
    }
  })
  router.register('visits:list', { access: P.VISITS_VIEW }, (p, { db, user }) =>
    listVisits(db, p, { withFinancials: canSeeMoney(user) })
  )
  router.register('visits:get', { access: P.VISITS_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['id'])
    return visitWithHistory(db, user, validId(p.id, { label: 'Visit' }))
  })
  // Admin: own visits, same day, unpaid. Super Admin: any non-cancelled visit. Enforced in the service.
  router.register('visits:correct', { access: P.VISITS_CORRECT_OWN }, (p, { db, user }) => {
    const id = correctVisit(db, user, p)
    return visitWithHistory(db, user, id)
  })
  router.register('visits:cancel', { access: P.VISITS_CANCEL }, (p, { db, user }) => {
    const v = cancelVisit(db, user, p)
    return visitWithHistory(db, user, v.id)
  })

  // ---------------------------------------------------------------- dashboard
  router.register('dashboard:summary', { access: P.VISITS_VIEW, touch: false }, (payload, { db }) => {
    const p = fields(payload, ['dayStart', 'dayEnd'])
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
    if (!iso.test(p.dayStart ?? '') || !iso.test(p.dayEnd ?? '')) throw validationError('Invalid day range.')
    // openCheckoutCount: how many bills await payment — a count, never an amount.
    return { ...operationalSummary(db, { dayStart: p.dayStart, dayEnd: p.dayEnd }), openCheckoutCount: openBillCount(db) }
  })
  // "My day": the signed-in user's OWN collections today (with payments.record) and the visits they
  // recorded today. Never anyone else's figures; the owner's full reports are unchanged.
  router.register('dashboard:myDay', { access: P.VISITS_VIEW, touch: false }, (payload, { db, user }) => {
    fields(payload, [])
    return myDay(db, user)
  })
}
