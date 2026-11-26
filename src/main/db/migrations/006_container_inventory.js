/**
 * Migration 006 — container-based inventory and optional barcodes.
 *
 * Products get a tracking type:
 *   container  bottles/tubes/jars: Available, In Use (opened) and Empty (history only); whole numbers
 *   pieces     gloves/towels/disposables: one quantity; whole numbers
 *   measured   ml/litre/g/kg: one quantity; decimals allowed (the Phase 5 behaviour)
 *
 * products.stock_qty_milli keeps its meaning: TOTAL USABLE stock (Available + In Use).
 * products.in_use_milli is the opened part; Available = stock_qty_milli - in_use_milli.
 * Both change only through the stock ledger.
 *
 * The ledger (stock_movements) is rebuilt so it can record transfers (Available -> In Use
 * changes no total) and carry In Use before/change/after on every row. Every existing row is
 * copied with its original id (the costing engine replays the ledger in id order), so stock
 * history and weighted-average cost results are unchanged.
 *
 * Existing products: whole-number history -> 'pieces'; any fractional quantity -> 'measured'.
 * Nothing becomes a container automatically.
 */
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"

const sql = /* sql */ `
-- ------------------------------------------------------------------ products
ALTER TABLE products ADD COLUMN tracking_type TEXT NOT NULL DEFAULT 'pieces'
  CHECK (tracking_type IN ('container', 'pieces', 'measured'));
ALTER TABLE products ADD COLUMN in_use_milli INTEGER NOT NULL DEFAULT 0 CHECK (in_use_milli >= 0);
ALTER TABLE products ADD COLUMN barcode TEXT COLLATE NOCASE
  CHECK (barcode IS NULL OR length(barcode) BETWEEN 1 AND 64);
CREATE UNIQUE INDEX ux_products_barcode ON products(barcode) WHERE barcode IS NOT NULL AND deleted_at IS NULL;

-- Classify existing products without changing any quantity.
UPDATE products SET tracking_type = CASE
  WHEN stock_qty_milli % 1000 <> 0 OR min_stock_milli % 1000 <> 0
    OR EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = products.id AND m.qty_change_milli % 1000 <> 0)
  THEN 'measured' ELSE 'pieces' END;

-- ------------------------------------------------------------------ ledger rebuild
DROP TRIGGER trg_products_stock_ledger_only; -- references the ledger; recreated below

CREATE TABLE stock_movements_v6 (
  id                       INTEGER PRIMARY KEY,
  product_id               INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  movement_type            TEXT NOT NULL CHECK (movement_type IN
                             ('purchase', 'adjustment', 'sale', 'sale_reversal', 'service_usage', 'open', 'empty')),
  qty_change_milli         INTEGER NOT NULL,
  qty_before_milli         INTEGER NOT NULL CHECK (qty_before_milli >= 0),
  qty_after_milli          INTEGER NOT NULL CHECK (qty_after_milli >= 0),
  in_use_change_milli      INTEGER NOT NULL DEFAULT 0,
  in_use_before_milli      INTEGER NOT NULL DEFAULT 0 CHECK (in_use_before_milli >= 0),
  in_use_after_milli       INTEGER NOT NULL DEFAULT 0 CHECK (in_use_after_milli >= 0),
  reason                   TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  purchase_item_id         INTEGER REFERENCES stock_purchase_items(id),
  bill_line_id             INTEGER REFERENCES bill_lines(id),
  performed_by             INTEGER NOT NULL REFERENCES users(id),
  created_at               TEXT NOT NULL DEFAULT ${NOW},
  reason_code              TEXT CHECK (reason_code IS NULL OR reason_code IN
                             ('damaged', 'expired', 'salon_use', 'count_correction', 'lost', 'returned_to_supplier', 'other')),
  fallback_unit_cost_minor INTEGER CHECK (fallback_unit_cost_minor IS NULL OR fallback_unit_cost_minor >= 0),
  CHECK (qty_change_milli <> 0 OR in_use_change_milli <> 0),
  CHECK (qty_after_milli = qty_before_milli + qty_change_milli),
  CHECK (in_use_after_milli = in_use_before_milli + in_use_change_milli),
  -- Opened stock is part of total stock, so Available (total - in use) can never be negative.
  CHECK (in_use_before_milli <= qty_before_milli AND in_use_after_milli <= qty_after_milli),
  -- The shape of each kind of movement.
  CHECK (CASE movement_type
    WHEN 'purchase'      THEN qty_change_milli > 0 AND in_use_change_milli = 0
    WHEN 'sale_reversal' THEN qty_change_milli > 0 AND in_use_change_milli = 0
    WHEN 'sale'          THEN qty_change_milli < 0 AND in_use_change_milli = 0
    WHEN 'service_usage' THEN qty_change_milli < 0 AND in_use_change_milli = 0
    WHEN 'open'          THEN qty_change_milli = 0 AND in_use_change_milli > 0
    WHEN 'empty'         THEN qty_change_milli < 0 AND in_use_change_milli = qty_change_milli
    WHEN 'adjustment'    THEN qty_change_milli <> 0 AND in_use_change_milli IN (0, qty_change_milli)
    ELSE 0 END)
);

INSERT INTO stock_movements_v6 (id, product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli,
                                 reason, purchase_item_id, bill_line_id, performed_by, created_at, reason_code,
                                 fallback_unit_cost_minor)
SELECT id, product_id, movement_type, qty_change_milli, qty_before_milli, qty_after_milli,
       reason, purchase_item_id, bill_line_id, performed_by, created_at, reason_code, fallback_unit_cost_minor
  FROM stock_movements ORDER BY id;

DROP TABLE stock_movements;
ALTER TABLE stock_movements_v6 RENAME TO stock_movements;

CREATE INDEX idx_stock_movements_product ON stock_movements(product_id, created_at);
CREATE INDEX idx_stock_movements_created ON stock_movements(created_at);
CREATE INDEX idx_stock_movements_user ON stock_movements(performed_by, created_at);
CREATE INDEX idx_stock_movements_type ON stock_movements(movement_type, created_at);

-- Every movement must start from the product's real current quantities...
CREATE TRIGGER trg_stock_movements_consistent BEFORE INSERT ON stock_movements
WHEN NEW.qty_before_milli IS NOT (SELECT stock_qty_milli FROM products WHERE id = NEW.product_id)
  OR NEW.in_use_before_milli IS NOT (SELECT in_use_milli FROM products WHERE id = NEW.product_id)
BEGIN SELECT RAISE(ABORT, 'stock movement does not match current product quantity'); END;

-- ...and only containers have an In Use state.
CREATE TRIGGER trg_stock_movements_container_only BEFORE INSERT ON stock_movements
WHEN (NEW.movement_type IN ('open', 'empty') OR NEW.in_use_change_milli <> 0)
 AND (SELECT tracking_type FROM products WHERE id = NEW.product_id) <> 'container'
BEGIN SELECT RAISE(ABORT, 'only container products can be opened or emptied'); END;

-- Containers are consumed through Mark as Empty, never through a "salon use" adjustment.
CREATE TRIGGER trg_stock_movements_container_salon_use BEFORE INSERT ON stock_movements
WHEN NEW.movement_type = 'adjustment' AND NEW.reason_code = 'salon_use'
 AND (SELECT tracking_type FROM products WHERE id = NEW.product_id) = 'container'
BEGIN SELECT RAISE(ABORT, 'container products are used up with Mark as Empty'); END;

-- Containers and pieces move in whole units only.
CREATE TRIGGER trg_stock_movements_whole_units BEFORE INSERT ON stock_movements
WHEN (NEW.qty_change_milli % 1000 <> 0 OR NEW.in_use_change_milli % 1000 <> 0)
 AND (SELECT tracking_type FROM products WHERE id = NEW.product_id) IN ('container', 'pieces')
BEGIN SELECT RAISE(ABORT, 'this product is counted in whole units'); END;

CREATE TRIGGER trg_stock_movements_active_product BEFORE INSERT ON stock_movements
WHEN NEW.movement_type IN ('purchase', 'sale')
 AND (SELECT is_active = 0 OR deleted_at IS NOT NULL FROM products WHERE id = NEW.product_id)
BEGIN SELECT RAISE(ABORT, 'inactive or deleted products cannot be purchased or sold'); END;

CREATE TRIGGER trg_stock_movements_apply AFTER INSERT ON stock_movements
BEGIN
  UPDATE products
     SET stock_qty_milli = NEW.qty_after_milli,
         in_use_milli = NEW.in_use_after_milli,
         updated_at = ${NOW}
   WHERE id = NEW.product_id;
END;

CREATE TRIGGER trg_stock_movements_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
CREATE TRIGGER trg_stock_movements_no_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

-- ------------------------------------------------------------------ product guards
-- Quantities change only through the ledger (total and In Use alike).
CREATE TRIGGER trg_products_stock_ledger_only BEFORE UPDATE OF stock_qty_milli, in_use_milli ON products
WHEN NEW.stock_qty_milli IS NOT COALESCE(
       (SELECT qty_after_milli FROM stock_movements WHERE product_id = NEW.id ORDER BY id DESC LIMIT 1), 0)
  OR NEW.in_use_milli IS NOT COALESCE(
       (SELECT in_use_after_milli FROM stock_movements WHERE product_id = NEW.id ORDER BY id DESC LIMIT 1), 0)
BEGIN SELECT RAISE(ABORT, 'product stock can only change through stock movements'); END;

CREATE TRIGGER trg_products_in_use_start_at_zero BEFORE INSERT ON products
WHEN NEW.in_use_milli <> 0
BEGIN SELECT RAISE(ABORT, 'new products start with zero stock'); END;

-- A product can stop being a container only when nothing is open.
CREATE TRIGGER trg_products_tracking_in_use BEFORE UPDATE OF tracking_type ON products
WHEN NEW.tracking_type <> 'container' AND OLD.in_use_milli <> 0
BEGIN SELECT RAISE(ABORT, 'move or empty the opened stock before changing the tracking type'); END;

-- Whole-unit products must hold whole quantities.
CREATE TRIGGER trg_products_whole_units_insert BEFORE INSERT ON products
WHEN NEW.tracking_type IN ('container', 'pieces') AND NEW.min_stock_milli % 1000 <> 0
BEGIN SELECT RAISE(ABORT, 'this product is counted in whole units'); END;
CREATE TRIGGER trg_products_whole_units_update BEFORE UPDATE OF tracking_type, min_stock_milli ON products
WHEN NEW.tracking_type IN ('container', 'pieces')
 AND (NEW.stock_qty_milli % 1000 <> 0 OR NEW.min_stock_milli % 1000 <> 0)
BEGIN SELECT RAISE(ABORT, 'this product is counted in whole units'); END;

-- A barcode or SKU identifies exactly one product: no code may be another product's barcode or SKU.
CREATE TRIGGER trg_products_codes_unique_insert BEFORE INSERT ON products
WHEN (NEW.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM products
        WHERE deleted_at IS NULL AND (sku = NEW.barcode OR barcode = NEW.barcode)))
  OR (NEW.sku IS NOT NULL AND EXISTS (SELECT 1 FROM products WHERE deleted_at IS NULL AND barcode = NEW.sku))
  OR (NEW.sku IS NOT NULL AND NEW.barcode IS NOT NULL AND NEW.sku = NEW.barcode)
BEGIN SELECT RAISE(ABORT, 'that barcode or SKU is already used by another product'); END;
CREATE TRIGGER trg_products_codes_unique_update BEFORE UPDATE OF sku, barcode, deleted_at ON products
WHEN NEW.deleted_at IS NULL AND (
     (NEW.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM products
        WHERE id <> NEW.id AND deleted_at IS NULL AND (sku = NEW.barcode OR barcode = NEW.barcode)))
  OR (NEW.sku IS NOT NULL AND EXISTS (SELECT 1 FROM products WHERE id <> NEW.id AND deleted_at IS NULL AND barcode = NEW.sku)))
BEGIN SELECT RAISE(ABORT, 'that barcode or SKU is already used by another product'); END;

-- ------------------------------------------------------------------ settings
INSERT INTO settings (key, value) VALUES ('barcode_scanner_enabled', 'false');
`

function up(db) {
  db.exec(sql)
  // Paranoia: the rebuild must not lose or reorder a single ledger row.
  const bad = db
    .prepare(
      `SELECT COUNT(*) AS n FROM products p
        WHERE p.stock_qty_milli IS NOT COALESCE((SELECT qty_after_milli FROM stock_movements WHERE product_id = p.id ORDER BY id DESC LIMIT 1), 0)`
    )
    .get().n
  if (bad) throw new Error(`Stock ledger rebuild check failed for ${bad} product(s).`)
}

export default { id: 6, name: 'container_inventory', up }
