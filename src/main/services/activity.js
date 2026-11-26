/**
 * Activity Log (Super Admin only): the permanent history of everything done in Glamzone.
 *
 * Records come from audit_log, which is append-only and fingerprint-chained (db/auditChain.js).
 * Nothing here changes or deletes a record. This module:
 *   - lists records with filters (dates, user, category, search) and paging
 *   - turns each record into plain English ("Collected payment RC-000012 — Cash Rs 3,000")
 *   - shows a record's details in readable form
 *   - exports the filtered list as CSV (Pakistan time)
 *   - verifies the fingerprint chain and reports where it is broken
 *
 * Secrets: records are scrubbed when written (services/audit.js) and scrubbed again here, so a
 * password, hash, recovery key or token can never be shown or exported.
 */
import { fields, oneOf, id as validId } from '../lib/validate.js'
import { validationError } from '../lib/errors.js'
import { formatQuantity } from '../lib/decimal.js'
import { SALON_TZ, localDate } from '../lib/localTime.js'
import { CHAIN_START_ACTION, genesisHash, legacyDigest, rowHash } from '../db/auditChain.js'
import { FORBIDDEN_KEYS, audit } from './audit.js'
import { OWNER_SETTINGS } from './settings.js'
import { rupees } from './receipts.js'
import { KINDS as BACKUP_KINDS } from '../backup/backupFiles.js'

// ------------------------------------------------------------------ categories

export const ACTIVITY_GROUPS = [
  { key: 'security', label: 'Sign-in & security', prefixes: ['auth', 'security'] },
  { key: 'customers', label: 'Customers', prefixes: ['customer'] },
  { key: 'visits', label: 'Visits', prefixes: ['visit'] },
  { key: 'payments', label: 'Payments & discounts', prefixes: ['payment', 'checkout', 'bill'] },
  { key: 'sales', label: 'Retail sales', prefixes: ['sale'] },
  { key: 'inventory', label: 'Inventory', prefixes: ['product', 'product_category', 'stock'] },
  { key: 'services', label: 'Services', prefixes: ['service', 'service_category'] },
  { key: 'expenses', label: 'Expenses', prefixes: ['expense', 'expense_category'] },
  { key: 'accounts', label: 'Staff & accounts', prefixes: ['user', 'staff', 'job_role', 'cnic'] },
  { key: 'attendance', label: 'Attendance & fingerprints', prefixes: ['attendance', 'fingerprint', 'reader'] },
  { key: 'settings', label: 'Settings', prefixes: ['settings'] },
  { key: 'printing', label: 'Receipt printing', prefixes: ['receipt'] },
  { key: 'reports', label: 'Reports & activity log', prefixes: ['report', 'activity', 'audit'] },
  { key: 'backups', label: 'Backups', prefixes: ['backup'] },
  { key: 'app', label: 'Application', prefixes: ['app'] }
]
const GROUP_OF_PREFIX = new Map(ACTIVITY_GROUPS.flatMap((g) => g.prefixes.map((p) => [p, g])))
const prefixOf = (action) => action.split('.')[0]
export const groupOf = (action) => GROUP_OF_PREFIX.get(prefixOf(action)) ?? { key: 'other', label: 'Other' }

// ------------------------------------------------------------------ plain-English descriptions

const money = (m) => (Number.isFinite(m) ? rupees(m) : null)
const qty = (m) => (Number.isFinite(m) ? formatQuantity(m) : null)
const join = (...parts) => parts.filter((x) => x !== null && x !== undefined && x !== '').join(' · ')
const list = (arr, fn, max = 4) => {
  if (!Array.isArray(arr) || !arr.length) return null
  const shown = arr.slice(0, max).map(fn).filter(Boolean)
  return shown.join(', ') + (arr.length > max ? ` and ${arr.length - max} more` : '')
}
const METHOD = { cash: 'Cash', card: 'Card', online: 'Online transfer', bank: 'Bank' }
const methodName = (m) => METHOD[m] ?? (m ? String(m).replace(/_/g, ' ') : 'Payment')
const SETTING_LABEL = Object.fromEntries(Object.values(OWNER_SETTINGS).map((s) => [s.field, s.label]))
const reasonText = (d) => (d?.reason ? `Reason: ${d.reason}` : null)
const BACKUP_KIND = Object.fromEntries(Object.entries(BACKUP_KINDS).map(([k, v]) => [k, v.label]))

