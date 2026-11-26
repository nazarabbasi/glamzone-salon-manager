/**
 * Customer receipt printing (thermal 80 mm printers installed in Windows).
 *
 * The receipt is built and laid out HERE, in the main process, from the database, and sent
 * straight to the printer through env.printHtml(). Responses never contain receipt amounts —
 * only whether the job was sent — so an Admin's window never receives financial data.
 *
 *   receipts:print       print the receipt of a payment collection
 *                        - finance users (owner): any collection (reprints from payment history)
 *                        - Admin: ONLY the collection they just made in this sign-in session
 *   receipts:preview     show a real receipt on screen (owner)
 *   receipts:printers    printers installed in Windows (owner)
 *   receipts:testPrint   print a sample receipt to check the printer (owner)
 *                        { variant: 'short' | 'long' } — 'long' is the full-length physical print test
 *   receipts:testPreview show the sample receipt on screen (owner)
 *
 * Printing never changes a payment. A failed print is reported (and audited) and can be retried.
 */
import { fields, id as validId, oneOf } from '../../lib/validate.js'
import { AppError, forbidden, validationError } from '../../lib/errors.js'
import { hasPermission, P } from '../../security/permissions.js'
import { audit } from '../../services/audit.js'
import { getSetting } from '../../services/settings.js'
import { buildReceipt, renderReceiptHtml, receiptHeader, sampleReceipt } from '../../services/receipts.js'

/** Printer settings needed to print (owner-chosen, stored in the settings table). */
export function printerSettings(db) {
  return {
    printerName: getSetting(db, 'receipt_printer_name', null),
    autoPrint: getSetting(db, 'receipt_auto_print', true) === true,
    copies: getSetting(db, 'receipt_copies', 1) === 2 ? 2 : 1,
    widthMm: getSetting(db, 'receipt_width_mm', 72) === 64 ? 64 : 72
  }
}

async function send(env, db, user, { html, label, receiptNo, entityId }) {
  const s = printerSettings(db)
  if (!s.printerName) throw validationError('No receipt printer is set up yet. The owner can choose one in Settings → Receipt printer.')
  try {
    await env.printHtml({ html, printerName: s.printerName, copies: s.copies, widthMm: s.widthMm })
  } catch (err) {
    const reason = err?.message || 'The printer did not accept the receipt.'
    audit(db, user, 'receipt.print_failed', { entityType: 'payment_receipt', entityId, details: { receiptNo, printer: s.printerName, reason, label } })
    throw new AppError('PRINT_FAILED', `The receipt could not be printed: ${reason}`)
  }
  audit(db, user, 'receipt.print', { entityType: 'payment_receipt', entityId, details: { receiptNo, printer: s.printerName, copies: s.copies, label } })
  return { sent: true, printer: s.printerName }
}

export function registerReceiptRoutes(router) {
  router.register('receipts:print', { access: P.PAYMENTS_RECORD }, async (payload, { db, user, session, env }) => {
    const p = fields(payload, ['receiptId'])
    const receiptId = validId(p.receiptId, { label: 'Payment' })
    const owner = hasPermission(user.role, P.FINANCE_VIEW)
    if (!owner && session?.lastReceiptId !== receiptId) {
      throw forbidden('You can print only the receipt for the payment you have just collected.')
    }
    const rec = buildReceipt(db, receiptId)
    const html = renderReceiptHtml(rec, { widthMm: printerSettings(db).widthMm })
    return send(env, db, user, { html, label: owner ? 'reprint' : 'after payment', receiptNo: rec.receiptNo, entityId: receiptId })
  })

  router.register('receipts:preview', { access: P.FINANCE_VIEW }, async (payload, { db, env }) => {
    const p = fields(payload, ['receiptId'])
    const rec = buildReceipt(db, validId(p.receiptId, { label: 'Payment' }))
    const widthMm = printerSettings(db).widthMm
    await env.previewHtml({ html: renderReceiptHtml(rec, { widthMm }), title: `Receipt ${rec.receiptNo}`, widthMm })
    return true
  })

  router.register('receipts:printers', { access: P.SETTINGS_MANAGE }, async (_p, { env }) => env.listPrinters())

  const variantOf = (payload) => {
    const p = fields(payload ?? {}, ['variant'])
    return p.variant === undefined || p.variant === null ? 'short' : oneOf(p.variant, ['short', 'long'], { label: 'Test receipt' })
  }

  router.register('receipts:testPrint', { access: P.SETTINGS_MANAGE }, async (payload, { db, user, env }) => {
    const variant = variantOf(payload)
    const html = renderReceiptHtml(sampleReceipt(receiptHeader(db), { variant }), { widthMm: printerSettings(db).widthMm })
    const long = variant === 'long'
    return send(env, db, user, { html, label: long ? 'test (long)' : 'test', receiptNo: long ? 'RC-SAMPLE-LONG' : 'RC-SAMPLE', entityId: null })
  })

  router.register('receipts:testPreview', { access: P.SETTINGS_MANAGE }, async (payload, { db, env }) => {
    const variant = variantOf(payload)
    const widthMm = printerSettings(db).widthMm
    const html = renderReceiptHtml(sampleReceipt(receiptHeader(db), { variant }), { widthMm })
    await env.previewHtml({ html, title: `Receipt preview (${variant === 'long' ? 'long test' : 'sample'})`, widthMm })
    return true
  })
}
