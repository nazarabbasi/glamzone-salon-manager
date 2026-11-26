/** Product page: stock by state (Available / In Use / Total usable), usage counts, actions and full history. */
import { useInventoryChanged } from '../../lib/barcode'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import MovementTable from './MovementTable'
import ProductFormModal from './ProductFormModal'
import AdjustStockModal from './AdjustStockModal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatQty, qtyUnit, STATUS_BADGE, TRACKING_LABELS, actionsFor, actionLabel } from '../../lib/qty'
import { formatMoney } from '../../lib/money'

export default function ProductDetailPage() {
  const productId = Number(useParams().id)
  const navigate = useNavigate()
  const toast = useToast()
  const { can } = useAuth()
  const [editing, setEditing] = useState(false)
  const [adjusting, setAdjusting] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const product = useLoad(() => window.api.inventory.getProduct({ id: productId }), [productId])
  const history = useLoad(() => window.api.stock.movements({ productId, limit: 500 }), [productId])
  const meta = useLoad(() => window.api.inventory.meta(), [])
  const categories = useLoad(() => (can('products.manage') ? window.api.inventory.listCategories({ includeInactive: true }) : Promise.resolve([])), [])
  const reload = () => (product.reload(), history.reload())
  useInventoryChanged(reload) // stock changed from the scan pop-up (hooks must run before any early return)

  if (product.error) {
    return (
      <div className="page">
        <Link to="/inventory" className="back-link"><Icon name="arrowLeft" size={16} /> Inventory</Link>
        <div className="alert alert-error">{product.error}</div>
      </div>
    )
  }
  const p = product.data
  if (!p) return <div className="page"><p className="muted">Loading…</p></div>
  const [badge, label] = STATUS_BADGE[p.status]

  return (
    <div className="page">
      <Link to="/inventory" className="back-link"><Icon name="arrowLeft" size={16} /> Inventory</Link>
      <div className="profile-header card">
        <div className="stat-ico stat-ico-lg"><Icon name="box" size={24} /></div>
        <div className="grow">
          <h1>{p.name}</h1>
          <div className="profile-meta">
            <span>{p.categoryName}</span>
            <span>{TRACKING_LABELS[p.trackingType]} · {p.unit}</span>
            {p.sku && <span className="mono">SKU {p.sku}</span>}
            {p.barcode && <span className="mono" title="Barcode"><Icon name="barcode" size={14} /> {p.barcode}</span>}
            <span>{p.isRetail ? 'Sold to customers' : 'Salon use only'}</span>
            <span className={`badge ${badge}`}>{label}</span>
          </div>
        </div>
        <div className="row-gap">
          {can('products.manage') && <button className="btn" onClick={() => setEditing(true)}><Icon name="edit" /> Edit</button>}
          {can('products.delete') && <button className="btn btn-danger" onClick={() => setDeleting(true)}>Delete</button>}
        </div>
      </div>

      <div className="action-bar">
        {can('inventory.use') && p.isActive && actionsFor(p).map((a) => (
          <button key={a} className="action-btn" onClick={() => navigate(`/inventory/do/${a}?product=${p.id}`)}>
            <span className="stat-ico"><Icon name={ACTION_ICONS[a]} size={18} /></span>
            <span>{actionLabel(a, p)}</span>
          </button>
        ))}
        {can('inventory.receive') && p.isActive && (
          <button className="action-btn" onClick={() => navigate(`/inventory/receive?product=${p.id}`)}>
            <span className="stat-ico"><Icon name="truck" size={18} /></span><span>Receive Stock</span>
          </button>
        )}
        {can('inventory.adjust') && (
          <button className="action-btn" onClick={() => setAdjusting(true)}>
            <span className="stat-ico"><Icon name="sliders" size={18} /></span><span>Adjust Stock</span>
          </button>
        )}
      </div>

      <div className="stat-row">
        {p.trackingType === 'container' ? (
          <>
            <div className="stat"><div className="stat-label">Available</div><div className="stat-value">{formatQty(p.availableMilli)}</div><div className="muted-text small">sealed, ready to open or sell</div></div>
            <div className="stat"><div className="stat-label">In Use</div><div className="stat-value">{formatQty(p.inUseMilli)}</div><div className="muted-text small">opened in the salon</div></div>
            <div className={`stat${p.status === 'low' ? ' stat-warn' : p.status === 'out' ? ' stat-danger' : ''}`}><div className="stat-label">Total usable</div><div className="stat-value">{qtyUnit(p.stockMilli, p)}</div><div className="muted-text small">alert at {p.minStockMilli ? formatQty(p.minStockMilli) : '—'}</div></div>
            <div className="stat"><div className="stat-label">Empty recorded</div><div className="stat-value">{formatQty(p.usedMonthMilli)}</div><div className="muted-text small">this month · {formatQty(p.usedAllTimeMilli)} all time</div></div>
          </>
        ) : (
          <>
            <div className={`stat${p.status === 'low' ? ' stat-warn' : p.status === 'out' ? ' stat-danger' : ''}`}><div className="stat-label">In stock</div><div className="stat-value">{formatQty(p.stockMilli)} <span className="stat-unit">{p.unit}</span></div><div className="muted-text small">alert at {p.minStockMilli ? formatQty(p.minStockMilli) : '—'}</div></div>
            <div className="stat"><div className="stat-label">Used</div><div className="stat-value">{formatQty(p.usedMonthMilli)} <span className="stat-unit">{p.unit}</span></div><div className="muted-text small">this month · {formatQty(p.usedAllTimeMilli)} all time</div></div>
          </>
        )}
        {p.retailPriceMinor !== undefined && (
          <>
            <div className="stat"><div className="stat-label">Sale price</div><div className="stat-value stat-value-sm">{p.retailPriceMinor != null ? formatMoney(p.retailPriceMinor) : '—'}</div></div>
            <div className="stat"><div className="stat-label" title="Weighted average cost of the stock on hand — used for cost of goods sold and reports.">Avg. unit cost · stock value</div><div className="stat-value stat-value-sm">{p.avgUnitCostMinor != null ? `${formatMoney(p.avgUnitCostMinor)} · ${formatMoney(p.stockValueMinor)}` : '—'}{p.valueProvisional && <span className="text-warning small"> (provisional)</span>}</div></div>
            <div className="stat"><div className="stat-label" title="Estimate only: quantity × latest unit cost. Not used for profit or cost of goods sold.">Latest unit cost · est. value</div><div className="stat-value stat-value-sm">{p.defaultCostMinor != null ? `${formatMoney(p.defaultCostMinor)} · ${formatMoney(p.estimatedValueMinor)}` : 'No cost yet'}</div></div>
          </>
        )}
      </div>

      <h2 className="section-title">Stock history</h2>
      <MovementTable rows={history.data?.rows} loading={history.loading} showProduct={false} />

      {editing && (
        <ProductFormModal product={p} categories={categories.data ?? []} units={meta.data?.units ?? {}} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), reload())} />
      )}
      {adjusting && (
        <AdjustStockModal product={p} reasonCodes={meta.data?.reasonCodes ?? []} onClose={() => setAdjusting(false)} onSaved={() => (setAdjusting(false), reload())} />
      )}
      {deleting && (
        <DeleteProductModal
          product={p}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            toast.success(`${p.name} was deleted. Its stock history is kept.`)
            navigate('/inventory')
          }}
          onAdjust={() => (setDeleting(false), setAdjusting(true))}
        />
      )}
    </div>
  )
}

