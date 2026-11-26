/**
 * Weighted average cost (WAC) engine.
 *
 * Nothing here is stored: every call replays the permanent stock ledger in order, using
 * the purchase costs as they are NOW. So when a missing cost is entered later, every
 * figure from that receipt onward is recalculated consistently, and figures before it are
 * unchanged. Receipts, sales and payments themselves never change.
 *
 * Per product we keep { qty (milli-units), value (paisa) }:
 *   purchase with cost     value += line cost
 *   purchase without cost  value += qty x current average (or default cost at that time) — PROVISIONAL
 *   other stock added      value += qty x current average (or the product's default cost as
 *                          recorded on the movement when it happened — never today's value)
 *   sale reversal          value += exactly the cost the original sale removed
 *   any stock leaving      cost = value x (qty out / qty on hand), rounded half-up to the paisa;
 *                          when stock reaches zero the remaining value is taken exactly, so
 *                          rounding never accumulates.
 *
 * Accounting classification (what each outflow means for profit):
 *   sale (bill not void)                       -> cost of goods sold (gross profit)
 *   empty (container emptied), service_usage,
 *   adjustment 'salon_use'                     -> cost of service supplies (gross profit)
 *   open (container moved to In Use)           -> no effect: an internal transfer. The product's
 *                                                 quantity (Available + In Use) and value are
 *                                                 unchanged; one average cost covers both states.
 *   damaged / expired / lost / count / other   -> inventory losses (below gross profit; gains reduce it)
 *   returned_to_supplier                       -> no profit effect (stock returned at cost)
 *   purchases                                  -> no profit effect (cash becomes stock)
 */
const LOSS_CODES = new Set(['damaged', 'expired', 'lost', 'count_correction', 'other'])

/** round_half_up(a * b / c) for non-negative safe integers, exact via BigInt. */
function mulDiv(a, b, c) {
  if (c === 0) return 0
  const n = BigInt(a) * BigInt(b)
  const d = BigInt(c)
  return Number((n * 2n + d) / (2n * d))
}

export function classify(m) {
  if (m.movement_type === 'sale') return m.bill_is_void ? 'void_sale' : 'cogs'
  if (m.movement_type === 'sale_reversal') return 'void_sale'
  if (m.movement_type === 'purchase') return 'purchase'
  if (m.movement_type === 'open') return 'transfer'
  if (m.movement_type === 'empty' || m.movement_type === 'service_usage') return 'supplies'
  if (m.reason_code === 'salon_use') return 'supplies'
  if (m.reason_code === 'returned_to_supplier') return 'supplier_return'
  if (LOSS_CODES.has(m.reason_code) || m.reason_code === null) return 'loss'
  return 'loss'
}

/**
 * Replay the whole ledger.
 * @returns {{ movements: Array<object>, products: Map<number, { qty: number, value: number, provisional: boolean }> }}
 *   movements[i].valueChange is signed (+ stock value added, − stock value removed);
 *   `provisional` is true when the figure depends on a receipt that has no cost yet.
 */
