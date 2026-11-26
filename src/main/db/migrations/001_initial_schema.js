/**
 * Migration 001 — initial schema.
 *
 * Conventions
 *  - Money:      INTEGER minor units (paisa). Rs 1,250.50 is stored as 125050. Columns end in `_minor`.
 *  - Quantities: INTEGER thousandths. 2.5 bottles is stored as 2500. Columns end in `_milli`.
 *  - Timestamps: ISO-8601 UTC text, e.g. 2026-11-15T09:30:00.000Z (sortable, timezone-safe).
 *  - Records that other records depend on are never hard-deleted; they are deactivated or
 *    soft-deleted (`deleted_at`) so history and reports stay correct.
 *
 * Table groups
 *  - Accounts & people:   users, staff
 *  - Operational records: customers, services, visits, visit_services, products, stock_*
 *  - Financial records:   bills, bill_lines, payments, expenses   (Super Admin only)
 *  - System:              settings, sequences, audit_log
 */

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
const BOOL = (col, def) => `${col} INTEGER NOT NULL DEFAULT ${def} CHECK (${col} IN (0, 1))`
const TIMESTAMPS = `created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW}`

const up = /* sql */ `
-- ===================================================================
-- Accounts & people
-- ===================================================================

-- Staff profiles (stylists, receptionists...). Independent of login accounts.
CREATE TABLE staff (
  id           INTEGER PRIMARY KEY,
  full_name    TEXT NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 120),
  phone        TEXT CHECK (phone IS NULL OR length(phone) <= 30),
  designation  TEXT CHECK (designation IS NULL OR length(designation) <= 80),
  ${BOOL('is_active', 1)},
  ${TIMESTAMPS}
);
CREATE INDEX idx_staff_active ON staff(is_active, full_name);

-- Login accounts. Optionally linked to exactly one staff profile.
CREATE TABLE users (
  id                    INTEGER PRIMARY KEY,
  username              TEXT NOT NULL COLLATE NOCASE UNIQUE
                          CHECK (length(username) BETWEEN 3 AND 40),
  display_name          TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  password_hash         TEXT NOT NULL,
  role                  TEXT NOT NULL CHECK (role IN ('super_admin', 'admin')),
  staff_id              INTEGER UNIQUE REFERENCES staff(id) ON DELETE SET NULL,
  ${BOOL('is_active', 1)},
  ${BOOL('must_change_password', 0)},
  failed_login_count    INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until          TEXT,
  last_login_at         TEXT,
  created_by            INTEGER REFERENCES users(id),
  ${TIMESTAMPS}
);

-- ===================================================================
-- System
-- ===================================================================

-- Key/value application settings. Values are JSON-encoded.
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL CHECK (json_valid(value)),
  updated_at  TEXT NOT NULL DEFAULT ${NOW},
  updated_by  INTEGER REFERENCES users(id)
);

INSERT INTO settings (key, value) VALUES
  ('salon_name',          '"Glamzone"'),
  ('currency_code',       '"PKR"'),
  ('currency_symbol',     '"Rs"'),
  ('currency_minor_units','2'),
  ('tax_enabled',         'false'),
  ('tax_rate_bp',         '0'),        -- basis points: 1600 = 16.00%
  ('tax_label',           '"Sales Tax"'),
  ('bill_prefix',         '"GZ"');

-- Gap-free counters (e.g. bill numbers), incremented inside transactions.
CREATE TABLE sequences (
  name        TEXT PRIMARY KEY,
  next_value  INTEGER NOT NULL CHECK (next_value >= 1)
);
INSERT INTO sequences (name, next_value) VALUES ('bill_no', 1);

-- Append-only audit trail. UPDATE/DELETE are blocked by triggers below.
CREATE TABLE audit_log (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER REFERENCES users(id),
  username     TEXT,                 -- snapshot, readable even if the account is renamed
  action       TEXT NOT NULL,        -- e.g. 'payment.create', 'inventory.adjust'
  entity_type  TEXT,                 -- e.g. 'payment', 'product'
  entity_id    TEXT,
  details      TEXT CHECK (details IS NULL OR json_valid(details)),  -- before/after values
  created_at   TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_entity  ON audit_log(entity_type, entity_id);
CREATE INDEX idx_audit_user    ON audit_log(user_id, created_at);

CREATE TRIGGER trg_audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER trg_audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- ===================================================================
-- Customers
-- ===================================================================

-- Phone is optional and NOT unique (family members may share a number).
-- phone_digits holds only the digits, for searching and duplicate warnings.
CREATE TABLE customers (
  id            INTEGER PRIMARY KEY,
  full_name     TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(full_name)) BETWEEN 1 AND 120),
  phone         TEXT CHECK (phone IS NULL OR length(phone) <= 30),
  phone_digits  TEXT,
  notes         TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by    INTEGER REFERENCES users(id),
  ${TIMESTAMPS},
  deleted_at    TEXT,
  deleted_by    INTEGER REFERENCES users(id)
);
CREATE INDEX idx_customers_name  ON customers(full_name) WHERE deleted_at IS NULL;
CREATE INDEX idx_customers_phone ON customers(phone_digits) WHERE deleted_at IS NULL;

-- ===================================================================
-- Services
-- ===================================================================

CREATE TABLE service_categories (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 80),
  ${BOOL('is_active', 1)},
  ${TIMESTAMPS}
);

CREATE TABLE services (
  id                INTEGER PRIMARY KEY,
  category_id       INTEGER NOT NULL REFERENCES service_categories(id) ON DELETE RESTRICT,
  name              TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(name)) BETWEEN 1 AND 120),
  price_minor       INTEGER NOT NULL CHECK (price_minor >= 0),          -- financial
  duration_minutes  INTEGER CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 1440),
  description       TEXT CHECK (description IS NULL OR length(description) <= 1000),
  ${BOOL('is_active', 1)},
  ${TIMESTAMPS},
  UNIQUE (category_id, name)
);
CREATE INDEX idx_services_active ON services(is_active, name);

-- ===================================================================
-- Visits (operational: who came, when, what was done, by whom)
-- ===================================================================

CREATE TABLE visits (
  id             INTEGER PRIMARY KEY,
  customer_id    INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  visit_at       TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  notes          TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by     INTEGER NOT NULL REFERENCES users(id),
  ${TIMESTAMPS},
  cancelled_at   TEXT,
  cancelled_by   INTEGER REFERENCES users(id),
  cancel_reason  TEXT
);
CREATE INDEX idx_visits_customer ON visits(customer_id, visit_at);
CREATE INDEX idx_visits_at       ON visits(visit_at);

-- One row per service performed in a visit, with the staff member who performed it.
CREATE TABLE visit_services (
  id            INTEGER PRIMARY KEY,
  visit_id      INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  service_id    INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  staff_id      INTEGER REFERENCES staff(id) ON DELETE RESTRICT,
  service_name  TEXT NOT NULL            -- snapshot, so history survives renames
);
CREATE INDEX idx_visit_services_visit   ON visit_services(visit_id);
CREATE INDEX idx_visit_services_service ON visit_services(service_id);
CREATE INDEX idx_visit_services_staff   ON visit_services(staff_id);

-- ===================================================================
-- Inventory
-- ===================================================================

CREATE TABLE product_categories (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 80),
  ${BOOL('is_active', 1)},
  ${TIMESTAMPS}
);

-- stock_qty_milli is maintained ONLY by inserting into stock_movements (see triggers).
CREATE TABLE products (
  id                  INTEGER PRIMARY KEY,
  category_id         INTEGER NOT NULL REFERENCES product_categories(id) ON DELETE RESTRICT,
  name                TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(name)) BETWEEN 1 AND 120),
  sku                 TEXT COLLATE NOCASE CHECK (sku IS NULL OR length(sku) <= 60),
  unit                TEXT NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  stock_qty_milli     INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty_milli >= 0),
  min_stock_milli     INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_milli >= 0),
  ${BOOL('is_retail', 0)},                                               -- sellable to customers
  retail_price_minor  INTEGER CHECK (retail_price_minor IS NULL OR retail_price_minor >= 0), -- financial
  ${BOOL('is_active', 1)},
  ${TIMESTAMPS},
  deleted_at          TEXT,
  deleted_by          INTEGER REFERENCES users(id)
);
CREATE UNIQUE INDEX ux_products_name ON products(name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX ux_products_sku  ON products(sku)  WHERE sku IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_products_category   ON products(category_id);

-- Incoming stock documents. Costs are financial and may be filled in later by Super Admin.
CREATE TABLE stock_purchases (
  id             INTEGER PRIMARY KEY,
  supplier_name  TEXT CHECK (supplier_name IS NULL OR length(supplier_name) <= 120),
  invoice_ref    TEXT CHECK (invoice_ref IS NULL OR length(invoice_ref) <= 60),
  purchased_at   TEXT NOT NULL,
  notes          TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by     INTEGER NOT NULL REFERENCES users(id),
  ${TIMESTAMPS}
);
CREATE INDEX idx_stock_purchases_at ON stock_purchases(purchased_at);

CREATE TABLE stock_purchase_items (
  id               INTEGER PRIMARY KEY,
  purchase_id      INTEGER NOT NULL REFERENCES stock_purchases(id) ON DELETE RESTRICT,
  product_id       INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity_milli   INTEGER NOT NULL CHECK (quantity_milli > 0),
  line_cost_minor  INTEGER CHECK (line_cost_minor IS NULL OR line_cost_minor >= 0)  -- financial
);
CREATE INDEX idx_purchase_items_purchase ON stock_purchase_items(purchase_id);
CREATE INDEX idx_purchase_items_product  ON stock_purchase_items(product_id);

-- ===================================================================
-- Financial records (Super Admin only; Admin endpoints never read amounts)
-- ===================================================================

-- A bill belongs to at most one visit; retail-only sales have no visit.
-- Paid amount is NOT stored: it is always derived from non-void payments.
CREATE TABLE bills (
  id               INTEGER PRIMARY KEY,
  bill_no          TEXT NOT NULL UNIQUE,
  visit_id         INTEGER UNIQUE REFERENCES visits(id) ON DELETE RESTRICT,
  customer_id      INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
  bill_at          TEXT NOT NULL,
  subtotal_minor   INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  discount_minor   INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  discount_reason  TEXT,
  tax_rate_bp      INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  tax_minor        INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor      INTEGER NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  payment_status   TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'partial', 'paid')),
  ${BOOL('is_void', 0)},
  void_reason      TEXT,
  voided_by        INTEGER REFERENCES users(id),
  voided_at        TEXT,
  created_by       INTEGER NOT NULL REFERENCES users(id),
  ${TIMESTAMPS},
  CHECK (discount_minor <= subtotal_minor),
  CHECK (total_minor = subtotal_minor - discount_minor + tax_minor)
);
CREATE INDEX idx_bills_at       ON bills(bill_at);
CREATE INDEX idx_bills_customer ON bills(customer_id);
CREATE INDEX idx_bills_status   ON bills(payment_status) WHERE is_void = 0;

CREATE TABLE bill_lines (
  id                INTEGER PRIMARY KEY,
  bill_id           INTEGER NOT NULL REFERENCES bills(id) ON DELETE RESTRICT,
  line_type         TEXT NOT NULL CHECK (line_type IN ('service', 'product')),
  visit_service_id  INTEGER UNIQUE REFERENCES visit_services(id) ON DELETE RESTRICT,
  product_id        INTEGER REFERENCES products(id) ON DELETE RESTRICT,
  staff_id          INTEGER REFERENCES staff(id) ON DELETE RESTRICT,   -- for staff performance
  description       TEXT NOT NULL,
  quantity_milli    INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_price_minor  INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor  INTEGER NOT NULL CHECK (line_total_minor >= 0),
  CHECK (
    (line_type = 'service' AND visit_service_id IS NOT NULL AND product_id IS NULL) OR
    (line_type = 'product' AND product_id IS NOT NULL AND visit_service_id IS NULL)
  )
);
CREATE INDEX idx_bill_lines_bill    ON bill_lines(bill_id);
CREATE INDEX idx_bill_lines_product ON bill_lines(product_id);
CREATE INDEX idx_bill_lines_staff   ON bill_lines(staff_id);

-- Payments are never edited: a correction voids the original and inserts a replacement.
CREATE TABLE payments (
  id                   INTEGER PRIMARY KEY,
  bill_id              INTEGER NOT NULL REFERENCES bills(id) ON DELETE RESTRICT,
  method               TEXT NOT NULL CHECK (method IN ('cash', 'card', 'online')),
  amount_minor         INTEGER NOT NULL CHECK (amount_minor > 0),
  received_at          TEXT NOT NULL,
  received_by          INTEGER NOT NULL REFERENCES users(id),
  reference            TEXT CHECK (reference IS NULL OR length(reference) <= 80),
  notes                TEXT CHECK (notes IS NULL OR length(notes) <= 500),
  replaces_payment_id  INTEGER REFERENCES payments(id),
  ${BOOL('is_void', 0)},
  voided_at            TEXT,
  voided_by            INTEGER REFERENCES users(id),
  void_reason          TEXT,
  created_at           TEXT NOT NULL DEFAULT ${NOW},
  CHECK (is_void = 0 OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE INDEX idx_payments_bill     ON payments(bill_id);
CREATE INDEX idx_payments_received ON payments(received_at) WHERE is_void = 0;

-- Only the void columns of a payment may change, and a void cannot be undone.
CREATE TRIGGER trg_payments_immutable BEFORE UPDATE ON payments
WHEN NEW.bill_id IS NOT OLD.bill_id OR NEW.method IS NOT OLD.method
  OR NEW.amount_minor IS NOT OLD.amount_minor OR NEW.received_at IS NOT OLD.received_at
  OR NEW.received_by IS NOT OLD.received_by OR NEW.created_at IS NOT OLD.created_at
  OR NEW.replaces_payment_id IS NOT OLD.replaces_payment_id
  OR (OLD.is_void = 1 AND NEW.is_void = 0)
BEGIN SELECT RAISE(ABORT, 'payments are immutable; void and re-enter instead'); END;
CREATE TRIGGER trg_payments_no_delete BEFORE DELETE ON payments
BEGIN SELECT RAISE(ABORT, 'payments cannot be deleted; void instead'); END;

CREATE TABLE expense_categories (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 80),
  ${BOOL('is_active', 1)},
  ${TIMESTAMPS}
);

CREATE TABLE expenses (
  id              INTEGER PRIMARY KEY,
  category_id     INTEGER NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT,
  amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
  expense_date    TEXT NOT NULL CHECK (expense_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  description     TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
  payment_method  TEXT CHECK (payment_method IS NULL OR payment_method IN ('cash', 'card', 'online', 'bank')),
  created_by      INTEGER NOT NULL REFERENCES users(id),
  ${TIMESTAMPS},
  deleted_at      TEXT,
  deleted_by      INTEGER REFERENCES users(id)
);
CREATE INDEX idx_expenses_date ON expenses(expense_date) WHERE deleted_at IS NULL;

-- ===================================================================
-- Stock ledger (every quantity change, append-only)
-- ===================================================================

CREATE TABLE stock_movements (
  id                 INTEGER PRIMARY KEY,
  product_id         INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  movement_type      TEXT NOT NULL CHECK (movement_type IN
                       ('purchase', 'adjustment', 'sale', 'sale_reversal', 'service_usage')),
  qty_change_milli   INTEGER NOT NULL CHECK (qty_change_milli <> 0),
  qty_before_milli   INTEGER NOT NULL CHECK (qty_before_milli >= 0),
  qty_after_milli    INTEGER NOT NULL CHECK (qty_after_milli >= 0),
  reason             TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  purchase_item_id   INTEGER REFERENCES stock_purchase_items(id),
  bill_line_id       INTEGER REFERENCES bill_lines(id),
  performed_by       INTEGER NOT NULL REFERENCES users(id),
  created_at         TEXT NOT NULL DEFAULT ${NOW},
  CHECK (qty_after_milli = qty_before_milli + qty_change_milli)
);
CREATE INDEX idx_stock_movements_product ON stock_movements(product_id, created_at);
CREATE INDEX idx_stock_movements_created ON stock_movements(created_at);

-- The ledger must start from the product's real current quantity...
CREATE TRIGGER trg_stock_movements_consistent BEFORE INSERT ON stock_movements
WHEN NEW.qty_before_milli IS NOT (SELECT stock_qty_milli FROM products WHERE id = NEW.product_id)
BEGIN SELECT RAISE(ABORT, 'stock movement does not match current product quantity'); END;

-- ...and the product's quantity is updated from the ledger, never independently.
CREATE TRIGGER trg_stock_movements_apply AFTER INSERT ON stock_movements
BEGIN
  UPDATE products
     SET stock_qty_milli = NEW.qty_after_milli,
         updated_at = ${NOW}
   WHERE id = NEW.product_id;
END;

CREATE TRIGGER trg_stock_movements_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
CREATE TRIGGER trg_stock_movements_no_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
`

export default { id: 1, name: 'initial_schema', up }