/** title: what happened; ref: which item; summary: the key facts. `name` is a looked-up item name. */
const ACTIONS = {
  'auth.setup_owner': { title: 'Created the Super Admin account', ref: (d) => d.username },
  'auth.login': { title: 'Signed in' },
  'auth.logout': { title: 'Signed out' },
  'auth.session_expired': { title: 'Signed out automatically after inactivity' },
  'auth.login_failed': {
    title: 'Failed sign-in attempt',
    summary: (d) => (d.reason === 'unknown_user' ? `Unknown username "${d.username}"` : d.attempt ? `Wrong password (attempt ${d.attempt})` : null)
  },
  'auth.login_blocked': { title: 'Sign-in refused', summary: (d) => ({ locked: 'Account is locked', inactive: 'Account is deactivated' })[d.reason] ?? null },
  'auth.account_locked': { title: 'Account locked after repeated failed sign-ins', summary: (d) => (d.failedAttempts ? `${d.failedAttempts} failed attempts` : null) },
  'auth.password_changed': { title: 'Changed own password' },
  'auth.password_change_failed': { title: 'Password change failed (current password was wrong)' },
  'auth.owner_recovered': { title: 'Reset the Super Admin password with the recovery key' },
  'auth.recovery_failed': { title: 'Failed recovery-key attempt' },
  'auth.recovery_key_regenerated': { title: 'Created a new recovery key' },
  'auth.recovery_key_regenerate_failed': { title: 'Failed to create a new recovery key' },
  'auth.recovery_key_file_saved': { title: 'Saved the recovery key as a text file' },
  'auth.recovery_key_pdf_saved': { title: 'Saved the recovery key as a PDF' },
  'auth.recovery_key_printed': { title: 'Printed the recovery key' },
  'auth.password_reset_requested': {
    title: 'Password-reset email requested',
    summary: (d) => (d.matched === false ? 'Address not registered — nothing sent' : d.sent === false ? 'Not sent: hourly limit reached' : 'Reset email sent to the registered address')
  },
  'auth.password_reset_email': { title: 'Reset the Super Admin password from the reset email (link or code)' },
  'auth.password_reset_failed': {
    title: 'Failed password-reset attempt',
    summary: (d) => ({ wrong_code: 'Wrong code', already_used: 'Code already used', cancelled: 'Code no longer valid', expired: 'Code expired', account_unavailable: 'Account unavailable' })[d.reason] ?? null
  },
  'auth.password_reset_email_failed': { title: 'Password-reset email could not be sent', summary: (d) => d.reason ?? null },
  'auth.notice_email_failed': { title: 'Security notice email could not be sent', summary: (d) => d.reason ?? null },
  'auth.email_changed': { title: 'Changed the registered email address', summary: (d) => (d.to ? `${d.from ?? '(none)'} → ${d.to}` : null) },
  'auth.email_change_failed': { title: 'Email change failed (current password was wrong)' },
  'auth.mail_account_changed': { title: 'Changed the email account Glamzone sends from', summary: (d) => d.address ?? null },
  'auth.mail_account_change_failed': { title: 'Changing the sending email account failed (current password was wrong)' },
  'auth.test_email_sent': { title: 'Sent a test email', summary: (d) => (d.to ? `To ${d.to}` : null) },
  'security.access_denied': { title: 'Access refused', summary: (d) => (d.channel ? `Tried: ${d.channel}` : null) },

  'customer.create': { title: 'Added customer', ref: (d) => d.fullName },
  'customer.update': { title: 'Updated customer details', ref: (d, name) => name, summary: (d) => (Object.keys(d).length ? `Changed: ${list(Object.keys(d), humanKey, 6)}` : null) },
  'customer.delete': { title: 'Deleted customer', ref: (d) => d.customer?.fullName, summary: reasonText },

  'visit.create': {
    title: 'Registered visit',
    ref: (d) => d.customer?.name,
    summary: (d) => join(list(d.services, (s) => `${s.service} (${s.staff})`), d.productLines ? `${d.productLines} product line${d.productLines === 1 ? '' : 's'}` : null, d.billNo && `Bill ${d.billNo}`)
  },
  'visit.correct': { title: 'Corrected visit', ref: (d, name) => name, summary: (d) => join(d.bill?.billNo && `Bill ${d.bill.billNo}`, reasonText(d)) },
  'visit.cancel': { title: 'Cancelled visit', ref: (d, name) => name, summary: (d) => join(d.billNo && `Bill ${d.billNo}`, reasonText(d)) },

  'payment.collect': {
    title: 'Collected payment',
    ref: (d) => d.receiptNo,
    summary: (d) => join(list(d.tenders, (t) => `${methodName(t.method)} ${money(t.amountMinor)}`), list(d.bills, (b) => b.billNo) && `Bill ${list(d.bills, (b) => b.billNo)}`)
  },
  'payment.correct': {
    title: 'Corrected payment',
    ref: (d) => d.receiptNo,
    summary: (d) => join(d.replaces && `Replaces ${d.replaces}`, list(d.tenders, (t) => `${methodName(t.method)} ${money(t.amountMinor)}`))
  },
  'payment.void': { title: 'Voided payment', ref: (d) => d.receiptNo, summary: (d) => join(money(d.amountMinor), reasonText(d)) },
  'checkout.amount_viewed': { title: 'Viewed the amount to collect', summary: (d) => list(d.bills, (b) => b) && `Bill ${list(d.bills, (b) => b)}` },
  'bill.discount': {
    title: 'Applied discount',
    ref: (d) => d.billNo,
    summary: (d) =>
      join(
        d.after?.type === 'percent' && Number.isFinite(d.after.value)
          ? `${d.after.value / 100}%`
          : Number.isFinite(d.effectivePercentBp) ? `≈${d.effectivePercentBp / 100}% of the bill` : null,
        money(d.after?.amountMinor) && `${money(d.after.amountMinor)} off`,
        d.aboveEmployeeLimit ? 'Above the employee discount limit (owner)' : null,
        reasonText(d)
      )
  },
  'bill.discount_remove': { title: 'Removed discount', ref: (d) => d.billNo, summary: reasonText },
  'bill.discount_refused': { title: 'Discount refused', ref: (d, name) => name, summary: (d) => d.message },

  'sale.create': {
    title: 'Recorded retail sale',
    ref: (d) => d.billNo,
    summary: (d) => join(d.customer?.name, list(d.items, (i) => `${i.product} × ${qty(i.quantityMilli)}`), money(d.totalMinor))
  },
  'sale.void': { title: 'Voided retail sale', ref: (d) => d.billNo, summary: reasonText },

  'product.create': { title: 'Added product', ref: (d) => d.name },
  'product.update': { title: 'Updated product', ref: (d, name) => name },
  'product.delete': { title: 'Deleted product', ref: (d) => d.name, summary: reasonText },
  'product_category.create': { title: 'Added product category', ref: (d) => d.name },
  'product_category.update': { title: 'Updated product category', ref: (d, name) => name },
  'stock.receive': {
    title: 'Received stock',
    ref: (d) => d.invoiceRef || d.supplierName,
    summary: (d) =>
      join(
        Array.isArray(d.lines) ? list(d.lines, (l) => l.product && `${l.product} +${qty(l.quantityMilli)}`) : null,
        d.supplierName
      )
  },
  'stock.adjust': { title: 'Adjusted stock', ref: (d) => d.product, summary: (d) => join(qty(d.changeMilli) && `Change ${d.changeMilli > 0 ? '+' : ''}${qty(d.changeMilli)}`, d.reasonCode && humanKey(d.reasonCode), d.note) },
  'stock.open': { title: 'Moved a container to In Use', ref: (d) => d.product, summary: (d) => d.note },
  'stock.empty': { title: 'Marked a container as empty', ref: (d) => d.product, summary: (d) => d.note },
  'stock.used': { title: 'Used stock in the salon', ref: (d) => d.product, summary: (d) => join(qty(d.quantityMilli) && `Quantity ${qty(d.quantityMilli)}`, d.note) },
  'stock.receipt_costs': { title: 'Updated delivery costs', ref: (d, name) => name },

  'service.create': { title: 'Added service', ref: (d) => d.name, summary: (d) => d.employees && `Employees: ${list(d.employees, (x) => x)}` },
  'service.update': {
    title: 'Updated service',
    ref: (d, name) => name,
    summary: (d) => join(d.employeesAdded && `Employees added: ${list(d.employeesAdded, (x) => x)}`, d.employeesRemoved && `Employees removed: ${list(d.employeesRemoved, (x) => x)}`)
  },
  'service_category.create': { title: 'Added service category', ref: (d) => d.name },
  'service_category.update': { title: 'Updated service category', ref: (d, name) => name },

  'expense.create': { title: 'Recorded expense', ref: (d, name) => name, summary: (d) => join(money(d.amount_minor), d.description) },
  'expense.update': { title: 'Updated expense', ref: (d, name) => name, summary: reasonText },
  'expense.delete': { title: 'Deleted expense', ref: (d, name) => name, summary: reasonText },
  'expense_category.create': { title: 'Added expense category', ref: (d) => d.name },
  'expense_category.update': { title: 'Updated expense category', ref: (d) => d.after?.name },

  'staff.create': { title: 'Added employee', ref: (d) => d.fullName, summary: (d) => join(d.jobRole, list(d.services, (x) => x)) },
  'staff.update': {
    title: 'Updated employee',
    ref: (d, name) => name,
    summary: (d) => join(d.identity, d.servicesAdded && `Services added: ${list(d.servicesAdded, (x) => x)}`, d.servicesRemoved && `Services removed: ${list(d.servicesRemoved, (x) => x)}`)
  },
  'staff.activate': { title: 'Reactivated employee', ref: (d, name) => d.fullName ?? name },
  'staff.deactivate': { title: 'Deactivated employee', ref: (d, name) => d.fullName ?? name },
  'staff.cnic_viewed': { title: 'Viewed an employee’s CNIC', ref: (d, name) => d.fullName ?? name },
  'staff.cnic_view_failed': { title: 'Show CNIC refused: wrong password', ref: (d, name) => d.fullName ?? name },
  'staff.cnic_corrected': { title: 'Corrected an employee’s CNIC', ref: (d, name) => d.fullName ?? name, summary: (d) => d.note },
  'staff.cnic_correct_failed': { title: 'Correct CNIC refused: wrong password', ref: (d, name) => d.fullName ?? name },
  'job_role.create': { title: 'Added job role', ref: (d) => d.name },
  'job_role.update': {
    title: 'Changed job role',
    ref: (d) => d.name,
    summary: (d) => join(d.before?.name && `Renamed from ${d.before.name}`, d.after?.isActive === false ? 'No longer in use' : d.after?.isActive === true ? 'In use again' : null)
  },
  // ---- fingerprint attendance (normal punches are deliberately NOT logged — owner decision A4)
  'attendance.schedule_added': {
    title: 'Added a work schedule',
    ref: (d) => (d.scope === 'salon' ? 'Salon-wide schedule' : null),
    summary: (d) => join(d.effectiveFrom && `From ${d.effectiveFrom}`, list(d.days, (x) => x, 7))
  },
  'attendance.corrected': {
    title: 'Corrected attendance',
    ref: (d, name) => d.employee ?? name,
    summary: (d) =>
      join(
        d.workDate,
        d.from && d.to && `Check-in ${d.from.checkIn ?? '—'} → ${d.to.checkIn ?? '—'}, check-out ${d.from.checkOut ?? '—'} → ${d.to.checkOut ?? '—'}`,
        reasonText(d)
      )
  },
  'attendance.unknown_fingerprint': {
    title: 'Unrecognised fingerprint',
    summary: (d) => (Number.isFinite(d.attempts) ? `${d.attempts} attempt${d.attempts === 1 ? '' : 's'} not matching any enrolled employee${d.since ? ` since ${d.since}` : ''}` : null)
  },
  'attendance.refused_by_reader': { title: 'Fingerprint refused (reader reported a possible fake)', summary: (d) => (d.quality ? `Reader quality: ${d.quality}` : null) },
  'fingerprint.consent_recorded': { title: 'Recorded fingerprint consent', ref: (d, name) => d.employee ?? name },
  'fingerprint.consent_withdrawn': {
    title: 'Fingerprint consent withdrawn',
    ref: (d, name) => d.employee ?? name,
    summary: (d) => (Number.isFinite(d.fingersRemoved) ? `${d.fingersRemoved} enrolled finger${d.fingersRemoved === 1 ? '' : 's'} removed` : null)
  },
  'fingerprint.enrolled': {
    title: 'Enrolled a fingerprint',
    ref: (d, name) => d.employee ?? name,
    summary: (d) => join(d.finger, Number.isFinite(d.impressions) && `${d.impressions} impressions`, Number.isFinite(d.minAgreement) && `Agreement ${d.minAgreement}`, Number.isFinite(d.testScore) && `Test scan ${d.testScore}`)
  },
  'fingerprint.enrol_refused': { title: 'Fingerprint enrolment refused', ref: (d, name) => d.employee ?? name, summary: (d) => join(d.finger, d.reason) },
  'fingerprint.removed': { title: 'Removed a fingerprint', ref: (d, name) => d.employee ?? name, summary: (d) => join(d.finger, reasonText(d)) },
  'fingerprint.leftovers_removed': { title: 'Removed leftover fingerprint data', summary: (d) => (Number.isFinite(d.count) ? `${d.count} leftover finger${d.count === 1 ? '' : 's'} deleted from this computer` : null) },
  'attendance.exported': { title: 'Exported attendance', summary: (d) => (d.report === 'monthly' ? `Monthly report ${d.month ?? ''}` : `Daily report ${d.workDate ?? ''}`) },
  'reader.connected': { title: 'Fingerprint reader connected' },
  'reader.disconnected': { title: 'Fingerprint reader disconnected' },
  'reader.agent_unavailable': { title: 'Fingerprint service (HID Agent) not reachable' },
  'cnic.storage_created': { title: 'CNIC protection set up', summary: () => 'CNIC numbers can now be stored (encrypted)' },
  'cnic.unlocked': {
    title: 'CNIC access unlocked with the recovery key',
    summary: (d) => join(d.usingBackup && `Using backup ${d.usingBackup}`, Number.isFinite(d.unlockedRecords) && `${d.unlockedRecords} CNIC${d.unlockedRecords === 1 ? '' : 's'} unlocked`, d.stillLocked ? `${d.stillLocked} still locked` : null)
  },
  'cnic.unlock_failed': { title: 'Failed attempt to unlock CNIC access', summary: (d) => d.backup && `Using backup ${d.backup}` },
  'cnic.new_key_started': {
    title: 'Started a new CNIC key',
    summary: (d) => `Recovery key lost. ${d.lockedRecords ?? 0} earlier CNIC${d.lockedRecords === 1 ? '' : 's'} kept encrypted, locked until the earlier key is unlocked`
  },
  'user.create': { title: 'Created user account', ref: (d) => d.username, summary: (d) => d.displayName },
  'user.update': { title: 'Updated user account', ref: (d, name) => name },
  'user.activate': { title: 'Activated user account', ref: (d, name) => name },
  'user.deactivate': { title: 'Deactivated user account', ref: (d, name) => name, summary: (d) => d.reason && (d.employee ? `${d.reason}: ${d.employee}` : d.reason) },
  'user.password_reset': { title: "Reset a user's password", ref: (d, name) => name },
  'user.unlock': { title: 'Unlocked user account', ref: (d, name) => name },

  'settings.update': { title: 'Changed settings', summary: (d) => list(Object.keys(d), (k) => SETTING_LABEL[k] ?? humanKey(k), 5) },
  'receipt.print': {
    title: 'Printed receipt',
    ref: (d) => d.receiptNo,
    summary: (d) => join(d.label === 'test' ? 'Test receipt' : d.label === 'reprint' ? 'Reprint' : null, d.printer && `on ${d.printer}`)
  },
  'receipt.print_failed': { title: 'Receipt printing failed', ref: (d) => d.receiptNo, summary: (d) => join(d.printer && `on ${d.printer}`, d.reason) },
  'report.export': { title: 'Exported a financial report', ref: (d) => d.file, summary: (d) => join(d.section && humanKey(d.section), d.from && `${d.from} to ${d.to}`) },
  'activity.export': { title: 'Exported the activity log', ref: (d) => d.file, summary: (d) => (Number.isFinite(d.records) ? `${d.records} record${d.records === 1 ? '' : 's'}` : null) },
  'activity.verify': {
    title: 'Verified the activity log',
    summary: (d) => (d.ok ? `No problems found in ${d.checked} records` : `${d.issues} problem${d.issues === 1 ? '' : 's'} found`)
  },
  [CHAIN_START_ACTION]: { title: 'Activity log fingerprint chain started', summary: (d) => `${d.coveredCount ?? 0} earlier record${d.coveredCount === 1 ? '' : 's'} covered` },
  'backup.created': {
    title: 'Backup created',
    ref: (d) => d.file,
    summary: (d) => join(BACKUP_KIND[d.kind] ?? d.kind, d.external === 'saved' ? 'Also saved to the external drive' : d.external === 'not connected' ? 'External drive not connected' : d.external?.startsWith?.('failed') ? `External drive: ${d.external}` : null, d.removed ? `${d.removed} old automatic backup${d.removed === 1 ? '' : 's'} removed` : null)
  },
  'backup.failed': { title: 'Backup failed', summary: (d) => join(BACKUP_KIND[d.kind] ?? d.kind, d.reason) },
  'backup.cleanup': { title: 'Old automatic backups removed', summary: (d) => Array.isArray(d.removed) && `${d.removed.length} from ${d.location}` },
  'backup.verified': { title: 'Backup checked: OK', ref: (d) => d.file, summary: (d) => d.location },
  'backup.verify_failed': { title: 'Backup check failed', ref: (d) => d.file, summary: (d) => join(d.location, Array.isArray(d.problems) ? d.problems.join(' ') : null) },
  'backup.external_set': { title: 'Chose the external backup folder', ref: (d) => d.folder },
  'backup.external_cleared': { title: 'Stopped using the external backup folder', ref: (d) => d.folder },
  'backup.external_relocated': { title: 'Found the backup drive under a new drive letter', summary: (d) => d.from && `${d.from} → ${d.to}` },
  'backup.settings': { title: 'Changed backup settings', summary: (d) => (d.autoEnabled === true ? 'Automatic backups turned on' : d.autoEnabled === false ? 'Automatic backups turned off' : null) },
  'backup.restored': {
    title: 'Backup restored',
    ref: (d) => d.backup,
    summary: (d) => join(d.restoredBy && `By ${d.restoredBy}`, d.backupCreatedAt && `Backup from ${localDate(d.backupCreatedAt)}`, d.fromOtherInstallation ? 'From another installation' : null)
  },
  'backup.restore_failed': { title: 'Restore failed — previous data kept', ref: (d) => d.backup, summary: (d) => d.reason },
  'backup.restore_password_failed': { title: 'Restore refused: wrong password', ref: (d) => d.backup },
  'app.start': { title: 'Glamzone started', summary: (d) => d.version && `Version ${d.version}` },
  'app.update_detected': { title: 'Glamzone was updated', summary: (d) => d.from && `From version ${d.from} to ${d.to}` }
}

