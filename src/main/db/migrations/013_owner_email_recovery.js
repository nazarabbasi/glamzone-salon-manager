/**
 * Migration 013 — owner email and email-based password recovery.
 *
 *  - users.email / users.email_verified_at: the Super Admin's registered email, set only after the
 *    address was proven with a code sent to it. Admin accounts have no email (owner decision:
 *    Admins are reset by the owner with a temporary password).
 *  - password_reset_tokens: one row per reset email. Only a SHA-256 hash of the one-time code is
 *    stored, never the code. A token is usable once, until expires_at (20 minutes), and only while
 *    neither used_at nor invalidated_at is set. Rows are kept as history.
 *
 * The email-sending account (Gmail address + App Password) is NOT stored here: it lives only on this
 * computer, protected by Windows, outside the database and outside backups (security/mailSettings.js).
 */
const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

export default {
  id: 13,
  name: 'owner_email_recovery',
  up: /* sql */ `
    ALTER TABLE users ADD COLUMN email TEXT CHECK (email IS NULL OR (length(email) BETWEEN 3 AND 254 AND email = lower(email) AND instr(email, '@') > 1));
    ALTER TABLE users ADD COLUMN email_verified_at TEXT;
    CREATE UNIQUE INDEX idx_users_email ON users(email) WHERE email IS NOT NULL;

    CREATE TABLE password_reset_tokens (
      id                  INTEGER PRIMARY KEY,
      user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      token_hash          TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
      created_at          TEXT NOT NULL DEFAULT ${NOW},
      expires_at          TEXT NOT NULL,
      used_at             TEXT,
      invalidated_at      TEXT,
      invalidated_reason  TEXT
    );
    CREATE INDEX idx_password_reset_tokens_user ON password_reset_tokens(user_id, created_at);
  `
}
