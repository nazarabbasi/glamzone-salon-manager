/**
 * Inventory: the everyday actions (Receive, Move to In Use, Mark as Empty, Mark as Used,
 * Adjust), the product list with Available / In Use / Total usable, and filters.
 * Actions are context-sensitive: only those that fit the salon's products are shown.
 */
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import InventoryTabs from './InventoryTabs'
import ProductFormModal from './ProductFormModal'
import AdjustStockModal from './AdjustStockModal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatQty, STATUS_BADGE, actionsFor, actionLabel } from '../../lib/qty'
import { useInventoryChanged } from '../../lib/barcode'
import { matchesProduct } from './ProductPicker'
import { formatMoney } from '../../lib/money'

const STATUS_FILTERS = [
  { value: 'active', label: 'All active' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'low', label: 'Low stock' },
  { value: 'out', label: 'Out of stock' },
  { value: 'inactive', label: 'Inactive' }
]

export default function InventoryPage() {
  const navigate = useNavigate()
  const { can } = useAuth()
  const manage = can('products.manage')
  const [query, setQuery] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [status, setStatus] = useState('active')
  const [editing, setEditing] = useState(null)
  const [adjusting, setAdjusting] = useState(null)
  const [managingCats, setManagingCats] = useState(false)

  const meta = useLoad(() => window.api.inventory.meta(), [])
  const categories = useLoad(() => window.api.inventory.listCategories({ includeInactive: manage }), [manage])
  const products = useLoad(() => window.api.inventory.listProducts({ status, categoryId: categoryId || undefined }), [status, categoryId])
  const summary = useLoad(() => window.api.inventory.summary(), [])

  const rows = useMemo(() => (products.data ?? []).filter((p) => matchesProduct(p, query)), [products.data, query])
  const [notice, setNotice] = useState(null)

  /** A barcode / SKU typed + Enter, or scanned: open that product. */
  async function openCode(raw) {
    const code = raw.trim()
    if (!code) return
    try {
      const found = await window.api.inventory.lookupCode({ code })
      if (found) navigate(`/inventory/${found.id}`)
      else setNotice(`No product has the code “${code}”.`)
    } catch (err) {
      setNotice(err.message)
    }
  }
  // A scan on this page opens the global scan pop-up (components/ScanPopup.jsx), which offers the
  // product's actions and an "Open product" link. A code typed in the search box + Enter still opens it here.

  // Which everyday actions apply to this salon's products (all products, not just the filter).
  const all = useLoad(() => window.api.inventory.listProducts({ status: 'active' }), [])
  const types = new Set((all.data ?? []).map((p) => p.trackingType))
  const hasMeasuredOnly = types.has('measured') && !types.has('pieces')
  const withMoney = products.data?.some((p) => p.retailPriceMinor !== undefined)
  const reload = () => (products.reload(), summary.reload(), all.reload())
  useInventoryChanged(reload) // stock changed from the scan pop-up
  const go = (action, p) => navigate(`/inventory/do/${action}${p ? `?product=${p.id}` : ''}`)
  const s = summary.data

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Inventory</h1>
          <p className="muted">Stock levels for salon and retail products. Every change is recorded in the stock history.</p>
        </div>
        <div className="row-gap">
          {can('inventory.sell') && <button className="btn" onClick={() => navigate('/sales/new')}><Icon name="bag" /> New sale</button>}
        </div>
      </div>
      <InventoryTabs />

      <div className="action-bar">
        {can('inventory.receive') && (
          <ActionButton icon="truck" label="Receive Stock" sub="New delivery" onClick={() => navigate('/inventory/receive')} />
        )}
        {can('inventory.use') && types.has('container') && (
          <>
            <ActionButton icon="bottle" label="Move to In Use" sub="Bottles opened" onClick={() => go('open')} />
            <ActionButton icon="trash" label="Mark as Empty" sub="Bottles finished" onClick={() => go('empty')} />
          </>
        )}
        {can('inventory.use') && (types.has('pieces') || types.has('measured')) && (
          <ActionButton icon="checkCircle" label={hasMeasuredOnly ? 'Record quantity used' : 'Mark as Used'} sub="Gloves, towels, wax…" onClick={() => go('used')} />
        )}
        {can('inventory.adjust') && <ActionButton icon="sliders" label="Adjust Stock" sub="Count, damage, loss" onClick={() => go('adjust')} />}
      </div>

      <div className="stat-row">
        <div className="stat"><div className="stat-label">Active products</div><div className="stat-value">{s?.activeProducts ?? '–'}</div></div>
        <button className={`stat stat-btn${s?.lowCount ? ' stat-warn' : ''}`} onClick={() => setStatus('low')}>
          <div className="stat-label">Low stock</div><div className="stat-value">{s?.lowCount ?? '–'}</div>
        </button>
        <button className={`stat stat-btn${s?.outCount ? ' stat-danger' : ''}`} onClick={() => setStatus('out')}>
          <div className="stat-label">Out of stock</div><div className="stat-value">{s?.outCount ?? '–'}</div>
        </button>
        {s?.stockValueMinor !== undefined && (
          <div className="stat"><div className="stat-label" title="Quantity × weighted average purchase cost — the same value the finance reports use.">Stock value (avg. cost)</div><div className="stat-value stat-value-sm">{formatMoney(s.stockValueMinor)}</div><div className="stat-sub muted-text small">{s.valueProvisional ? `provisional — ${s.uncostedReceiptLines} receipt line${s.uncostedReceiptLines === 1 ? '' : 's'} without cost` : 'weighted average cost'}</div></div>
        )}
      </div>

      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input
            className="input"
            placeholder="Search name, category, SKU or barcode…"
            value={query}
            onChange={(e) => (setQuery(e.target.value), setNotice(null))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              if (rows.length === 1 && query.trim()) navigate(`/inventory/${rows[0].id}`)
              else openCode(query)
            }}
          />
        </div>
        <select className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (inactive)'}</option>)}
        </select>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {STATUS_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
        <div className="grow" />
        {manage && (
          <>
            <button className="btn" onClick={() => setManagingCats(true)}>Categories</button>
            <button className="btn" onClick={() => setEditing({})} disabled={!categories.data?.some((c) => c.isActive)}><Icon name="plus" /> New product</button>
          </>
        )}
      </div>
      {manage && categories.data?.length === 0 && (
        <div className="alert alert-info">Start by creating a product category (for example “Hair care” or “Colour”), then add products.</div>
      )}
      {notice && <div className="alert alert-info alert-tight" role="status">{notice}</div>}
      {products.error && <div className="alert alert-error">{products.error}</div>}

      <div className="table-wrap">
        <table className="table table-click inventory-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Category</th>
              <th className="num" title="Total usable stock (sealed + in use). Low-stock alerts use this figure.">Stock</th>
              <th className="num">Alert at</th>
              <th>Status</th>
              {withMoney && <th className="num">Sale price</th>}
              {withMoney && <th className="num" title="Quantity × weighted average cost">Value (avg. cost)</th>}
              <th className="col-actions" />
            </tr>
          </thead>
          <tbody>
            {!products.data && <tr><td colSpan={8} className="table-empty">Loading…</td></tr>}
            {products.data && rows.length === 0 && <tr><td colSpan={8} className="table-empty">No products match.</td></tr>}
            {rows.map((p) => {
              const [badge, label] = STATUS_BADGE[p.status]
              return (
                <tr key={p.id} onClick={() => navigate(`/inventory/${p.id}`)} className={p.isActive ? '' : 'row-muted'}>
                  <td>
                    <div className="cell-strong">{p.name}</div>
                    <div className="cell-sub-muted">{[p.sku, p.isRetail ? 'Retail' : 'Salon use'].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td>{p.categoryName}</td>
                  <td className="num nowrap">
                    <span className="stock-figure">{formatQty(p.stockMilli)}</span><span className="stock-unit">{p.unit}</span>
                    {p.trackingType === 'container' && (
                      <div className="cell-sub-muted">{formatQty(p.availableMilli)} sealed · {formatQty(p.inUseMilli)} in use</div>
                    )}
                  </td>
                  <td className="num">{p.minStockMilli ? formatQty(p.minStockMilli) : '—'}</td>
                  <td><span className={`badge ${badge}`}>{label}</span></td>
                  {withMoney && <td className="num">{p.retailPriceMinor != null ? formatMoney(p.retailPriceMinor) : '—'}</td>}
                  {withMoney && <td className="num">{p.stockMilli > 0 ? <>{formatMoney(p.stockValueMinor)}{p.valueProvisional && <span className="text-warning" title="Some receipts for this product have no cost yet"> *</span>}</> : '—'}</td>}
                  <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                    <div className="row-actions">
                      {can('inventory.use') && p.isActive && actionsFor(p).map((a) => (
                        <button key={a} className="btn btn-sm" onClick={() => go(a, p)} title={actionLabel(a, p)}>{SHORT[a]}</button>
                      ))}
                      {can('inventory.adjust') && <button className="btn btn-sm" onClick={() => setAdjusting(p)}>Adjust</button>}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {editing && (
        <ProductFormModal
          product={editing.id ? editing : null}
          categories={categories.data ?? []}
          units={meta.data?.units ?? {}}
          onClose={() => setEditing(null)}
          onSaved={() => (setEditing(null), reload())}
        />
      )}
      {adjusting && (
        <AdjustStockModal product={adjusting} reasonCodes={meta.data?.reasonCodes ?? []} onClose={() => setAdjusting(null)} onSaved={() => (setAdjusting(null), reload())} />
      )}
      {managingCats && <ProductCategoriesModal categories={categories.data ?? []} onClose={() => setManagingCats(false)} onChanged={() => (categories.reload(), reload())} />}
    </div>
  )
}

const SHORT = { open: 'Open', empty: 'Empty', used: 'Used' }

function ActionButton({ icon, label, sub, onClick }) {
  return (
    <button className="action-btn" onClick={onClick}>
      <span className="stat-ico"><Icon name={icon} size={18} /></span>
      <span>{label}<small>{sub}</small></span>
    </button>
  )
}

function ProductCategoriesModal({ categories, onClose, onChanged }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  async function run(fn, msg) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      toast.success(msg)
      onChanged()
      return true
    } catch (err) {
      setError(err.message)
      return false
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Product categories" subtitle="Deactivating a category stops its products from being received or sold." onClose={onClose} busy={busy} width={520}>
      {error && <div className="alert alert-error">{error}</div>}
      <form className="row-gap" onSubmit={async (e) => (e.preventDefault(), (await run(() => window.api.inventory.createCategory({ name }), `Category “${name.trim()}” added.`)) && setName(''))}>
        <input className="input grow" placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <button className="btn btn-primary" disabled={busy || !name.trim()}>Add</button>
      </form>
      <ul className="cat-list">
        {categories.map((c) => (
          <li key={c.id} className={c.isActive ? '' : 'row-muted'}>
            <span className="grow"><span className="cell-strong">{c.name}</span><span className="cell-sub-muted"> · {c.activeProducts} active product{c.activeProducts === 1 ? '' : 's'}</span></span>
            {!c.isActive && <span className="badge badge-neutral">Inactive</span>}
            <button className="btn btn-sm" disabled={busy} onClick={() => run(() => window.api.inventory.updateCategory({ id: c.id, name: c.name, isActive: !c.isActive }), c.isActive ? 'Category deactivated.' : 'Category activated.')}>
              {c.isActive ? 'Deactivate' : 'Activate'}
            </button>
          </li>
        ))}
        {categories.length === 0 && <li className="muted-text">No categories yet.</li>}
      </ul>
    </Modal>
  )
}