/**
 * Record that the application started, and whether this is the first start of a new version.
 * Called once at start-up, after the database is open. Never blocks start-up.
 */
export function recordAppStart(db, version) {
  db.transaction(() => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'last_app_version'").get()
    const last = row ? JSON.parse(row.value) : null
    audit(db, null, 'app.start', { details: { version } })
    if (last && last !== version) audit(db, null, 'app.update_detected', { details: { from: last, to: version } })
    if (last !== version) {
      db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('last_app_version', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(JSON.stringify(version))
    }
  })()
}

function humanKey(k) {
  return String(k)
    .replace(/(Minor|Milli|Bp|_minor|_milli|_bp)$/, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase())
}

/** Item names looked up when the record itself does not carry one. */
const LOOKUPS = {
  customer: 'SELECT full_name AS n FROM customers WHERE id = ?',
  user: "SELECT display_name || ' (' || username || ')' AS n FROM users WHERE id = ?",
  staff: 'SELECT full_name AS n FROM staff WHERE id = ?',
  job_role: 'SELECT name AS n FROM job_roles WHERE id = ?',
  product: 'SELECT name AS n FROM products WHERE id = ?',
  product_category: 'SELECT name AS n FROM product_categories WHERE id = ?',
  service: 'SELECT name AS n FROM services WHERE id = ?',
  service_category: 'SELECT name AS n FROM service_categories WHERE id = ?',
  payment_receipt: 'SELECT receipt_no AS n FROM payment_receipts WHERE id = ?',
  bill: 'SELECT bill_no AS n FROM bills WHERE id = ?',
  sale: 'SELECT bill_no AS n FROM bills WHERE id = ?',
  visit: "SELECT c.full_name AS n FROM visits v JOIN customers c ON c.id = v.customer_id WHERE v.id = ?",
  expense: "SELECT ec.name || ' expense' AS n FROM expenses e JOIN expense_categories ec ON ec.id = e.category_id WHERE e.id = ?",
  stock_receipt: "SELECT COALESCE(NULLIF(invoice_ref, ''), supplier_name, 'Delivery #' || id) AS n FROM stock_purchases WHERE id = ?"
}

