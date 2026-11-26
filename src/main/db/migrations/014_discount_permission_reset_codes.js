/**
 * Migration 014 — explicit "No discounts" for an employee, and six-digit email reset codes.
 *
 *  - users.discounts_disabled: the owner can switch discounts OFF for an Admin. When 0 (default), the
 *    Admin may give up to 10% (or the lower users.discount_limit_bp). Owner accounts never carry it.
 *    Existing accounts keep their behaviour (0 = discounts allowed up to the employee limit).
 *  - password_reset_tokens.code_hash: a reset email now carries TWO secrets — a long one-time token in
 *    the glamzone:// link (stored as token_hash, unchanged) and a six-digit code for typing by hand.
 *    Only a salted SHA-256 of the code is stored (salt = the row's token_hash). Older rows have NULL
 *    here and simply cannot be used with a six-digit code.
 *
 * Additive only: no existing data changes.
 */
export default {
  id: 14,
  name: 'discount_permission_reset_codes',
  up: /* sql */ `
    ALTER TABLE users ADD COLUMN discounts_disabled INTEGER NOT NULL DEFAULT 0 CHECK (discounts_disabled IN (0, 1));
    CREATE TRIGGER trg_users_owner_no_discounts_disabled BEFORE UPDATE OF discounts_disabled ON users
    WHEN NEW.role = 'super_admin' AND NEW.discounts_disabled <> 0
    BEGIN SELECT RAISE(ABORT, 'Discount permissions apply to Admin accounts only'); END;

    ALTER TABLE password_reset_tokens ADD COLUMN code_hash TEXT CHECK (code_hash IS NULL OR length(code_hash) = 64);
  `
}
