/** Read application settings (values are stored JSON-encoded). */

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? JSON.parse(row.value) : fallback
}

/** Tax configuration used when creating bills. */
export function getTaxConfig(db) {
  const enabled = getSetting(db, 'tax_enabled', false) === true
  const rateBp = enabled ? Number(getSetting(db, 'tax_rate_bp', 0)) || 0 : 0
  return { enabled, rateBp }
}

/** Text setting: trimmed, single spaces, within length limits; undefined when invalid. */
const textSetting = ({ min = 0, max }) => (v) => {
  if (typeof v !== 'string') return undefined
  const s = v.trim().replace(/\s+/g, ' ')
  return s.length >= min && s.length <= max ? s : undefined
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const intIn = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined)
/** The fingerprint match threshold can never be configured below this (SourceAFIS ≈ 0.01% false match rate). */
export const MIN_MATCH_THRESHOLD = 40

/** Default employee discount limit in basis points (owner decision 2026-11-26: 15%, previously a fixed 10%). */
export const DEFAULT_EMPLOYEE_MAX_DISCOUNT_BP = 1500

/** Sign-out-after-inactivity choices, in minutes. */
export const IDLE_TIMEOUT_CHOICES = [10, 15, 30, 60]
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 30

/**
 * Owner-editable preferences (Settings page). Each key is listed explicitly with its validator
 * and default; anything else is refused. Values are stored in the settings table (in the
 * database under %APPDATA%), so they survive restarts and app updates.
 */