function makeNamer(db) {
  const stmts = {}
  const cache = new Map()
  return (type, id) => {
    if (!type || id === null || id === undefined || !LOOKUPS[type]) return null
    const key = `${type}:${id}`
    if (cache.has(key)) return cache.get(key)
    let n = null
    try {
      stmts[type] ??= db.prepare(LOOKUPS[type])
      n = stmts[type].get(id)?.n ?? null
    } catch {
      n = null // a lookup must never break the log
    }
    cache.set(key, n)
    return n
  }
}

/** Remove anything secret-looking (defence in depth; records are scrubbed when written). */
function clean(value) {
  if (Array.isArray(value)) return value.map(clean)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k, v]) => !FORBIDDEN_KEYS.test(k) && v !== '[redacted]').map(([k, v]) => [k, clean(v)]))
  }
  return value
}

function parseDetails(text) {
  if (!text) return {}
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? clean(v) : {}
  } catch {
    return {}
  }
}

function safeCall(fn, d, name) {
  try {
    const v = fn(d, name)
    return v === undefined || v === null || v === false || v === '' ? null : String(v)
  } catch {
    return null // a description must never break the log
  }
}

function describe(row, d, nameOf) {
  const spec = ACTIONS[row.action]
  // Sign-in records about the person's own account: the User column already names them.
  const aboutSelf = row.entity_type === 'user' && row.user_id !== null && String(row.user_id) === row.entity_id && row.action.startsWith('auth.')
  if (aboutSelf) return { title: spec?.title ?? humanKey(row.action.replace(/\./g, ' ')), reference: null, summary: spec?.summary ? safeCall(spec.summary, d, null) : null }
  const lookedUp = nameOf(row.entity_type, row.entity_id)
  const safe = (fn) => {
    try {
      return fn ? fn(d, lookedUp) ?? null : null
    } catch {
      return null
    }
  }
  const title = spec?.title ?? humanKey(row.action.replace(/\./g, ' '))
  const reference = safe(spec?.ref) ?? lookedUp ?? (row.entity_id ? `${humanKey(row.entity_type ?? 'item')} #${row.entity_id}` : null)
  const summary = safe(spec?.summary)
  return { title, reference: reference ? String(reference) : null, summary: summary ? String(summary) : null }
}