export function replayLedger(db) {
  const rows = db
    .prepare(
      `SELECT m.id, m.product_id, m.movement_type, m.qty_change_milli, m.reason_code, m.created_at,
              m.purchase_item_id, m.bill_line_id, pi.line_cost_minor, m.fallback_unit_cost_minor,
              b.is_void AS bill_is_void, b.bill_at, b.id AS bill_id
         FROM stock_movements m
         LEFT JOIN stock_purchase_items pi ON pi.id = m.purchase_item_id
         LEFT JOIN bill_lines bl ON bl.id = m.bill_line_id
         LEFT JOIN bills b ON b.id = bl.bill_id
        ORDER BY m.id`
    )
    .all()

  const products = new Map()
  const saleCost = new Map() // bill_line_id -> { cost, provisional }
  const movements = []

  for (const m of rows) {
    let st = products.get(m.product_id)
    if (!st) products.set(m.product_id, (st = { qty: 0, value: 0, provisional: false }))
    const q = m.qty_change_milli
    let valueChange = 0
    let provisional = false

    if (q === 0) {
      // Available -> In Use: nothing enters or leaves stock, so value and average are unchanged.
    } else if (q > 0) {
      if (m.movement_type === 'purchase' && m.line_cost_minor !== null) {
        valueChange = m.line_cost_minor
      } else if (m.movement_type === 'sale_reversal' && saleCost.has(m.bill_line_id)) {
        const s = saleCost.get(m.bill_line_id)
        valueChange = s.cost
        provisional = s.provisional
      } else if (st.qty > 0) {
        valueChange = mulDiv(st.value, q, st.qty) // at the current average
        provisional = st.provisional
      } else if (m.fallback_unit_cost_minor !== null) {
        // No stock on hand: the product's default unit cost as it was when this stock came in.
        valueChange = mulDiv(m.fallback_unit_cost_minor, q, 1000)
      } else {
        valueChange = 0 // no basis at all
        provisional = true
      }
      // A receipt without its cost is always provisional until the owner enters it.
      if (m.movement_type === 'purchase' && m.line_cost_minor === null) provisional = true
      st.qty += q
      st.value += valueChange
      if (provisional) st.provisional = true
    } else {
      const out = -q
      const cost = st.qty + q <= 0 ? st.value : mulDiv(st.value, out, st.qty)
      valueChange = -cost
      provisional = st.provisional
      st.qty += q
      st.value -= cost
      if (st.qty === 0) {
        st.value = 0
        st.provisional = false
      }
      if (m.movement_type === 'sale' && m.bill_line_id) saleCost.set(m.bill_line_id, { cost, provisional })
    }
    movements.push({
      id: m.id,
      productId: m.product_id,
      type: m.movement_type,
      reasonCode: m.reason_code,
      at: m.created_at,
      billLineId: m.bill_line_id,
      billId: m.bill_id,
      qtyChangeMilli: q,
      valueChange,
      provisional,
      category: classify(m)
    })
  }
  return { movements, products }
}

/** Stock value at weighted average cost, per product and in total. */
export function stockValuation(db, replay = replayLedger(db)) {
  let total = 0
  let provisional = false
  for (const st of replay.products.values()) {
    total += st.value
    if (st.provisional && st.qty > 0) provisional = true
  }
  return { totalMinor: total, provisional, byProduct: replay.products }
}

/**
 * Inventory cost figures for a period [startIso, endIso).
 * COGS is dated by the movement (which is the sale's bill time).
 */
export function periodCosts(db, { startIso, endIso }, replay = replayLedger(db)) {
  const out = {
    cogsMinor: 0,
    suppliesMinor: 0,
    lossesMinor: 0,
    lossesByReason: {},
    supplierReturnsMinor: 0,
    provisional: false,
    cogsByBillLine: new Map(),
    suppliesByProduct: new Map(),
    lossesByProduct: new Map()
  }
  for (const m of replay.movements) {
    if (m.at < startIso || m.at >= endIso) continue
    const cost = -m.valueChange
    const add = (map, k, v) => map.set(k, (map.get(k) ?? 0) + v)
    switch (m.category) {
      case 'cogs':
        out.cogsMinor += cost
        add(out.cogsByBillLine, m.billLineId, cost)
        break
      case 'supplies':
        out.suppliesMinor += cost
        add(out.suppliesByProduct, m.productId, cost)
        break
      case 'loss': {
        const code = m.reasonCode ?? 'other'
        out.lossesMinor += cost
        out.lossesByReason[code] = (out.lossesByReason[code] ?? 0) + cost
        add(out.lossesByProduct, m.productId, cost)
        break
      }
      case 'supplier_return':
        out.supplierReturnsMinor += cost
        break
      default:
        continue
    }
    if (m.provisional) out.provisional = true
  }
  return out
}

/** Receipt lines still waiting for a cost (received before `endIso`). */
export function uncostedReceiptLines(db, endIso = '9999') {
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM stock_purchase_items i JOIN stock_purchases sp ON sp.id = i.purchase_id
        WHERE i.line_cost_minor IS NULL AND sp.purchased_at < ?`
    )
    .get(endIso).n
}
