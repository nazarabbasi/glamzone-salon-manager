/**
 * Customer receipts for thermal printers (80 mm / 3-inch roll).
 *
 * buildReceipt() reads ONE payment collection (payment_receipts row) and everything it paid
 * for, straight from the database: the visit date, the services (with the staff member under each),
 * the products and quantities, each item's price (owner setting "Print item prices", on by default),
 * and the payment summary. Never costs. The receipt is the customer's own bill, printed on paper; the
 * Admin window that asks for it still never receives any amount (the HTML stays in the main process).
 * renderReceiptHtml() turns that into a compact page for the printer.
 *
 * Both run in the main process. The HTML goes straight to the printer; the window that asked
 * for the print never receives the amounts.
 */
import { notFound } from '../lib/errors.js'
import { formatQuantity } from '../lib/decimal.js'
import { getSetting } from './settings.js'
import { brandAssets, RECEIPT_LOGO } from './branding.js'

export const RECEIPT_DEFAULTS = {
  salonName: 'GLAMZONE BY SONIA IMRAN',
  address: 'Main Boulevard, Lahore',
  phone: '042-1234567',
  whatsapp: '0311-7654321',
  footer: 'Thank you for visiting Glamzone!'
}

const METHOD_LABELS = { cash: 'Cash', card: 'Card', online: 'Online' }

/** Salon details printed at the top and bottom (owner-editable in Settings). */
export function receiptHeader(db) {
  return {
    salonName: getSetting(db, 'receipt_salon_name', RECEIPT_DEFAULTS.salonName),
    address: getSetting(db, 'receipt_address', RECEIPT_DEFAULTS.address),
    phone: getSetting(db, 'receipt_phone', RECEIPT_DEFAULTS.phone),
    whatsapp: getSetting(db, 'receipt_whatsapp', RECEIPT_DEFAULTS.whatsapp),
    footer: getSetting(db, 'receipt_footer', RECEIPT_DEFAULTS.footer),
    // The salon's monochrome logo (data: URI) when the owner prints it and the artwork is loaded.
    logo: getSetting(db, 'receipt_show_logo', true) ? brandAssets().receiptLogo : null
  }
}

/**
 * Everything printed on the receipt for one payment collection.
 * Amounts are integer paisa.
 */