/** Details as readable label/value pairs (amounts in rupees, quantities, percentages). */
export function detailFields(action, d) {
  if (action === CHAIN_START_ACTION) {
    return [
      { label: 'Fingerprint format', value: d.chainVersion ?? '—' },
      { label: 'Earlier records covered', value: String(d.coveredCount ?? 0) },
      { label: 'Covered through record', value: d.coveredThroughId ? `#${d.coveredThroughId}` : '—' }
    ]
  }
  const out = []
  const walk = (v, path) => {
    if (out.length >= 200) return
    const key = path.at(-1)
    if (typeof key === 'string' && /tax/i.test(key)) return // tax is not used in Glamzone
    if (Array.isArray(v)) {
      if (!v.length) return out.push({ label: path.map(labelOf).join(' › '), value: '—' })
      v.forEach((x, i) => walk(x, [...path, i + 1]))
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k])
    } else out.push({ label: path.map(labelOf).join(' › '), value: valueOf(key, v) })
  }
  const labelOf = (k) => (typeof k === 'number' ? `#${k}` : SETTING_LABEL[k] ?? humanKey(k))
  const valueOf = (k, v) => {
    if (v === null || v === undefined) return '—'
    if (typeof v === 'boolean') return v ? 'Yes' : 'No'
    if (k === 'method' || k === 'payment_method') return methodName(v)
    if (typeof k === 'string' && typeof v === 'number') {
      if (/(Minor|_minor)$/.test(k)) return rupees(v)
      if (/(Milli|_milli)$/.test(k)) return formatQuantity(v)
      if (/(Bp|_bp)$/.test(k)) return `${v / 100}%`
    }
    return String(v)
  }
  walk(d, [])
  return out
}

