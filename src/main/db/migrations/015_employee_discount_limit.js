/**
 * Migration 015 — configurable employee discount limit (owner decision 2026-11-26).
 *
 *  - settings.employee_discount_max_bp: the most an employee (Admin) may discount a bill, set by the
 *    Super Admin in Settings. Default 15% (1500 bp); 0 = employees give no discounts.
 *  - Per-account limits of 10% or more are cleared (NULL = follow the employee limit). Under the old
 *    fixed 10% maximum such a value was the same as the standard allowance (anything above 10% was
 *    capped at 10%), so it was never a deliberate restriction and must not hold that employee at 10%
 *    now that the standard is 15%. Genuinely lower limits (below 10%) and "No discounts" are kept.
 */
export default {
  id: 15,
  name: 'employee_discount_limit',
  up: /* sql */ `
    INSERT OR IGNORE INTO settings (key, value) VALUES ('employee_discount_max_bp', '1500');
    UPDATE users SET discount_limit_bp = NULL WHERE role = 'admin' AND discount_limit_bp >= 1000;
  `
}