export function buildReceipt(db, receiptId) {
  const r = db
    .prepare(
      `SELECT r.*, c.full_name AS customer_name, rp.receipt_no AS replaces_no
         FROM payment_receipts r
         LEFT JOIN customers c ON c.id = r.customer_id
         LEFT JOIN payment_receipts rp ON rp.id = r.replaces_receipt_id
        WHERE r.id = ?`
    )
    .get(receiptId)
  if (!r) throw notFound('Payment not found.')

  const payments = db.prepare('SELECT * FROM payments WHERE receipt_id = ? ORDER BY id').all(r.id)
  const billIds = [...new Set(payments.map((p) => p.bill_id))]
  const bills = billIds
    .map((id) => db.prepare('SELECT * FROM bills WHERE id = ?').get(id))
    .sort((a, b) => (a.bill_at < b.bill_at ? -1 : a.bill_at > b.bill_at ? 1 : a.id - b.id))

  const lineStmt = db.prepare(
    `SELECT bl.line_type, bl.description, bl.quantity_milli, bl.unit_price_minor, bl.line_total_minor, st.full_name AS staff_name, p.unit, p.tracking_type
       FROM bill_lines bl
       LEFT JOIN staff st ON st.id = bl.staff_id
       LEFT JOIN products p ON p.id = bl.product_id
      WHERE bl.bill_id = ? ORDER BY bl.id`
  )
  const services = []
  const products = []
  for (const b of bills) {
    for (const l of lineStmt.all(b.id)) {
      if (l.line_type === 'service') services.push({ name: l.description, staff: l.staff_name ?? null, priceMinor: l.line_total_minor })
      else products.push({ name: l.description, quantityMilli: l.quantity_milli, unit: l.unit, measured: l.tracking_type === 'measured', unitPriceMinor: l.unit_price_minor, lineTotalMinor: l.line_total_minor })
    }
  }

  // Payments on these bills made BEFORE this collection (only shown when they exist).
  const earlier = billIds.length
    ? db
        .prepare(
          `SELECT COALESCE(SUM(p.amount_minor), 0) AS s
             FROM payments p JOIN payment_receipts x ON x.id = p.receipt_id
            WHERE p.bill_id IN (${billIds.map(() => '?').join(',')}) AND p.is_void = 0 AND x.is_void = 0 AND x.id < ?`
        )
        .get(...billIds, r.id).s
    : 0

  const sum = (k) => bills.reduce((s, b) => s + b[k], 0)
  const subtotal = sum('subtotal_minor')
  const discount = sum('discount_minor')
  const total = sum('total_minor')
  const paidNow = r.amount_minor

  // One line per method; references kept (e.g. card slip or JazzCash number).
  const tenders = []
  for (const p of payments) {
    let t = tenders.find((x) => x.method === p.method)
    if (!t) tenders.push((t = { method: p.method, label: METHOD_LABELS[p.method] ?? p.method, amountMinor: 0, references: [] }))
    t.amountMinor += p.amount_minor
    if (p.reference && !t.references.includes(p.reference)) t.references.push(p.reference)
  }
  const cash = tenders.find((t) => t.method === 'cash')
  if (cash && r.cash_received_minor !== null) Object.assign(cash, { cashReceivedMinor: r.cash_received_minor, changeMinor: r.change_minor })

  // The percentage is printed when every bill paid has the same percentage discount (e.g. 10% on the
  // services bill and 10% on the products bought in the same visit).
  const singlePercent =
    bills.length > 0 && bills.every((b) => b.discount_type === 'percent' && b.discount_value === bills[0].discount_value) ? bills[0].discount_value : null
  // Visit date and time (the earliest visit among the bills paid), when the bills belong to a visit.
  const visitAt = bills
    .map((b) => db.prepare('SELECT visit_at FROM visits WHERE id = ?').get(b.visit_id ?? b.linked_visit_id ?? -1)?.visit_at)
    .filter(Boolean)
    .sort()[0] ?? null

  return {
    header: receiptHeader(db),
    receiptNo: r.receipt_no,
    receivedAt: r.received_at,
    visitAt,
    showPrices: getSetting(db, 'receipt_show_item_prices', true) === true,
    customerName: r.customer_name ?? null,
    billNos: bills.map((b) => b.bill_no),
    services,
    products,
    subtotalMinor: subtotal,
    discountMinor: discount,
    discountPercentBp: singlePercent,
    totalMinor: total,
    paidEarlierMinor: earlier,
    paidNowMinor: paidNow,
    tenders,
    balanceMinor: Math.max(total - earlier - paidNow, 0),
    isVoid: r.is_void === 1,
    replacesNo: r.replaces_no ?? null
  }
}

/**
 * A realistic example (no database data) for the test print and the preview.
 * variant 'short': three services, one product, cash with change.
 * variant 'long':  the physical print test — many services and products, a percentage discount,
 *                  an earlier part-payment, a split payment (cash + card + online), a balance due,
 *                  a width ruler at the top and an END marker at the bottom, so a clipped side or a
 *                  cut-off end is obvious on paper.
 */
