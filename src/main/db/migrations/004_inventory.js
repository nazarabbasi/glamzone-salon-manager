/**
 * Migration 004 — inventory hardening.
 *
 * - products.default_cost_minor: unit cost for valuation (Super Admin only data)
 * - stock_movements.reason_code: mandatory category for manual adjustments
 * - stock_purchase_items.cost_entered_by/_at: who entered a cost and when
 * - bills.notes: notes on retail sales
 * - Triggers:
 *     * a product's stock can only change through the stock ledger
 *     * new products always start at zero (opening stock = a receipt or adjustment)
 *     * inactive/deleted products cannot be purchased or sold
 *     * a product can only be deleted when its stock is zero
 */
const up = /* sql */ `
ALTER TABLE products ADD COLUMN default_cost_minor INTEGER CHECK (default_cost_minor IS NULL OR default_cost_minor >= 0);

ALTER TABLE stock_movements ADD COLUMN reason_code TEXT CHECK (reason_code IS NULL OR reason_code IN
  ('damaged', 'expired', 'salon_use', 'count_correction', 'lost', 'returned_to_supplier', 'other'));

ALTER TABLE stock_purchase_items ADD COLUMN cost_entered_by INTEGER REFERENCES users(id);
ALTER TABLE stock_purchase_items ADD COLUMN cost_entered_at TEXT;

ALTER TABLE bills ADD COLUMN notes TEXT CHECK (notes IS NULL OR length(notes) <= 2000);

CREATE INDEX idx_products_active_name ON products(is_active, name) WHERE deleted_at IS NULL;
CREATE INDEX idx_stock_movements_user ON stock_movements(performed_by, created_at);
CREATE INDEX idx_stock_movements_type ON stock_movements(movement_type, created_at);
CREATE INDEX idx_stock_purchases_supplier ON stock_purchases(supplier_name);
CREATE INDEX idx_bills_retail ON bills(bill_at) WHERE visit_id IS NULL;

-- Stock may only change via the ledger: the stored quantity must equal the latest movement's result.
CREATE TRIGGER trg_products_stock_ledger_only BEFORE UPDATE OF stock_qty_milli ON products
WHEN NEW.stock_qty_milli IS NOT COALESCE(
  (SELECT qty_after_milli FROM stock_movements WHERE product_id = NEW.id ORDER BY id DESC LIMIT 1), 0)
BEGIN SELECT RAISE(ABORT, 'product stock can only change through stock movements'); END;

CREATE TRIGGER trg_products_start_at_zero BEFORE INSERT ON products
WHEN NEW.stock_qty_milli <> 0
BEGIN SELECT RAISE(ABORT, 'new products start with zero stock'); END;

CREATE TRIGGER trg_stock_movements_active_product BEFORE INSERT ON stock_movements
WHEN NEW.movement_type IN ('purchase', 'sale')
 AND (SELECT is_active = 0 OR deleted_at IS NOT NULL FROM products WHERE id = NEW.product_id)
BEGIN SELECT RAISE(ABORT, 'inactive or deleted products cannot be purchased or sold'); END;

CREATE TRIGGER trg_products_delete_requires_zero BEFORE UPDATE OF deleted_at ON products
WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL AND OLD.stock_qty_milli <> 0
BEGIN SELECT RAISE(ABORT, 'a product can only be deleted when its stock is zero'); END;
`

export default { id: 4, name: 'inventory', up }
