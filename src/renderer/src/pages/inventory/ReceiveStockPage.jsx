/**
 * Receive stock: find (or scan) a product, enter how many arrived, save. Several products can
 * go on one receipt. Supplier and invoice details are optional and folded away.
 * Admin enters quantities only; the owner may also enter the line cost (total for the line).
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import ProductPicker from './ProductPicker'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { stockLine, unitPlural } from '../../lib/qty'

export default function ReceiveStockPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const { can, handleAuthError } = useAuth()
  const withCost = can('finance.edit')
  const [supplier, setSupplier] = useState('')
  const [invoiceRef, setInvoiceRef] = useState('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState([]) // { product, quantity, lineCost }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const products = useLoad(() => window.api.inventory.listProducts({ status: 'active' }), [])
  const supplierQ = useDebounced(supplier, 200)
  const suggestions = useLoad(() => window.api.stock.supplierSuggestions({ query: supplierQ }), [supplierQ])

  const [lastAdded, setLastAdded] = useState(null)
  const add = (p) => (setLines((ls) => (ls.some((l) => l.product.id === p.id) ? ls : [...ls, { product: p, quantity: '', lineCost: '' }])), setLastAdded(p.id))

  // Opened from a product's page ("Receive Stock"): start with that product on the list.
  const [params] = useSearchParams()
  const preProduct = Number(params.get('product')) || null
  const [preDone, setPreDone] = useState(false)
  useEffect(() => {
    if (preDone || !preProduct || !products.data) return
    const p = products.data.find((x) => x.id === preProduct)
    if (p) add(p)
    setPreDone(true)
  }, [preDone, preProduct, products.data])
  const update = (id, k, v) => setLines((ls) => ls.map((l) => (l.product.id === id ? { ...l, [k]: v } : l)))
  const remove = (id) => setLines((ls) => ls.filter((l) => l.product.id !== id))

  async function save() {
    setBusy(true)
    setError(null)
    try {
      await window.api.stock.receive({
        supplierName: supplier || undefined,
        invoiceRef: invoiceRef || undefined,
        notes: notes || undefined,
        items: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, ...(withCost && l.lineCost ? { lineCost: l.lineCost } : {}) }))
      })
      toast.success(`Stock received: ${lines.length} product${lines.length === 1 ? '' : 's'}.`)
      navigate('/inventory/movements')
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  // Quantities: more than zero; whole numbers for bottles/pieces (decimals only for measured products).
  const qtyProblem = (l) => {
    const q = l.quantity.trim()
    if (!q) return null
    if (!/^\d+(\.\d{1,3})?$/.test(q)) return 'Enter a number, e.g. 5'
    if (Number(q) <= 0) return 'Must be more than zero'
    if (l.product.trackingType !== 'measured' && !/^\d+$/.test(q)) return `Whole ${unitPlural(l.product.unit)} only`
    return null
  }
  const canSave = lines.length > 0 && lines.every((l) => Number(l.quantity) > 0 && !qtyProblem(l)) && !busy

  return (
    <div className="page">
      <Link to="/inventory" className="back-link"><Icon name="arrowLeft" size={16} /> Inventory</Link>
      <div className="page-header">
        <div>
          <h1>Receive stock</h1>
          <p className="muted">Record products delivered to the salon. Date and time are recorded automatically.</p>
        </div>
      </div>

      <div className="visit-grid">
        <div className="visit-main">
          <section className="card">
            <div className="step-title"><span className="step-num">1</span> Find the product</div>
            <ProductPicker products={products.data ?? []} excludeIds={lines.map((l) => l.product.id)} onPick={add} emptyText="No active products. The owner can add products on the Inventory page." />
          </section>
          <details className="card more-details-card">
            <summary>More details (optional) — supplier, invoice, notes</summary>
            <div className="grid-form-2">
              <div className="field">
                <label htmlFor="rc-supplier">Supplier (optional)</label>
                <input id="rc-supplier" className="input" list="supplier-options" value={supplier} onChange={(e) => setSupplier(e.target.value)} autoComplete="off" />
                <datalist id="supplier-options">{suggestions.data?.map((s) => <option key={s} value={s} />)}</datalist>
              </div>
              <div className="field">
                <label htmlFor="rc-ref">Invoice / reference (optional)</label>
                <input id="rc-ref" className="input" value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="rc-notes">Notes (optional)</label>
              <input id="rc-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </details>
        </div>

        <aside className="card visit-summary">
          <div className="step-title"><span className="step-num">2</span> How many arrived?</div>
          {lines.length === 0 ? (
            <div className="summary-empty">No products added yet.</div>
          ) : (
            <ul className="line-list">
              {lines.map((l) => (
                <li key={l.product.id} className="line-item">
                  <div className="line-head">
                    <div>
                      <div className="cell-strong">{l.product.name}</div>
                      <div className="cell-sub-muted">Now {stockLine(l.product)}</div>
                    </div>
                    <button className="icon-btn" onClick={() => remove(l.product.id)} aria-label={`Remove ${l.product.name}`}><Icon name="x" size={16} /></button>
                  </div>
                  <div className="row-gap">
                    <input
                      className="input select-sm"
                      inputMode={l.product.trackingType === 'measured' ? 'decimal' : 'numeric'}
                      placeholder={`Qty (${l.product.trackingType === 'measured' ? l.product.unit : unitPlural(l.product.unit)})`}
                      aria-label={`Quantity of ${l.product.name}`}
                      value={l.quantity}
                      autoFocus={l.product.id === lastAdded}
                      onChange={(e) => update(l.product.id, 'quantity', e.target.value)}
                    />
                    {qtyProblem(l) && <span className="hint text-danger">{qtyProblem(l)}</span>}
                    {withCost && (
                      <input className="input select-sm" inputMode="decimal" placeholder="Line cost Rs (optional)" aria-label={`Cost of ${l.product.name}`} value={l.lineCost} onChange={(e) => update(l.product.id, 'lineCost', e.target.value)} />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {withCost && lines.length > 0 && <div className="hint">Costs can also be entered later under Receipts &amp; costs.</div>}
          {error && <div className="alert alert-error">{error}</div>}
          <button className="btn btn-primary btn-block" disabled={!canSave} onClick={save}>
            {busy ? 'Saving…' : `Receive ${lines.length || ''} product${lines.length === 1 ? '' : 's'}`}
          </button>
        </aside>
      </div>
    </div>
  )
}