export function sampleReceipt(header, { variant = 'short' } = {}) {
  if (variant === 'long') return longSampleReceipt(header)
  return {
    header,
    receiptNo: 'RC-SAMPLE',
    receivedAt: new Date().toISOString(),
    customerName: 'Sample Customer',
    billNos: ['GZ-000000'],
    visitAt: new Date().toISOString(),
    showPrices: true,
    services: [
      { name: 'Haircut', staff: 'Hira', priceMinor: 150000 },
      { name: 'Hair Coloring', staff: 'Sana', priceMinor: 600000 },
      { name: 'Manicure', staff: 'Hira', priceMinor: 100000 }
    ],
    products: [{ name: 'Shampoo', quantityMilli: 2000, unit: 'bottle', measured: false, unitPriceMinor: 125000, lineTotalMinor: 250000 }],
    subtotalMinor: 1100000,
    discountMinor: 0,
    discountPercentBp: null,
    totalMinor: 1100000,
    paidEarlierMinor: 0,
    paidNowMinor: 1100000,
    tenders: [{ method: 'cash', label: 'Cash', amountMinor: 1100000, references: [], cashReceivedMinor: 1200000, changeMinor: 100000 }],
    balanceMinor: 0,
    isVoid: false,
    replacesNo: null,
    sample: true
  }
}

function longSampleReceipt(header) {
  const services = [
    ['Haircut & Blow-dry', 'Hira'], ['Global Hair Colour (long hair)', 'Sana'], ['Keratin Treatment', 'Sana'],
    ['Eyebrow Threading', 'Aliya'], ['Upper Lip Threading', 'Aliya'], ['Full Face Wax', 'Aliya'],
    ['Manicure (Classic)', 'Hira'], ['Pedicure (Spa)', 'Hira'], ['Gel Nail Extensions — full set', 'Mehwish'],
    ['Whitening Facial', 'Mehwish'], ['Party Makeup', 'Sana'], ['Hair Styling (Updo)', 'Hira']
  ].map(([name, staff], i) => ({ name, staff, priceMinor: [200000, 650000, 1200000, 30000, 20000, 150000, 150000, 220000, 400000, 450000, 700000, 350000][i] }))
  const products = [
    { name: 'Argan Oil Shampoo 400 ml', quantityMilli: 2000, unit: 'bottle', measured: false, unitPriceMinor: 125000, lineTotalMinor: 250000 },
    { name: 'Keratin Conditioner', quantityMilli: 1000, unit: 'bottle', measured: false, unitPriceMinor: 140000, lineTotalMinor: 140000 },
    { name: 'Hair Serum', quantityMilli: 1000, unit: 'bottle', measured: false, unitPriceMinor: 180000, lineTotalMinor: 180000 },
    { name: 'Nail Polish — Ruby Red', quantityMilli: 3000, unit: 'piece', measured: false, unitPriceMinor: 45000, lineTotalMinor: 135000 },
    { name: 'Face Wash (Vitamin C)', quantityMilli: 1000, unit: 'tube', measured: false, unitPriceMinor: 95000, lineTotalMinor: 95000 },
    { name: 'Henna Powder (loose)', quantityMilli: 250000, unit: 'g', measured: true, unitPriceMinor: 800, lineTotalMinor: 200000 }
  ]
  // Services Rs 45,200 + products Rs 10,000 = Rs 55,200.
  const subtotal = 5520000
  const discount = 552000 // 10%
  const total = subtotal - discount // Rs 49,680
  const earlier = 300000 // Rs 3,000 paid earlier
  const tenders = [
    { method: 'cash', label: 'Cash', amountMinor: 2000000, references: [], cashReceivedMinor: 2050000, changeMinor: 50000 },
    { method: 'card', label: 'Card', amountMinor: 1500000, references: ['4417'] },
    { method: 'online', label: 'Online', amountMinor: 1000000, references: ['JC-88231'] }
  ]
  const paidNow = tenders.reduce((s, t) => s + t.amountMinor, 0) // Rs 45,000
  return {
    header,
    receiptNo: 'RC-SAMPLE-LONG',
    receivedAt: new Date().toISOString(),
    visitAt: new Date(Date.now() - 2 * 3600e3).toISOString(),
    showPrices: true,
    customerName: 'Sample Customer With A Rather Long Name',
    billNos: ['GZ-000001', 'GZ-000002'],
    services,
    products,
    subtotalMinor: subtotal,
    discountMinor: discount,
    discountPercentBp: 1000,
    totalMinor: total,
    paidEarlierMinor: earlier,
    paidNowMinor: paidNow,
    tenders,
    balanceMinor: Math.max(total - earlier - paidNow, 0), // Rs 1,680 — so the BALANCE DUE line is printed too
    isVoid: false,
    replacesNo: null,
    sample: true,
    printTest: true
  }
}

