/**
 * Phase 6 routes: checkout (payment collection), payment history/void/correct, bills,
 * outstanding balances, discounts, expenses and financial reports.
 *
 * Checkout routes (payments.record) are available to Admin. They return amounts ONLY for
 * the checkout in progress:
 *   checkout:quote   -> amountDueMinor for the selected open bills (audited for Admin)
 *   checkout:collect -> collectedMinor / remainingMinor / changeMinor of the collection just made
 * Everything else here requires finance.view / finance.edit / expenses.manage / reports.view,
 * which only the Super Admin holds.
 */
import { fields, id as validId, oneOf } from '../../lib/validate.js'
import { AppError } from '../../lib/errors.js'
import { audit } from '../../services/audit.js'
import { financialReport, financeDashboard, reportCsv, CSV_SECTIONS } from '../../services/reports.js'
import { hasPermission, P } from '../../security/permissions.js'
import {
  listOpenBills,
  quote,
  collect,
  voidReceipt,
  correctReceipt,
  getReceipt,
  listReceipts,
  getBill,
  outstanding,
  outstandingBills
} from '../../services/payments.js'
import { applyDiscount, discountAllowance } from '../../services/discounts.js'
import { printerSettings } from './receipts.js'
import {
  listExpenseCategories,
  createExpenseCategory,
  updateExpenseCategory,
  listExpenses,
  getExpense,
  createExpense,
  updateExpense,
  deleteExpense
} from '../../services/expenses.js'

const money = (user) => hasPermission(user.role, P.FINANCE_VIEW)

export function registerFinanceRoutes(router) {
  // ---------------------------------------------------------------- checkout (Admin + Super Admin)
  router.register('checkout:openBills', { access: P.PAYMENTS_RECORD }, (p, { db, user }) =>
    listOpenBills(db, p, { withFinancials: money(user) })
  )
  // Dashboard "Outstanding payments": one entry per open bill. Amounts only for finance.view.
  router.register('checkout:outstanding', { access: P.PAYMENTS_RECORD, touch: false }, (payload, { db, user }) => {
    fields(payload, [])
    return outstandingBills(db, { withFinancials: money(user) })
  })
  router.register('checkout:quote', { access: P.PAYMENTS_RECORD }, (p, { db, user }) =>
    quote(db, user, p, { withFinancials: money(user) })
  )
  router.register('checkout:collect', { access: P.PAYMENTS_RECORD }, (p, { db, user, session }) => {
    const r = collect(db, user, p)
    // The one receipt this person may print (or retry) without finance access: this collection.
    if (session) session.lastReceiptId = r.receiptId
    const printer = printerSettings(db)
    // Outcome of THIS collection only.
    return {
      receiptId: r.receiptId,
      receiptNo: r.receiptNo,
      // Whether to print the customer receipt now (no amounts here — the receipt is printed by the main process).
      printing: { printerSet: !!printer.printerName, auto: !!printer.printerName && printer.autoPrint },
      collectedMinor: r.collectedMinor,
      remainingMinor: r.remainingMinor,
      changeMinor: r.changeMinor,
      documents: r.documents
    }
  })

  // ---------------------------------------------------------------- payments (Super Admin)
  router.register('payments:list', { access: P.FINANCE_VIEW }, (p, { db }) => listReceipts(db, p))
  router.register('payments:get', { access: P.FINANCE_VIEW }, (payload, { db }) => {
    const p = fields(payload, ['id'])
    return getReceipt(db, validId(p.id, { label: 'Collection' }))
  })
  router.register('payments:void', { access: P.FINANCE_EDIT }, (p, { db, user }) => voidReceipt(db, user, p))
  router.register('payments:correct', { access: P.FINANCE_EDIT }, (p, { db, user }) => correctReceipt(db, user, p))

  // ---------------------------------------------------------------- discounts
  // Admin: percentage within their own limit (checked in the service). Admin gets no amounts back.
  router.register('discounts:allowance', { access: P.DISCOUNTS_APPLY }, (payload, { db, user }) => {
    fields(payload, [])
    return discountAllowance(db, user)
  })
  router.register('discounts:apply', { access: P.DISCOUNTS_APPLY }, (p, { db, user }) => {
    const r = applyDiscount(db, user, p)
    return r.isOwner ? getBill(db, r.billId) : { applied: true }
  })

  router.register('bills:get', { access: P.FINANCE_VIEW }, (payload, { db }) => {
    const p = fields(payload, ['id'])
    return getBill(db, validId(p.id, { label: 'Bill' }))
  })
  // ---------------------------------------------------------------- expenses (Super Admin)
  const exp = { access: P.EXPENSES_MANAGE }
  router.register('expenses:listCategories', exp, (payload, { db }) => {
    const p = fields(payload, ['includeInactive'])
    return listExpenseCategories(db, { includeInactive: p.includeInactive === true })
  })
  router.register('expenses:createCategory', exp, (p, { db, user }) => createExpenseCategory(db, user, p))
  router.register('expenses:updateCategory', exp, (p, { db, user }) => updateExpenseCategory(db, user, p))
  router.register('expenses:list', exp, (p, { db }) => listExpenses(db, p))
  router.register('expenses:get', exp, (payload, { db }) => {
    const p = fields(payload, ['id'])
    return getExpense(db, validId(p.id, { label: 'Expense' }))
  })
  router.register('expenses:create', exp, (p, { db, user }) => createExpense(db, user, p))
  router.register('expenses:update', exp, (p, { db, user }) => updateExpense(db, user, p))
  router.register('expenses:delete', exp, (p, { db, user }) => deleteExpense(db, user, p))

  // ---------------------------------------------------------------- reports (Super Admin)
  router.register('reports:financial', { access: P.REPORTS_VIEW }, (p, { db }) => financialReport(db, p))
  router.register('finance:dashboard', { access: P.FINANCE_VIEW, touch: false }, (payload, { db }) => {
    fields(payload, [])
    return financeDashboard(db)
  })
  // Saves a CSV to a location the user picks in the Windows save dialog (local disk only).
  router.register('reports:exportCsv', { access: P.REPORTS_VIEW }, async (payload, { db, user, env, senderId }) => {
    const p = fields(payload, ['from', 'to', 'grain', 'section'])
    const section = oneOf(p.section, CSV_SECTIONS, { label: 'Section' })
    const report = financialReport(db, { from: p.from, to: p.to, grain: p.grain })
    const csv = reportCsv(report, section)
    if (typeof env.saveTextFile !== 'function') throw new AppError('INTERNAL', 'Saving files is not available.')
    const defaultName = `glamzone-${section}-${report.period.from}-to-${report.period.to}.csv`
    const result = await env.saveTextFile({ senderId, defaultName, content: csv })
    if (result.saved) {
      audit(db, user, 'report.export', { details: { section, from: report.period.from, to: report.period.to, file: result.fileName } })
    }
    return result
  })

  router.register('finance:outstanding', { access: P.FINANCE_VIEW }, (payload, { db }) => {
    fields(payload, [])
    return outstanding(db)
  })
}
