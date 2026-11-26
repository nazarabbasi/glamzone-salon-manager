/**
 * Migration 002
 *  - Owner recovery key (hash only)
 *  - Database-level guarantees: exactly one Super Admin, roles can never change
 *  - Customer contact details and normalised keys for search / duplicate detection
 */
import { nameKey, phoneKey } from '../../lib/normalize.js'

const sql = /* sql */ `
ALTER TABLE users ADD COLUMN recovery_key_hash TEXT;

-- At most one Super Admin can ever exist.
CREATE UNIQUE INDEX ux_users_single_super_admin ON users(role) WHERE role = 'super_admin';

-- No promotion or demotion, whatever the application code does.
CREATE TRIGGER trg_users_role_immutable BEFORE UPDATE OF role ON users
WHEN NEW.role IS NOT OLD.role
BEGIN SELECT RAISE(ABORT, 'user roles cannot be changed'); END;

ALTER TABLE customers ADD COLUMN email   TEXT CHECK (email IS NULL OR length(email) <= 120);
ALTER TABLE customers ADD COLUMN address TEXT CHECK (address IS NULL OR length(address) <= 300);
ALTER TABLE customers ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_customers_name_key ON customers(name_key) WHERE deleted_at IS NULL;
`

function up(db) {
  db.exec(sql)
  // Backfill normalised keys for any existing customers.
  const update = db.prepare('UPDATE customers SET name_key = ?, phone_digits = ? WHERE id = ?')
  for (const c of db.prepare('SELECT id, full_name, phone FROM customers').all()) {
    update.run(nameKey(c.full_name), phoneKey(c.phone), c.id)
  }
}

export default { id: 2, name: 'accounts_and_customers', up }
