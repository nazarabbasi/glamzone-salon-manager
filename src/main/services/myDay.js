/**
 * "My day" on the Dashboard: what the SIGNED-IN user personally did today (owner decision 2026-11-26).
 *
 * Collections — money this user collected today, by method:
 *   - actual payment rows (one per bill × method, so a split payment is already allocated to each
 *     method), never bill totals;
 *   - valid payments only, by payment date (Pakistan calendar day) — the same basis as the owner's
 *     "Money received" report; a voided collection drops out;
 *   - attributed to the person who collected the money (payment_receipts.received_by, the
 *     authenticated user — not the staff member who performed a service). When the owner corrects
 *     a collection (void + re-enter), the corrected collection stays with the employee who originally
 *     received the money, so fixing a wrong method does not move it off their day.
 *   Only shown with payments.record; never anyone else's figures.
 *
 * Visits — visits this user recorded today (visits.created_by): customer, time, services, status and
 * the bill's payment status (a word, never an amount).
 */
import { localDate, localDayStartIso, addDays } from '../lib/localTime.js'
import { hasPermission, P } from '../security/permissions.js'

export function myDay(db, user) {
  const today = localDate()
  const startIso = localDayStartIso(today)
  const endIso = localDayStartIso(addDays(today, 1))
  const out = { date: today, visits: myVisits(db, user.id, startIso, endIso) }
  if (hasPermission(user.role, P.PAYMENTS_RECORD)) out.collections = myCollections(db, user.id, startIso, endIso)
  return out
}

function myCollections(db, userId, startIso, endIso) {
  // collector = received_by of the ORIGINAL receipt at the start of a correction chain.
  const rows = db
    .prepare(
      `WITH RECURSIVE chain(id, root) AS (
         SELECT id, id FROM payment_receipts WHERE replaces_receipt_id IS NULL
         UNION ALL
         SELECT r.id, chain.root FROM payment_receipts r JOIN chain ON r.replaces_receipt_id = chain.id
       )
       SELECT p.method, SUM(p.amount_minor) AS amount
         FROM payments p
         JOIN chain ON chain.id = p.receipt_id
         JOIN payment_receipts root ON root.id = chain.root
        WHERE p.is_void = 0 AND p.received_at >= ? AND p.received_at < ? AND root.received_by = ?
        GROUP BY p.method`
    )
    .all(startIso, endIso, userId)
  const by = { cash: 0, card: 0, online: 0 }
  for (const r of rows) by[r.method] = r.amount
  const receiptCount = db
    .prepare(
      `WITH RECURSIVE chain(id, root) AS (
         SELECT id, id FROM payment_receipts WHERE replaces_receipt_id IS NULL
         UNION ALL
         SELECT r.id, chain.root FROM payment_receipts r JOIN chain ON r.replaces_receipt_id = chain.id
       )
       SELECT COUNT(*) AS n FROM payment_receipts pr JOIN chain ON chain.id = pr.id JOIN payment_receipts root ON root.id = chain.root
        WHERE pr.is_void = 0 AND pr.received_at >= ? AND pr.received_at < ? AND root.received_by = ?`
    )
    .get(startIso, endIso, userId).n
  return {
    totalMinor: by.cash + by.card + by.online,
    cashMinor: by.cash,
    cardMinor: by.card,
    onlineMinor: by.online,
    receiptCount
  }
}

function myVisits(db, userId, startIso, endIso) {
  const visits = db
    .prepare(
      `SELECT v.id, v.visit_at, v.status, c.full_name AS customer_name, b.payment_status, b.is_void AS bill_void
         FROM visits v
         JOIN customers c ON c.id = v.customer_id
         LEFT JOIN bills b ON b.visit_id = v.id
        WHERE v.created_by = ? AND v.visit_at >= ? AND v.visit_at < ?
        ORDER BY v.visit_at DESC, v.id DESC`
    )
    .all(userId, startIso, endIso)
  const services = db.prepare('SELECT service_name FROM visit_services WHERE visit_id = ? ORDER BY id')
  return visits.map((v) => ({
    id: v.id,
    visitAt: v.visit_at,
    customerName: v.customer_name,
    services: services.all(v.id).map((s) => s.service_name),
    status: v.status,
    paymentStatus: v.status === 'cancelled' || v.bill_void ? null : (v.payment_status ?? null)
  }))
}