// ------------------------------------------------------------------ listing

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

function buildFilter(p) {
  const where = []
  const params = []
  for (const [key, op] of [['from', '>='], ['to', '<']]) {
    if (p[key] !== undefined && p[key] !== null && p[key] !== '') {
      if (typeof p[key] !== 'string' || !ISO_RE.test(p[key])) throw validationError('Invalid date filter.')
      where.push(`a.created_at ${op} ?`)
      params.push(p[key])
    }
  }
  if (p.userId === 'none') where.push('a.user_id IS NULL')
  else if (p.userId !== undefined && p.userId !== null && p.userId !== '') {
    where.push('a.user_id = ?')
    params.push(validId(p.userId, { label: 'User' }))
  }
  if (p.group) {
    const keys = [...ACTIVITY_GROUPS.map((g) => g.key), 'other']
    oneOf(p.group, keys, { label: 'Category' })
    const all = ACTIVITY_GROUPS.flatMap((g) => g.prefixes)
    const prefixes = p.group === 'other' ? all : ACTIVITY_GROUPS.find((g) => g.key === p.group).prefixes
    const prefixSql = "substr(a.action, 1, instr(a.action || '.', '.') - 1)"
    where.push(`${prefixSql} ${p.group === 'other' ? 'NOT IN' : 'IN'} (${prefixes.map(() => '?').join(', ')})`)
    params.push(...prefixes)
  }
  if (p.search !== undefined && p.search !== null && p.search !== '') {
    if (typeof p.search !== 'string' || p.search.length > 100) throw validationError('Search text is too long.')
    const s = p.search.trim()
    if (s) {
      const like = `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      where.push(
        `(a.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR a.action LIKE ? ESCAPE '\\' OR a.entity_id = ? OR a.details LIKE ? ESCAPE '\\')`
      )
      params.push(like, like, like, s, like)
    }
  }
  return { whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '', params }
}

const SELECT = `SELECT a.id, a.user_id, a.username, a.action, a.entity_type, a.entity_id, a.details, a.created_at,
                       u.display_name, u.role
                  FROM audit_log a LEFT JOIN users u ON u.id = a.user_id`

function toItem(r, nameOf) {
  const d = parseDetails(r.details)
  const g = groupOf(r.action)
  return {
    id: r.id,
    at: r.created_at,
    userId: r.user_id,
    username: r.username,
    userName: r.display_name ?? r.username ?? null,
    role: r.role ?? null,
    action: r.action,
    group: g.key,
    groupLabel: g.label,
    ...describe(r, d, nameOf),
    entityType: r.entity_type,
    entityId: r.entity_id
  }
}

const FILTER_FIELDS = ['from', 'to', 'userId', 'group', 'search']

export function listActivity(db, payload) {
  const p = fields(payload, [...FILTER_FIELDS, 'limit', 'offset'])
  const { whereSql, params } = buildFilter(p)
  const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200)
  const offset = Math.max(Number(p.offset) || 0, 0)
  const count = db.prepare(`SELECT COUNT(*) AS n FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ${whereSql}`).get(...params).n
  const nameOf = makeNamer(db)
  const rows = db.prepare(`${SELECT} ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset)
  return { count, rows: rows.map((r) => toItem(r, nameOf)) }
}

export function getActivity(db, payload) {
  const p = fields(payload, ['id'])
  const r = db.prepare(`${SELECT} WHERE a.id = ?`).get(validId(p.id, { label: 'Record' }))
  if (!r) throw validationError('That activity record does not exist.')
  return { ...toItem(r, makeNamer(db)), fields: detailFields(r.action, parseDetails(r.details)) }
}

/** Everyone who appears in the log (including renamed or deactivated accounts). */
export function activityMeta(db) {
  const users = db
    .prepare(
      `SELECT a.user_id AS id, MAX(a.username) AS username, u.display_name, u.role, u.is_active
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.user_id IS NOT NULL GROUP BY a.user_id ORDER BY COALESCE(u.display_name, MAX(a.username))`
    )
    .all()
    .map((u) => ({ id: u.id, name: u.display_name ?? u.username, username: u.username, role: u.role, active: u.is_active === 1 }))
  return { groups: [...ACTIVITY_GROUPS.map(({ key, label }) => ({ key, label })), { key: 'other', label: 'Other' }], users }
}

// ------------------------------------------------------------------ CSV export

const csvCell = (v) => {
  if (v === null || v === undefined) return ''
  const s = String(v)
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s // no spreadsheet formulas
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const pkDate = new Intl.DateTimeFormat('en-CA', { timeZone: SALON_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const pkTime = new Intl.DateTimeFormat('en-GB', { timeZone: SALON_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
export const pakistanDate = (iso) => pkDate.format(new Date(iso))
export const pakistanTime = (iso) => pkTime.format(new Date(iso))

/** CSV of every record matching the filters (newest first). Never contains secrets. */
export function activityCsv(db, payload) {
  const p = fields(payload, FILTER_FIELDS)
  const { whereSql, params } = buildFilter(p)
  const nameOf = makeNamer(db)
  const lines = [
    ['Glamzone activity log'],
    [`Exported ${pakistanDate(new Date().toISOString())} ${pakistanTime(new Date().toISOString())} (Pakistan time). All times below are Pakistan time.`],
    [filterText(db, p)],
    [],
    ['Record', 'Date', 'Time', 'User', 'Username', 'Category', 'Activity', 'Description', 'Item', 'Item type', 'Item ID', 'Details']
  ]
  let records = 0
  for (const r of db.prepare(`${SELECT} ${whereSql} ORDER BY a.id DESC`).iterate(...params)) {
    const it = toItem(r, nameOf)
    const details = detailFields(r.action, parseDetails(r.details))
      .map((f) => `${f.label}: ${f.value}`)
      .join('; ')
    lines.push([
      it.id,
      pakistanDate(it.at),
      pakistanTime(it.at),
      it.userName ?? '(no signed-in user)',
      it.username ?? '',
      it.groupLabel,
      it.title,
      it.summary ?? '',
      it.reference ?? '',
      it.entityType ? humanKey(it.entityType) : '',
      it.entityId ?? '',
      details
    ])
    records++
  }
  return { csv: lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n', records }
}

function filterText(db, p) {
  const parts = []
  if (p.from || p.to) parts.push(`Dates: ${p.from ? pakistanDate(p.from) : 'start'} to ${p.to ? pakistanDate(new Date(Date.parse(p.to) - 1).toISOString()) : 'now'}`)
  if (p.userId === 'none') parts.push('User: no signed-in user')
  else if (p.userId) parts.push(`User: ${db.prepare('SELECT display_name FROM users WHERE id = ?').get(Number(p.userId))?.display_name ?? `#${p.userId}`}`)
  if (p.group) parts.push(`Category: ${[...ACTIVITY_GROUPS, { key: 'other', label: 'Other' }].find((g) => g.key === p.group)?.label}`)
  if (p.search?.trim()) parts.push(`Search: "${p.search.trim()}"`)
  return `Filters: ${parts.length ? parts.join('; ') : 'none (all records)'}`
}

/** The filters in a form safe to keep in the activity record of an export. */
export function filterSummary(p) {
  return Object.fromEntries(FILTER_FIELDS.filter((k) => p?.[k] !== undefined && p[k] !== null && p[k] !== '').map((k) => [k, p[k]]))
}

// ------------------------------------------------------------------ verification

const MAX_ISSUES = 100

/**
 * Recompute the fingerprint chain and report every place it is broken.
 * Detects records that were changed, removed (anywhere, including the newest), inserted,
 * moved, or added without fingerprints — and changes to records from before the chain started.
 */
export function verifyActivityLog(db) {
  const issues = []
  let issueCount = 0
  const add = (issue) => {
    issueCount++
    if (issues.length < MAX_ISSUES) issues.push(issue)
  }
  const at = (r) => ({ id: r.id, at: r.created_at, action: r.action })
  let checked = 0
  let legacyRows = []
  let start = null

  const chain = db.prepare('SELECT start_id, head_id, head_hash FROM audit_chain WHERE id = 1').get()
  start = chain && db.prepare('SELECT * FROM audit_log WHERE id = ?').get(chain.start_id)
  if (!chain || !start || start.action !== CHAIN_START_ACTION) {
    add({ kind: 'chain_start_missing', message: 'The start of the fingerprint chain is missing, so the log cannot be verified. It may have been altered outside Glamzone.' })
    return finish()
  }

  // 1) Records from before the chain started, checked against the block digests.
  let startInfo = {}
  try {
    startInfo = JSON.parse(start.details)
  } catch {
    /* reported below as a modified record */
  }
  const blocks = Array.isArray(startInfo.blocks) ? startInfo.blocks : []
  legacyRows = db.prepare('SELECT id, user_id, username, action, entity_type, entity_id, details, created_at FROM audit_log WHERE id < ? ORDER BY id').all(start.id)
  const coveredThrough = startInfo.coveredThroughId ?? 0
  for (const b of blocks) {
    const rows = legacyRows.filter((r) => r.id >= b.firstId && r.id <= b.lastId)
    if (rows.length !== b.count) {
      add({ kind: 'legacy_missing', fromId: b.firstId, toId: b.lastId, message: rows.length < b.count ? `${b.count - rows.length} record(s) between #${b.firstId} and #${b.lastId} (from before the chain started) are missing.` : `${rows.length - b.count} record(s) were added between #${b.firstId} and #${b.lastId} (from before the chain started).` })
    } else if (legacyDigest(rows) !== b.digest) {
      add({ kind: 'legacy_modified', fromId: b.firstId, toId: b.lastId, message: `One or more records between #${b.firstId} and #${b.lastId} (from before the chain started) were changed.` })
    }
  }
  for (const r of legacyRows) {
    if (r.id > coveredThrough) add({ kind: 'inserted', ...at(r), message: `Record #${r.id} was added before the chain start but is not covered by it (added outside Glamzone).` })
  }
  if (genesisHash(blocks) !== start.prev_hash) {
    add({ kind: 'chain_start_modified', ...at(start), message: 'The record that starts the fingerprint chain was changed.' })
  }

  // 2) The chain itself, record by record.
  let prev = null
  const seen = new Map() // fingerprint -> record id
  for (const r of db.prepare('SELECT * FROM audit_log WHERE id >= ? ORDER BY id').iterate(start.id)) {
    checked++
    if (!r.row_hash || !r.prev_hash) {
      add({ kind: 'unchained', ...at(r), message: `Record #${r.id} has no fingerprint, so it was added outside Glamzone.` })
      prev = r
      continue
    }
    if (rowHash(r, r.prev_hash) !== r.row_hash) {
      add({ kind: 'modified', ...at(r), message: `Record #${r.id} was changed after it was written.` })
    }
    if (prev) {
      if (r.id !== prev.id + 1) {
        const n = r.id - prev.id - 1
        add({ kind: 'missing', fromId: prev.id + 1, toId: r.id - 1, message: n === 1 ? `Record #${prev.id + 1} is missing (removed).` : `Records #${prev.id + 1} to #${r.id - 1} are missing (${n} removed).` })
      } else if (r.prev_hash !== prev.row_hash) {
        const linked = seen.get(r.prev_hash)
        add({
          kind: linked ? 'reordered' : 'broken_link',
          ...at(r),
          message: linked
            ? `Record #${r.id} follows #${linked} in the chain, not #${prev.id}: records were moved or replaced.`
            : `The link between records #${prev.id} and #${r.id} is broken: a record here was replaced, inserted or moved.`
        })
      }
    }
    seen.set(r.row_hash, r.id)
    prev = r
  }

  // 3) The newest records: the chain position records the latest record ever written.
  if (prev && prev.id < chain.head_id) {
    const n = chain.head_id - prev.id
    add({ kind: 'truncated', fromId: prev.id + 1, toId: chain.head_id, message: `The newest ${n} record${n === 1 ? ' is' : 's are'} missing (records after #${prev.id} were removed).` })
  } else if (prev && prev.id === chain.head_id && prev.row_hash !== chain.head_hash) {
    add({ kind: 'modified', ...at(prev), message: `The newest record (#${prev.id}) does not match the recorded chain position.` })
  }
  return finish()

  function finish() {
    return {
      ok: issueCount === 0,
      verifiedAt: new Date().toISOString(),
      checkedRecords: checked + legacyRows.length,
      chainedRecords: checked,
      earlierRecords: legacyRows.length,
      chainStartedAt: start?.created_at ?? null,
      issueCount,
      issues
    }
  }
}
