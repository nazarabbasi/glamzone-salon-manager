/**
 * Settings → Receipt printer (owner only).
 * Choose a printer installed in Windows (any connection — USB, network, Bluetooth — through its
 * driver), automatic printing, copies, the printed salon details and footer; preview and test.
 * Everything is stored in the database settings, so it survives restarts and updates.
 */
import { useEffect, useState } from 'react'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'
import { useLoad } from '../../lib/useLoad'

const HEADER_FIELDS = [
  ['receiptSalonName', 'Salon name', 60],
  ['receiptAddress', 'Address', 80],
  ['receiptPhone', 'Telephone', 40],
  ['receiptWhatsapp', 'WhatsApp', 40],
  ['receiptFooter', 'Footer message', 120]
]

export default function ReceiptPrinterSettings({ settings, onSaved }) {
  const toast = useToast()
  const printers = useLoad(() => window.api.receipts.printers(), [])
  const [header, setHeader] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (settings) setHeader(Object.fromEntries(HEADER_FIELDS.map(([k]) => [k, settings[k] ?? ''])))
  }, [settings])

  async function save(patch, message) {
    setBusy(true)
    setError(null)
    try {
      await window.api.settings.update(patch)
      if (message) toast.success(message)
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  async function run(fn, message) {
    setError(null)
    try {
      await fn()
      if (message) toast.success(message)
    } catch (err) {
      setError(err.message)
    }
  }

  if (!settings) return null
  const chosen = settings.receiptPrinterName
  const installed = printers.data ?? []
  const missing = chosen && printers.data && !installed.some((p) => p.name === chosen)
  const headerChanged = HEADER_FIELDS.some(([k]) => (header[k] ?? '') !== (settings[k] ?? ''))

  return (
    <section className="card">
      {error && <div className="alert alert-error">{error}</div>}
      <div className="settings-row">
        <div>
          <div className="cell-strong"><Icon name="printer" size={16} /> Receipt printer</div>
          <p className="muted small">
            A 3-inch (80 mm) thermal printer installed in Windows — USB, network or Bluetooth all work once Windows has its driver.
            Customers get one receipt per payment: visit date, services with the staff member, products and quantities, item prices (if switched on below), discount and the payment summary. Never costs.
          </p>
        </div>
      </div>
      <div className="settings-grid">
        <div className="field">
          <label htmlFor="rp-printer">Printer</label>
          <div className="row-gap">
            <select
              id="rp-printer"
              className="select grow"
              value={chosen ?? ''}
              disabled={busy}
              onChange={(e) => save({ receiptPrinterName: e.target.value || null }, e.target.value ? `Receipts will print on ${e.target.value}.` : 'Receipt printing turned off.')}
            >
              <option value="">— No receipt printer —</option>
              {missing && <option value={chosen}>{chosen} (not found)</option>}
              {installed.map((p) => <option key={p.name} value={p.name}>{p.displayName}</option>)}
            </select>
            <button type="button" className="btn btn-sm" onClick={printers.reload} title="Look for printers again">Refresh</button>
          </div>
          {missing && <span className="hint text-danger">This printer is no longer installed (or was renamed). Choose it again.</span>}
          {printers.data && installed.length === 0 && <span className="hint">No printers found. Install the printer in Windows first, then press Refresh.</span>}
        </div>
        <div className="field">
          <label htmlFor="rp-copies">Copies per payment</label>
          <select id="rp-copies" className="select" value={settings.receiptCopies} disabled={busy} onChange={(e) => save({ receiptCopies: Number(e.target.value) }, 'Copies updated.')}>
            <option value={1}>1 copy</option>
            <option value={2}>2 copies (customer + salon)</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="rp-width">Printable width</label>
          <select id="rp-width" className="select" value={settings.receiptWidthMm} disabled={busy} onChange={(e) => save({ receiptWidthMm: Number(e.target.value) }, 'Printable width updated.')}>
            <option value={72}>72 mm (standard for 80 mm paper)</option>
            <option value={64}>64 mm (if the right edge is cut off)</option>
          </select>
        </div>
      </div>
      <label className="checkbox" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={settings.receiptAutoPrint} disabled={busy} onChange={(e) => save({ receiptAutoPrint: e.target.checked }, e.target.checked ? 'Receipts will print automatically after each payment.' : 'Automatic printing turned off — staff can press Print receipt.')} />
        <span>Print automatically after each payment</span>
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={settings.receiptShowItemPrices !== false} disabled={busy} onChange={(e) => save({ receiptShowItemPrices: e.target.checked }, e.target.checked ? 'Receipts will show the price of each service and product.' : 'Receipts will list items without prices.')} />
        <span>Print the price of each service and product</span>
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={settings.receiptShowLogo !== false} disabled={busy} onChange={(e) => save({ receiptShowLogo: e.target.checked }, e.target.checked ? 'Receipts will start with the Glamzone logo.' : 'Receipts will start with the salon name in text.')} />
        <span>Print the Glamzone logo at the top (44 mm wide; replaces the salon-name line)</span>
      </label>

      <div className="subsection-title">Printed salon details</div>
      <div className="settings-grid">
        {HEADER_FIELDS.map(([k, label, max]) => (
          <div className="field" key={k}>
            <label htmlFor={`rp-${k}`}>{label}</label>
            <input id={`rp-${k}`} className="input" maxLength={max} value={header[k] ?? ''} onChange={(e) => setHeader((h) => ({ ...h, [k]: e.target.value }))} />
          </div>
        ))}
      </div>
      <div className="settings-actions">
        <button className="btn btn-primary" disabled={busy || !headerChanged || !header.receiptSalonName?.trim()} onClick={() => save(header, 'Receipt details saved.')}>
          Save details
        </button>
        <button className="btn" onClick={() => run(() => window.api.receipts.testPreview())}>Preview receipt</button>
        <button className="btn" disabled={!chosen} onClick={() => run(() => window.api.receipts.testPrint(), 'Test receipt sent to the printer.')}>
          <Icon name="printer" size={14} /> Print test receipt
        </button>
      </div>

      <div className="subsection-title">Full-length print test</div>
      <p className="muted small">
        A long sample receipt: 12 services, 6 products, a 10% discount, an earlier part-payment and a cash + card + online split payment.
        It has a width ruler at the top and an <strong>END OF TEST RECEIPT</strong> line at the bottom. On paper, both edge marks
        (|&lt; and &gt;|) and the END line must be visible, and the paper must be cut after the END line.
      </p>
      <div className="settings-actions">
        <button className="btn" onClick={() => run(() => window.api.receipts.testPreview({ variant: 'long' }))}>Preview long test receipt</button>
        <button className="btn" disabled={!chosen} onClick={() => run(() => window.api.receipts.testPrint({ variant: 'long' }), 'Long test receipt sent to the printer.')}>
          <Icon name="printer" size={14} /> Print long test receipt
        </button>
      </div>
    </section>
  )
}
