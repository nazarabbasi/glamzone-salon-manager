/**
 * Role-based permissions — the single source of truth.
 *
 * Super Admin: every permission.
 * Admin:       the explicit list below. Nothing financial, no account management,
 *              no settings, no audit log, no product deletion.
 *
 * Every IPC route declares the permission it needs; the router checks it on the
 * server side for every request. The UI only uses this list to hide menu items.
 */

export const ROLES = Object.freeze({ SUPER_ADMIN: 'super_admin', ADMIN: 'admin' })

export const P = Object.freeze({
  // Accounts & staff
  USERS_MANAGE: 'users.manage', // create/edit/activate/reset Admin logins
  STAFF_VIEW: 'staff.view', // list staff to assign to visits
  STAFF_MANAGE: 'staff.manage',

  // Customers & visits (operational)
  CUSTOMERS_VIEW: 'customers.view',
  CUSTOMERS_CREATE: 'customers.create',
  CUSTOMERS_EDIT: 'customers.edit',
  CUSTOMERS_DELETE: 'customers.delete',
  // Customers' full phone numbers (Super Admin only). Everyone else gets them masked in every IPC
  // response, and cannot search by phone digits — see security/customerPrivacy.js.
  CUSTOMERS_PHONE: 'customers.phone',
  VISITS_VIEW: 'visits.view',
  VISITS_CREATE: 'visits.create',
  VISITS_CANCEL: 'visits.cancel',
  VISITS_CORRECT_OWN: 'visits.correct_own', // own visits, same calendar day, no payments
  VISITS_CORRECT_ANY: 'visits.correct_any', // any non-cancelled visit (Super Admin)

  // Services
  SERVICES_VIEW: 'services.view', // names/categories; prices only through the read-only price list (catalog:priceList)
  SERVICES_MANAGE: 'services.manage',

  // Inventory
  INVENTORY_VIEW: 'inventory.view',
  INVENTORY_RECEIVE: 'inventory.receive', // record incoming stock (quantities)
  INVENTORY_ADJUST: 'inventory.adjust', // manual +/- with reason
  INVENTORY_SELL: 'inventory.sell', // retail sale (quantities; price applied server-side)
  INVENTORY_USE: 'inventory.use', // everyday use: move to In Use, mark empty, record used (quantities)
  PRODUCTS_MANAGE: 'products.manage', // create/edit product definitions
  PRODUCTS_DELETE: 'products.delete',
  SALES_VOID: 'sales.void', // void a retail sale and restore its stock (Super Admin)

  // Payments: Admin may RECORD a payment but never read amounts or history. The only amount
  // an Admin ever sees is what is due for the checkout in progress.
  PAYMENTS_RECORD: 'payments.record',
  // Discounts. Super Admin: any discount. Admin: percentage only, up to the employee limit in Settings (default 15%) (or a lower limit
  // the Super Admin set on that Admin's account) — enforced in services/discounts.js.
  DISCOUNTS_APPLY: 'discounts.apply',

  // Financial (Super Admin only)
  FINANCE_VIEW: 'finance.view', // prices, bill totals, payments, costs
  FINANCE_EDIT: 'finance.edit', // discounts, price adjustments, payment corrections
  REPORTS_VIEW: 'reports.view', // revenue, profit, staff performance
  ANALYTICS_VIEW: 'analytics.view', // Visualise: interactive business analytics (charts, drill-down)
  EXPENSES_MANAGE: 'expenses.manage',

  // Attendance. Admin sees only today's list (name, check-in, check-out, Present / Not checked in).
  // Punching itself needs no sign-in (it happens on the sign-in screen) and has its own public route.
  ATTENDANCE_TODAY: 'attendance.today',
  ATTENDANCE_MANAGE: 'attendance.manage', // reports, history, corrections, schedules, CSV (Super Admin)
  FINGERPRINTS_MANAGE: 'fingerprints.manage', // consent, enrolment, removal (Super Admin)

  // System (Super Admin only)
  AUDIT_VIEW: 'audit.view',
  SETTINGS_MANAGE: 'settings.manage',
  BACKUP_MANAGE: 'backup.manage',
  SYSTEM_DETAILS: 'system.details', // database location etc.
  RECOVERY_KEY_MANAGE: 'account.recovery_key' // regenerate the owner recovery key
})

const ALL = new Set(Object.values(P))

const ADMIN = new Set([
  P.STAFF_VIEW,
  P.CUSTOMERS_VIEW,
  P.CUSTOMERS_CREATE,
  P.CUSTOMERS_EDIT, // basic contact details; every change audited with before/after
  P.VISITS_VIEW,
  P.VISITS_CREATE,
  P.VISITS_CORRECT_OWN,
  P.SERVICES_VIEW,
  P.INVENTORY_VIEW,
  P.INVENTORY_RECEIVE,
  P.INVENTORY_ADJUST,
  P.INVENTORY_SELL,
  P.INVENTORY_USE,
  P.PAYMENTS_RECORD,
  P.DISCOUNTS_APPLY, // up to the employee discount limit in Settings (default 15%); enforced in services/discounts.js
  P.ATTENDANCE_TODAY
])

/** Permissions that expose money. Admin must never hold any of these (enforced by tests). */
export const FINANCIAL_PERMISSIONS = Object.freeze([
  P.FINANCE_VIEW,
  P.FINANCE_EDIT,
  P.REPORTS_VIEW,
  P.ANALYTICS_VIEW,
  P.EXPENSES_MANAGE
])

export const isKnownPermission = (perm) => ALL.has(perm)

export function hasPermission(role, perm) {
  if (!ALL.has(perm)) return false
  if (role === ROLES.SUPER_ADMIN) return true
  if (role === ROLES.ADMIN) return ADMIN.has(perm)
  return false
}

/**
 * Effective permissions of a specific account (for the UI). Every Admin may give discounts up to the
 * employee limit from Settings unless the owner switched discounts off for that account ("No discounts").
 * @param {{ role: string, discounts_disabled?: number }} userRow
 */
export function userPermissions(userRow, { employeeDiscountMaxBp } = {}) {
  const perms = permissionsFor(userRow.role)
  // No Discount button for an Admin whose discounts are off, or when the employee limit is 0%.
  if (userRow.role === ROLES.ADMIN && (userRow.discounts_disabled === 1 || employeeDiscountMaxBp === 0)) return perms.filter((p) => p !== P.DISCOUNTS_APPLY)
  return perms
}

export function permissionsFor(role) {
  if (role === ROLES.SUPER_ADMIN) return [...ALL]
  if (role === ROLES.ADMIN) return [...ADMIN]
  return []
}
