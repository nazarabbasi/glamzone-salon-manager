/**
 * Migration 007 — retail products bought during a visit.
 *
 * A visit keeps exactly one service bill (bills.visit_id, UNIQUE). Products bought during the
 * same visit go on their OWN retail bill (visit_id stays NULL, so every report keeps treating it
 * as retail), linked back to the visit through bills.linked_visit_id.
 *
 * Rules enforced here:
 *   - only retail bills (visit_id IS NULL) can be linked to a visit
 *   - the linked visit belongs to the same customer as the retail bill
 *   - at most one retail bill per visit
 *   - the link is permanent (set when the bill is created, never changed)
 *   - a visit's customer cannot change while it has a live (non-void) linked retail bill
 */
const up = /* sql */ `
ALTER TABLE bills ADD COLUMN linked_visit_id INTEGER REFERENCES visits(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX ux_bills_linked_visit ON bills(linked_visit_id) WHERE linked_visit_id IS NOT NULL;

CREATE TRIGGER trg_bills_linked_visit_insert BEFORE INSERT ON bills
WHEN NEW.linked_visit_id IS NOT NULL AND (
     NEW.visit_id IS NOT NULL
  OR NEW.customer_id IS NULL
  OR NEW.customer_id IS NOT (SELECT customer_id FROM visits WHERE id = NEW.linked_visit_id))
BEGIN SELECT RAISE(ABORT, 'a linked retail bill must belong to the same customer as its visit'); END;

CREATE TRIGGER trg_bills_linked_visit_fixed BEFORE UPDATE OF linked_visit_id ON bills
WHEN NEW.linked_visit_id IS NOT OLD.linked_visit_id
BEGIN SELECT RAISE(ABORT, 'the visit link of a bill cannot be changed'); END;

CREATE TRIGGER trg_bills_linked_customer_fixed BEFORE UPDATE OF customer_id ON bills
WHEN OLD.linked_visit_id IS NOT NULL AND NEW.customer_id IS NOT OLD.customer_id
BEGIN SELECT RAISE(ABORT, 'the customer of a visit product sale cannot be changed'); END;

CREATE TRIGGER trg_visits_customer_with_products BEFORE UPDATE OF customer_id ON visits
WHEN NEW.customer_id IS NOT OLD.customer_id
 AND EXISTS (SELECT 1 FROM bills WHERE linked_visit_id = NEW.id AND is_void = 0)
BEGIN SELECT RAISE(ABORT, 'this visit includes a product sale, so its customer cannot be changed'); END;
`

export default { id: 7, name: 'visit_products', up }
