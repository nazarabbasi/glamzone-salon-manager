/**
 * New retail sale. Each sale is its own bill, optionally linked to a customer.
 * No prices are shown while building the sale. After saving, the backend returns the
 * amount to collect for THIS sale only (checkout exception) — shown once, here.
 */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import ProductPicker from '../inventory/ProductPicker'
import { CustomerPicker } from '../visits/pickers'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatQty } from '../../lib/qty'
import { formatMoney } from '../../lib/money'

export default function NewSalePage() {
  const navigate = useNavigate()
  const toast = useToast()
  const { can, handleAuthError } = useAuth()
  const [customer, setCustomer] = useState(null)
  const [pickingCustomer, setPickingCustomer] = useState(false)
  const [lines, setLines] = useState([]) // { product, quantity }
  const [notes, setNotes] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { sale, checkout }

  const products = useLoad(() => window.api.inventory.listProducts({ status: 'active', retailOnly: true }), [])
  // Only Available (sealed) stock can be sold — opened containers are In Use.
  const available = (products.data ?? []).filter((p) => p.availableMilli > 0)

  const add = (p) => setLines((ls) => [...ls, { product: p, quantity: '1' }])
  const update = (id, quantity) => setLines((ls) => ls.map((l) => (l.product.id === id ? { ...l, quantity } : l)))
  const remove = (id) => setLines((ls) => ls.filter((l) => l.product.id !== id))

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const res = await window.api.sales.create({
        customerId: customer?.id,
        notes: notes.trim() || undefined,
        items: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity }))
      })
      toast.success(`Sale ${res.sale.saleNo} recorded.`)
      setDone(res)
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <div className="page page-narrow">
        <div className="card success-card">
          <div className="success-icon"><Icon name="check" size={28} /></div>
          <h2>Sale recorded</h2>
          <p className="muted">{done.sale.saleNo}{done.sale.customerName ? ` · ${done.sale.customerName}` : ''}</p>
          <div className="checkout-amount" aria-label="Amount to collect">
            <div className="checkout-label">Amount to collect</div>
            <div className="checkout-value">{formatMoney(done.checkout.amountDueMinor)}</div>
          </div>
          <ul className="plain-list">
            {done.sale.items.map((i) => <li key={i.productId}>{i.productName} × {formatQty(i.quantityMilli)} {i.unit}</li>)}
          </ul>
          <div className="form-actions center">
            <button className="btn" onClick={() => navigate('/sales')}>View sales</button>
            <button className="btn" onClick={() => (setDone(null), setLines([]), setCustomer(null), setNotes(''), products.reload())}>New sale</button>
            {can('payments.record') && (
              <button className="btn btn-primary" onClick={() => navigate(done.sale.customerId ? `/checkout?customer=${done.sale.customerId}&bill=${done.sale.id}` : `/checkout?walkin=1&bill=${done.sale.id}`)}>
                <Icon name="cash" /> Collect payment
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const canSave = lines.length > 0 && lines.every((l) => Number(l.quantity) > 0) && !busy

  return (
    <div className="page">
      <Link to="/sales" className="back-link"><Icon name="arrowLeft" size={16} /> Retail sales</Link>
      <div className="page-header">
        <div>
          <h1>New retail sale</h1>
          <p className="muted">Products sold to a customer. This creates its own bill, separate from any visit.</p>
        </div>
      </div>
      <div className="visit-grid">
        <div className="visit-main">
          <section className="card">
            <div className="step-title"><span className="step-num">1</span> Customer (optional)</div>
            {customer ? (
              <div className="selected-customer">
                <div className="grow">
                  <div className="cell-strong">{customer.fullName}</div>
                  <div className="cell-sub-muted">{customer.phone || 'No phone'}</div>
                </div>
                <button className="btn btn-sm" onClick={() => setCustomer(null)}>Remove</button>
              </div>
            ) : pickingCustomer ? (
              <CustomerPicker onPick={(c) => (setCustomer(c), setPickingCustomer(false))} />
            ) : (
              <button className="btn" onClick={() => setPickingCustomer(true)}><Icon name="user" /> Link to a customer</button>
            )}
          </section>
          <section className="card">
            <div className="step-title"><span className="step-num">2</span> Products</div>
            <ProductPicker
              products={available}
              excludeIds={lines.map((l) => l.product.id)}
              onPick={add}
              emptyText="No retail products in stock."
              unavailable={(p) => (!p.isRetail ? `${p.name} is not sold to customers.` : `${p.name} has no Available stock to sell.`)}
              scanActive={!done}
            />
          </section>
        </div>
        <aside className="card visit-summary">
          <div className="step-title"><span className="step-num">3</span> Review &amp; save</div>
          {lines.length === 0 ? (
            <div className="summary-empty">No products added yet.</div>
          ) : (
            <ul className="line-list">
              {lines.map((l) => {
                const over = Number(l.quantity) * 1000 > l.product.availableMilli
                return (
                  <li key={l.product.id} className="line-item">
                    <div className="line-head">
                      <div>
                        <div className="cell-strong">{l.product.name}</div>
                        <div className={`cell-sub-muted${over ? ' text-danger' : ''}`}>{formatQty(l.product.availableMilli)} {l.product.unit} available</div>
                      </div>
                      <button className="icon-btn" onClick={() => remove(l.product.id)} aria-label={`Remove ${l.product.name}`}><Icon name="x" size={16} /></button>
                    </div>
                    <input className={`input select-sm${over ? ' select-missing' : ''}`} inputMode={l.product.trackingType === 'measured' ? 'decimal' : 'numeric'} aria-label={`Quantity of ${l.product.name}`} value={l.quantity} onChange={(e) => update(l.product.id, e.target.value)} />
                  </li>
                )
              })}
            </ul>
          )}
          <div className="field">
            <label htmlFor="sale-notes">Notes (optional)</label>
            <input id="sale-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {error && <div className="alert alert-error">{error}</div>}
          <button className="btn btn-primary btn-block" disabled={!canSave} onClick={save}>{busy ? 'Saving…' : 'Complete sale'}</button>
        </aside>
      </div>
    </div>
  )
}