export const OWNER_SETTINGS = {
  barcode_scanner_enabled: {
    field: 'barcodeScannerEnabled',
    label: 'Barcode scanner',
    default: false,
    parse: (v) => (typeof v === 'boolean' ? v : undefined)
  },
  idle_timeout_minutes: {
    field: 'idleTimeoutMinutes',
    label: 'Sign out after inactivity',
    default: DEFAULT_IDLE_TIMEOUT_MINUTES,
    parse: (v) => (IDLE_TIMEOUT_CHOICES.includes(v) ? v : undefined)
  },
  // Most an employee (Admin) may discount a bill, in basis points (0 = employees give no discounts).
  // Enforced on every request in services/discounts.js; a lower per-account limit still applies.
  employee_discount_max_bp: {
    field: 'employeeDiscountMaxBp',
    label: 'Employee discount limit',
    default: DEFAULT_EMPLOYEE_MAX_DISCOUNT_BP,
    parse: intIn(0, 10000)
  },
  // ---- receipt printer
  receipt_printer_name: {
    field: 'receiptPrinterName',
    label: 'Receipt printer',
    default: null,
    parse: (v) => (v === null || v === '' ? null : textSetting({ min: 1, max: 200 })(v)),
    allowNull: true
  },
  receipt_auto_print: { field: 'receiptAutoPrint', label: 'Print automatically', default: true, parse: (v) => (typeof v === 'boolean' ? v : undefined) },
  receipt_copies: { field: 'receiptCopies', label: 'Copies', default: 1, parse: (v) => ([1, 2].includes(v) ? v : undefined) },
  receipt_width_mm: { field: 'receiptWidthMm', label: 'Printable width', default: 72, parse: (v) => ([72, 64].includes(v) ? v : undefined) },
  receipt_salon_name: { field: 'receiptSalonName', label: 'Salon name', default: 'GLAMZONE SALON', parse: textSetting({ min: 1, max: 60 }) },
  receipt_address: { field: 'receiptAddress', label: 'Address', default: 'Main Boulevard, Lahore', parse: textSetting({ max: 80 }) },
  receipt_phone: { field: 'receiptPhone', label: 'Telephone', default: '042-1234567', parse: textSetting({ max: 40 }) },
  receipt_whatsapp: { field: 'receiptWhatsapp', label: 'WhatsApp', default: '0311-7654321', parse: textSetting({ max: 40 }) },
  receipt_footer: { field: 'receiptFooter', label: 'Footer message', default: 'Thank you for visiting Glamzone!', parse: textSetting({ max: 120 }) },
  // Print each service's and product's price on customer receipts (the customer's own bill).
  receipt_show_item_prices: { field: 'receiptShowItemPrices', label: 'Print item prices on receipts', default: true, parse: (v) => (typeof v === 'boolean' ? v : undefined) },
  // Print the original GLAMZONE / by Sonia Imran logo at the top of receipts (replaces the name line).
  receipt_show_logo: { field: 'receiptShowLogo', label: 'Print the Glamzone logo on receipts', default: true, parse: (v) => (typeof v === 'boolean' ? v : undefined) },

  // ---- fingerprint attendance (docs/fingerprint-attendance.md). Off until the owner turns it on.
  attendance_enabled: { field: 'attendanceEnabled', label: 'Fingerprint attendance', default: false, parse: (v) => (typeof v === 'boolean' ? v : undefined) },
  attendance_day_start: { field: 'attendanceDayStart', label: 'Working day starts at', default: '04:00', parse: (v) => (typeof v === 'string' && HHMM.test(v) ? v : undefined) },
  attendance_late_grace_minutes: { field: 'attendanceLateGraceMinutes', label: 'Late after (grace minutes)', default: 10, parse: intIn(0, 120) },
  attendance_duplicate_seconds: { field: 'attendanceDuplicateSeconds', label: 'Ignore repeat scans within (seconds)', default: 120, parse: intIn(30, 600) },
  attendance_confirm_seconds: { field: 'attendanceConfirmSeconds', label: 'Show confirmation for (seconds)', default: 5, parse: intIn(2, 15) },
  // Overtime (owner decision 2026-11-22): normal hours 10:00–20:30; staying until 21:15 is NOT overtime.
  // A check-out after this time is overtime, counted from this time (not from closing time).
  attendance_overtime_after: { field: 'attendanceOvertimeAfter', label: 'Overtime starts after', default: '21:15', parse: (v) => (typeof v === 'string' && HHMM.test(v) ? v : undefined) },
  // Provisional until the validation gates (G1/G2) are complete — never below 40.
  attendance_match_threshold: { field: 'attendanceMatchThreshold', label: 'Fingerprint match threshold', default: 40, parse: intIn(MIN_MATCH_THRESHOLD, 200) },
  attendance_enrol_impressions: { field: 'attendanceEnrolImpressions', label: 'Enrolment impressions per finger', default: 3, parse: (v) => ([3, 4].includes(v) ? v : undefined) },
  attendance_enrol_min_agreement: { field: 'attendanceEnrolMinAgreement', label: 'Enrolment minimum agreement', default: 60, parse: intIn(MIN_MATCH_THRESHOLD, 200) },
  reception_start_with_windows: { field: 'receptionStartWithWindows', label: 'Start Glamzone with Windows', default: false, parse: (v) => (typeof v === 'boolean' ? v : undefined) },
  reception_close_to_tray: { field: 'receptionCloseToTray', label: 'Close button keeps Glamzone in the tray', default: true, parse: (v) => (typeof v === 'boolean' ? v : undefined) },
  // Stays off until the extended overnight display-off test has passed (screen-on is the fallback).
  reception_allow_display_off: { field: 'receptionAllowDisplayOff', label: 'Allow the screen to turn off', default: false, parse: (v) => (typeof v === 'boolean' ? v : undefined) }
}

export function ownerSettings(db) {
  return Object.fromEntries(Object.entries(OWNER_SETTINGS).map(([key, s]) => [s.field, getSetting(db, key, s.default)]))
}

/** Current idle timeout in milliseconds (falls back to 30 minutes if the stored value is invalid). */
export function idleTimeoutMs(db) {
  const m = getSetting(db, 'idle_timeout_minutes', DEFAULT_IDLE_TIMEOUT_MINUTES)
  return (IDLE_TIMEOUT_CHOICES.includes(m) ? m : DEFAULT_IDLE_TIMEOUT_MINUTES) * 60_000
}