// ---------------------------------------------------------------- page size for the printer

/**
 * Thermal printer page geometry.
 *
 * An "80 mm" roll printer such as the SP-90A (Windows name POS-80-Series, 203 dpi, 576-dot head)
 * prints 72 mm wide. Its Windows driver offers only 72.1 mm-wide papers (80x210, 80x297, 80x3276)
 * and accepts a custom paper LENGTH only when the requested WIDTH fits the head (<= 72.1 mm), from
 * 60 mm up to 3200 mm. Asking it for an 80 mm-wide page makes it silently fall back to its
 * default 72 x 297 mm paper with a printable area that no longer matches the page, which is what
 * clipped receipts. So the page sent to the printer is exactly the printable width (72 mm, or
 * 64 mm for narrower printers), and exactly as tall as the receipt content.
 */
export const PRINT_PAGE = Object.freeze({
  minHeightMm: 60, // shortest custom paper the POS-80 driver accepts
  maxHeightMm: 3200, // longest custom paper the POS-80 driver accepts (longer receipts continue on a second page)
  bottomAllowanceMm: 2 // rounding allowance so the last line is never on the page edge
})
const PX_PER_MM = 96 / 25.4 // CSS pixels per millimetre

/**
 * Page size for one receipt, in microns (what Electron's webContents.print expects).
 * @param {{ contentHeightPx: number, widthMm?: number }} p  measured content height in CSS px
 */
export function receiptPageMicrons({ contentHeightPx, widthMm = 72 }) {
  if (!Number.isFinite(contentHeightPx) || contentHeightPx <= 0) throw new Error('The receipt height could not be measured.')
  const heightMm = Math.min(Math.max(contentHeightPx / PX_PER_MM + PRINT_PAGE.bottomAllowanceMm, PRINT_PAGE.minHeightMm), PRINT_PAGE.maxHeightMm)
  return { width: Math.round(widthMm * 1000), height: Math.ceil(heightMm * 1000) }
}

/** Width of the window used to lay out (and measure) a receipt: exactly the printable width. */
export const receiptLayoutWidthPx = (widthMm = 72) => Math.round(widthMm * PX_PER_MM)

// ---------------------------------------------------------------- layout

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** "Rs 15,600" (no decimals when whole), "Rs 1,520.50" otherwise. */
export function rupees(minor) {
  const neg = minor < 0
  const abs = Math.abs(minor)
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const frac = abs % 100
  return `${neg ? '-' : ''}Rs ${whole}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`
}

const KARACHI = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true
})
export const receiptDate = (iso) => KARACHI.format(new Date(iso)).replace(/ (am|pm)$/i, (m) => m.toUpperCase())

const qtyText = (p) => (p.measured ? `${formatQuantity(p.quantityMilli)} ${p.unit ?? ''}`.trim() : `x ${formatQuantity(p.quantityMilli)}`)
/** "2 x Rs 1,250" / "250 g x Rs 8" */
const unitText = (p) => `${p.measured ? `${formatQuantity(p.quantityMilli)} ${p.unit ?? ''}`.trim() : formatQuantity(p.quantityMilli)} x ${rupees(p.unitPriceMinor)}`

/**
 * @param {object} rec       from buildReceipt / sampleReceipt
 * @param {{ widthMm?: number }} [opts]  printable width (72 mm on most 80 mm printers)
 */
