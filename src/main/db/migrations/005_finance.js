/**
 * Migration 005 — finance (Phase 6).
 *
 * - payment_receipts: one row per collection (may pay several bills of one customer, with
 *   several methods). The individual payments table keeps one row per bill x method.
 *   Receipts and payments are permanent: only voiding is possible, and a correction is a
 *   new receipt that points at the voided one.
 * - Database guards: a payment can never exceed what is still due on its bill, can never
 *   be added to a void bill, and must belong to a receipt.
 * - bills.discount_type / discount_value: how the discount was specified (fixed amount or
 *   percentage), so corrections can recompute a percentage discount.
 * - bill_discounts: permanent discount history.
 * - users.discount_limit_bp: per-Admin maximum percentage discount (NULL = none).
 * - expenses: payee/reference/notes/staff link, delete reason, and an append-only
 *   expense_revisions table (before/after, who, when, why).
 * - Inventory purchases can never be booked as an operating expense category.
 *
 * No cost figures are stored for stock movements: cost of goods sold is derived by
 * replaying the stock ledger with weighted average cost (services/costing.js).
 */
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"

const up = /* sql */ `
-- ------------------------------------------------------------------ payment receipts
CREATE TABLE payment_receipts (
  id                   INTEGER PRIMARY KEY,
  receipt_no           TEXT NOT NULL UNIQUE,
  customer_id          INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
  received_at          TEXT NOT NULL,
  received_by          INTEGER NOT NULL REFERENCES users(id),
  amount_minor         INTEGER NOT NULL CHECK (amount_minor > 0),
  cash_received_minor  INTEGER CHECK (cash_received_minor IS NULL OR cash_received_minor >= 0),
  change_minor         INTEGER NOT NULL DEFAULT 0 CHECK (change_minor >= 0),
  notes                TEXT CHECK (notes IS NULL OR length(notes) <= 500),
  replaces_receipt_id  INTEGER REFERENCES payment_receipts(id),
  is_void              INTEGER NOT NULL DEFAULT 0 CHECK (is_void IN (0, 1)),
  voided_at            TEXT,
  voided_by            INTEGER REFERENCES users(id),
  void_reason          TEXT,
  created_at           TEXT NOT NULL DEFAULT ${NOW},
  CHECK (is_void = 0 OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE INDEX idx_receipts_received ON payment_receipts(received_at);
CREATE INDEX idx_receipts_customer ON payment_receipts(customer_id);
-- A voided collection can be replaced by at most one corrected collection.
CREATE UNIQUE INDEX ux_receipts_replaces ON payment_receipts(replaces_receipt_id) WHERE replaces_receipt_id IS NOT NULL;

CREATE TRIGGER trg_receipts_immutable BEFORE UPDATE ON payment_receipts
WHEN NEW.receipt_no IS NOT OLD.receipt_no OR NEW.customer_id IS NOT OLD.customer_id
  OR NEW.received_at IS NOT OLD.received_at OR NEW.received_by IS NOT OLD.received_by
  OR NEW.amount_minor IS NOT OLD.amount_minor OR NEW.cash_received_minor IS NOT OLD.cash_received_minor
  OR NEW.change_minor IS NOT OLD.change_minor OR NEW.notes IS NOT OLD.notes
  OR NEW.replaces_receipt_id IS NOT OLD.replaces_receipt_id OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.is_void = 1)
BEGIN SELECT RAISE(ABORT, 'payment receipts are immutable; void and re-enter instead'); END;
CREATE TRIGGER trg_receipts_no_delete BEFORE DELETE ON payment_receipts
BEGIN SELECT RAISE(ABORT, 'payment receipts cannot be deleted; void instead'); END;

-- ------------------------------------------------------------------ payments
ALTER TABLE payments ADD COLUMN receipt_id INTEGER REFERENCES payment_receipts(id);
CREATE INDEX idx_payments_receipt ON payments(receipt_id);

DROP TRIGGER trg_payments_immutable;
CREATE TRIGGER trg_payments_immutable BEFORE UPDATE ON payments
WHEN NEW.bill_id IS NOT OLD.bill_id OR NEW.method IS NOT OLD.method
  OR NEW.amount_minor IS NOT OLD.amount_minor OR NEW.received_at IS NOT OLD.received_at
  OR NEW.received_by IS NOT OLD.received_by OR NEW.created_at IS NOT OLD.created_at
  OR NEW.replaces_payment_id IS NOT OLD.replaces_payment_id OR NEW.receipt_id IS NOT OLD.receipt_id
  OR NEW.reference IS NOT OLD.reference OR NEW.notes IS NOT OLD.notes
  OR (OLD.is_void = 1)
BEGIN SELECT RAISE(ABORT, 'payments are immutable; void and re-enter instead'); END;

CREATE TRIGGER trg_payments_need_receipt BEFORE INSERT ON payments
WHEN NEW.receipt_id IS NULL OR NEW.is_void <> 0
BEGIN SELECT RAISE(ABORT, 'payments must be recorded through a payment receipt'); END;

CREATE TRIGGER trg_payments_open_bill BEFORE INSERT ON payments
WHEN (SELECT is_void FROM bills WHERE id = NEW.bill_id) <> 0
BEGIN SELECT RAISE(ABORT, 'payments cannot be recorded on a void bill'); END;

-- Never more than the bill total in valid payments (no overpayment, no customer credit).
CREATE TRIGGER trg_payments_no_overpay BEFORE INSERT ON payments
WHEN NEW.amount_minor + (SELECT COALESCE(SUM(amount_minor), 0) FROM payments WHERE bill_id = NEW.bill_id AND is_void = 0)
     > (SELECT total_minor FROM bills WHERE id = NEW.bill_id)
BEGIN SELECT RAISE(ABORT, 'payment exceeds the amount due on the bill'); END;

-- A bill's total can never drop below what has been paid on it.
CREATE TRIGGER trg_bills_not_below_paid BEFORE UPDATE OF total_minor ON bills
WHEN NEW.total_minor < (SELECT COALESCE(SUM(amount_minor), 0) FROM payments WHERE bill_id = NEW.id AND is_void = 0)
BEGIN SELECT RAISE(ABORT, 'bill total cannot be less than the amount already paid'); END;

-- A bill with valid payments cannot be voided.
CREATE TRIGGER trg_bills_void_unpaid BEFORE UPDATE OF is_void ON bills
WHEN NEW.is_void = 1 AND OLD.is_void = 0
 AND EXISTS (SELECT 1 FROM payments WHERE bill_id = NEW.id AND is_void = 0)
BEGIN SELECT RAISE(ABORT, 'a bill with payments cannot be voided; void the payments first'); END;

INSERT INTO sequences (name, next_value) VALUES ('receipt_no', 1);
INSERT INTO settings (key, value) VALUES ('receipt_prefix', '"RC"');

-- ------------------------------------------------------------------ discounts
ALTER TABLE bills ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'fixed', 'percent'));
-- fixed: paisa; percent: basis points (1000 = 10.00%)
ALTER TABLE bills ADD COLUMN discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0);

CREATE TRIGGER trg_bills_discount_shape BEFORE UPDATE OF discount_type, discount_value, discount_minor ON bills
WHEN (NEW.discount_type = 'none' AND (NEW.discount_value <> 0 OR NEW.discount_minor <> 0))
  OR (NEW.discount_type = 'percent' AND (NEW.discount_value < 1 OR NEW.discount_value > 10000))
  OR (NEW.discount_type = 'fixed' AND NEW.discount_value <> NEW.discount_minor)
BEGIN SELECT RAISE(ABORT, 'inconsistent bill discount'); END;

CREATE TABLE bill_discounts (
  id               INTEGER PRIMARY KEY,
  bill_id          INTEGER NOT NULL REFERENCES bills(id) ON DELETE RESTRICT,
  before_type      TEXT NOT NULL,
  before_value     INTEGER NOT NULL,
  before_minor     INTEGER NOT NULL,
  after_type       TEXT NOT NULL CHECK (after_type IN ('none', 'fixed', 'percent')),
  after_value      INTEGER NOT NULL,
  after_minor      INTEGER NOT NULL,
  reason           TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 300),
  changed_by       INTEGER NOT NULL REFERENCES users(id),
  changed_at       TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX idx_bill_discounts_bill ON bill_discounts(bill_id);
CREATE TRIGGER trg_bill_discounts_no_update BEFORE UPDATE ON bill_discounts
BEGIN SELECT RAISE(ABORT, 'discount history is permanent'); END;
CREATE TRIGGER trg_bill_discounts_no_delete BEFORE DELETE ON bill_discounts
BEGIN SELECT RAISE(ABORT, 'discount history is permanent'); END;

-- Per-Admin maximum percentage discount; NULL = may not give discounts.
ALTER TABLE users ADD COLUMN discount_limit_bp INTEGER CHECK (discount_limit_bp IS NULL OR discount_limit_bp BETWEEN 1 AND 10000);
CREATE TRIGGER trg_users_owner_no_discount_limit BEFORE UPDATE OF discount_limit_bp ON users
WHEN NEW.role = 'super_admin' AND NEW.discount_limit_bp IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'discount limits apply to Admin accounts only'); END;

-- ------------------------------------------------------------------ expenses
ALTER TABLE expenses ADD COLUMN payee     TEXT CHECK (payee IS NULL OR length(payee) <= 120);
ALTER TABLE expenses ADD COLUMN reference TEXT CHECK (reference IS NULL OR length(reference) <= 60);
ALTER TABLE expenses ADD COLUMN notes     TEXT CHECK (notes IS NULL OR length(notes) <= 1000);
ALTER TABLE expenses ADD COLUMN staff_id  INTEGER REFERENCES staff(id);
ALTER TABLE expenses ADD COLUMN delete_reason TEXT CHECK (delete_reason IS NULL OR length(delete_reason) <= 300);

CREATE TRIGGER trg_expenses_no_delete BEFORE DELETE ON expenses
BEGIN SELECT RAISE(ABORT, 'expenses cannot be removed; mark them deleted with a reason'); END;
CREATE TRIGGER trg_expenses_deleted_final BEFORE UPDATE ON expenses
WHEN OLD.deleted_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'a deleted expense cannot be changed'); END;

CREATE TABLE expense_revisions (
  id           INTEGER PRIMARY KEY,
  expense_id   INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  action       TEXT NOT NULL CHECK (action IN ('create', 'edit', 'delete')),
  before_json  TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json   TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  reason       TEXT CHECK (reason IS NULL OR length(reason) <= 300),
  changed_by   INTEGER NOT NULL REFERENCES users(id),
  changed_at   TEXT NOT NULL DEFAULT ${NOW},
  CHECK (action = 'create' OR (reason IS NOT NULL AND length(trim(reason)) >= 1))
);
CREATE INDEX idx_expense_revisions_expense ON expense_revisions(expense_id);
CREATE TRIGGER trg_expense_revisions_no_update BEFORE UPDATE ON expense_revisions
BEGIN SELECT RAISE(ABORT, 'expense history is permanent'); END;
CREATE TRIGGER trg_expense_revisions_no_delete BEFORE DELETE ON expense_revisions
BEGIN SELECT RAISE(ABORT, 'expense history is permanent'); END;

CREATE INDEX idx_expenses_category ON expenses(category_id, expense_date);

-- Stock purchases are inventory (an asset), never an operating expense: avoid double-counting.
CREATE TRIGGER trg_expense_categories_no_inventory BEFORE INSERT ON expense_categories
WHEN lower(NEW.name) LIKE '%inventory%' OR lower(NEW.name) LIKE '%stock%'
  OR (lower(NEW.name) LIKE '%purchase%' AND lower(NEW.name) LIKE '%product%')
BEGIN SELECT RAISE(ABORT, 'inventory purchases are recorded through stock receipts, not expenses'); END;
CREATE TRIGGER trg_expense_categories_no_inventory_rename BEFORE UPDATE OF name ON expense_categories
WHEN lower(NEW.name) LIKE '%inventory%' OR lower(NEW.name) LIKE '%stock%'
  OR (lower(NEW.name) LIKE '%purchase%' AND lower(NEW.name) LIKE '%product%')
BEGIN SELECT RAISE(ABORT, 'inventory purchases are recorded through stock receipts, not expenses'); END;

INSERT OR IGNORE INTO expense_categories (name) VALUES
  ('Rent'), ('Salaries & wages'), ('Electricity'), ('Gas & water'),
  ('Maintenance & repairs'), ('Internet & phone'), ('Marketing'), ('Miscellaneous');

-- Reporting helpers
CREATE INDEX idx_bills_at_void ON bills(bill_at, is_void);
CREATE INDEX idx_payments_received_all ON payments(received_at);

-- ------------------------------------------------------------------ costing snapshot
-- For stock coming IN, the product's default unit cost at that moment. The costing engine
-- uses it only when there is no stock on hand to average against (e.g. opening stock entered
-- by adjustment). Captured once, so later default-cost changes never rewrite history.
ALTER TABLE stock_movements ADD COLUMN fallback_unit_cost_minor INTEGER
  CHECK (fallback_unit_cost_minor IS NULL OR fallback_unit_cost_minor >= 0);

-- One-time backfill of existing rows (the ledger is otherwise append-only).
DROP TRIGGER trg_stock_movements_no_update;
UPDATE stock_movements
   SET fallback_unit_cost_minor = (SELECT default_cost_minor FROM products WHERE id = stock_movements.product_id)
 WHERE qty_change_milli > 0;
CREATE TRIGGER trg_stock_movements_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
`

export default { id: 5, name: 'finance', up }