const ACTION_ICONS = { open: 'bottle', empty: 'trash', used: 'checkCircle' }

function DeleteProductModal({ product, onClose, onDeleted, onAdjust }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const hasStock = product.stockMilli !== 0
  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      await window.api.inventory.deleteProduct({ id: product.id, reason })
      onDeleted()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal title={`Delete ${product.name}?`} onClose={onClose} busy={busy} width={480}>
      {error && <div className="alert alert-error">{error}</div>}
      {hasStock ? (
        <>
          <p className="modal-message">
            This product still has <strong>{formatQty(product.stockMilli)} {product.unit}</strong> in stock. Stock is never removed automatically —
            first record a stock adjustment with a reason (for example returned to supplier or damaged), then delete.
          </p>
          <div className="form-actions">
            <button className="btn" onClick={onClose}>Close</button>
            <button className="btn btn-primary" onClick={onAdjust}>Adjust stock…</button>
          </div>
        </>
      ) : (
        <>
          <p className="modal-message">The product will be hidden from lists, receiving and sales. All its stock history, receipts and sales are kept.</p>
          <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor="pd-reason">Reason</label>
            <input id="pd-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </div>
          <div className="form-actions">
            <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn btn-danger-solid" onClick={confirm} disabled={busy || !reason.trim()}>{busy ? 'Deleting…' : 'Delete product'}</button>
          </div>
        </>
      )}
    </Modal>
  )
}