export function renderReceiptHtml(rec, { widthMm = 72 } = {}) {
  const h = rec.header
  const row = (label, value, cls = '') => `<div class="row ${cls}"><span>${esc(label)}</span><span>${esc(value)}</span></div>`
  const parts = []
  // The original logo (44 mm, centred) replaces the salon-name line; contact details stay beneath it.
  if (h.logo) parts.push(`<div class="center"><img class="logo" src="${esc(h.logo)}" alt="${esc(h.salonName)}">`)
  else parts.push(`<div class="center"><div class="salon">${esc(h.salonName)}</div>`)
  if (h.address) parts.push(`<div>${esc(h.address)}</div>`)
  if (h.phone) parts.push(`<div>Tel. ${esc(h.phone)}</div>`)
  if (h.whatsapp) parts.push(`<div>WhatsApp: ${esc(h.whatsapp)}</div>`)
  parts.push('</div>')
  if (rec.isVoid) parts.push('<div class="void">VOID — THIS PAYMENT WAS CANCELLED</div>')
  if (rec.sample) parts.push('<div class="void">TEST RECEIPT — NOT A PAYMENT</div>')
  if (rec.printTest) {
    // Width check: both edge marks and the full bar must be on the paper.
    parts.push(`<div class="ruler"><span>|&lt;</span><span>${widthMm} mm printable width</span><span>&gt;|</span></div><div class="ruler-bar"></div>`)
  }
  parts.push('<div class="rule"></div>')
  // Short label, possibly long value (customer name, several bill numbers): the VALUE wraps.
  parts.push(row('Receipt', rec.receiptNo, 'b kv'))
  const sameMinute = rec.visitAt && receiptDate(rec.visitAt) === receiptDate(rec.receivedAt)
  if (rec.visitAt && !sameMinute) parts.push(row('Visit', receiptDate(rec.visitAt), 'kv'))
  parts.push(row(rec.visitAt && !sameMinute ? 'Paid on' : 'Date', receiptDate(rec.receivedAt), 'kv'))
  parts.push(row('Customer', rec.customerName ?? 'Walk-in customer', 'kv'))
  if (rec.billNos.length) parts.push(row(rec.billNos.length === 1 ? 'Bill' : 'Bills', rec.billNos.join(', '), 'small kv'))
  if (rec.replacesNo) parts.push(row('Replaces', rec.replacesNo, 'small kv'))

  if (rec.services.length) {
    parts.push('<div class="rule"></div><div class="section">SERVICES</div>')
    for (const s of rec.services) {
      if (rec.showPrices && Number.isFinite(s.priceMinor)) parts.push(row(s.name, rupees(s.priceMinor), 'item-row'))
      else parts.push(`<div class="item">${esc(s.name)}</div>`)
      if (s.staff) parts.push(`<div class="staff">Staff: ${esc(s.staff)}</div>`)
    }
  }
  if (rec.products.length) {
    parts.push('<div class="rule"></div><div class="section">PRODUCTS</div>')
    for (const p of rec.products) {
      if (rec.showPrices && Number.isFinite(p.lineTotalMinor)) {
        parts.push(row(p.name, rupees(p.lineTotalMinor), 'item-row'))
        parts.push(`<div class="staff">${esc(unitText(p))}</div>`)
      } else parts.push(row(p.name, qtyText(p), 'item-row'))
    }
  }

  parts.push('<div class="rule"></div>')
  parts.push(row('Subtotal', rupees(rec.subtotalMinor)))
  if (rec.discountMinor > 0) {
    const pct = rec.discountPercentBp ? ` (${formatQuantity(rec.discountPercentBp * 10)}%)` : '' // basis points -> "10", "12.5"
    parts.push(row(`Discount${pct}`, `-${rupees(rec.discountMinor)}`))
  }
  parts.push(row('TOTAL', rupees(rec.totalMinor), 'big'))
  if (rec.paidEarlierMinor > 0) parts.push(row('Paid earlier', rupees(rec.paidEarlierMinor)))
  parts.push(row(rec.paidEarlierMinor > 0 || rec.balanceMinor > 0 ? 'PAID NOW' : 'PAID', rupees(rec.paidNowMinor), 'b'))
  for (const t of rec.tenders) {
    parts.push(row(`  ${t.label}${t.references.length ? ` (ref ${t.references.join(', ')})` : ''}`, rupees(t.amountMinor), 'indent'))
    if (t.cashReceivedMinor !== undefined && t.cashReceivedMinor !== null) {
      parts.push(row('Cash received', rupees(t.cashReceivedMinor), 'indent2'))
      parts.push(row('Change', rupees(t.changeMinor ?? 0), 'indent2'))
    }
  }
  if (rec.balanceMinor > 0) parts.push(row('BALANCE DUE', rupees(rec.balanceMinor), 'big'))
  parts.push('<div class="rule"></div>')
  if (h.footer) parts.push(`<div class="center footer">${esc(h.footer)}</div>`)
  if (rec.printTest) {
    parts.push(`<div class="center small">${rec.services.length} services · ${rec.products.length} products</div>`)
    parts.push('<div class="end-mark">*** END OF TEST RECEIPT ***<br>If you can read this line, the whole receipt printed.</div>')
  }

  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>Receipt ${esc(rec.receiptNo)}</title>
<style>
  @page { margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; }
  /* The page is exactly the printable width; the body fills it (never wider, so nothing is
     clipped or shrunk) and is capped at that width when shown on screen in a wider window. */
  body { width: 100%; max-width: ${widthMm}mm; padding: 1.5mm 1.5mm 3mm; box-sizing: border-box; overflow-wrap: anywhere;
         font: 9.5pt/1.3 "Segoe UI", Arial, sans-serif; -webkit-print-color-adjust: exact; }
  .center { text-align: center; }
  .salon { font-size: 14pt; font-weight: 800; letter-spacing: 0.04em; margin-bottom: 0.5mm; }
  /* Fixed size (never stretched): the artwork's own 576:212 proportions at 44 mm wide. */
  .logo { display: block; width: ${RECEIPT_LOGO.widthMm}mm; height: ${RECEIPT_LOGO.heightMm}mm; margin: 0.5mm auto 1.5mm; object-fit: contain; }
  .rule { border-top: 1px dashed #000; margin: 1.6mm 0; }
  .row { display: flex; justify-content: space-between; gap: 2mm; }
  .row span:last-child { text-align: right; white-space: nowrap; }
  .row span:first-child { overflow-wrap: anywhere; min-width: 0; }
  .kv span:first-child { flex: none; white-space: nowrap; }
  .kv span:last-child { white-space: normal; overflow-wrap: anywhere; min-width: 0; }
  .b { font-weight: 700; }
  .big { font-weight: 800; font-size: 11pt; }
  .small { font-size: 8.5pt; }
  .section { font-weight: 800; font-size: 9pt; letter-spacing: 0.06em; margin-bottom: 0.6mm; }
  .item { font-weight: 600; }
  .staff { padding-left: 3mm; font-size: 8.5pt; margin-bottom: 0.8mm; }
  .item-row span:first-child { font-weight: 600; }
  .indent span:first-child { padding-left: 3mm; }
  .indent2 { font-size: 8.5pt; }
  .indent2 span:first-child { padding-left: 6mm; }
  .void { text-align: center; font-weight: 800; border: 1.5px solid #000; padding: 1mm; margin-top: 1.5mm; }
  .footer { font-weight: 600; margin-top: 0.5mm; }
  .ruler { display: flex; justify-content: space-between; font-size: 8pt; font-weight: 700; margin-top: 1.5mm; }
  .ruler-bar { height: 1.2mm; background: #000; margin: 0.6mm 0 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .end-mark { text-align: center; font-weight: 800; font-size: 9pt; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 1mm 0; margin-top: 2mm; }
</style></head><body>${parts.join('\n')}</body></html>`
}
