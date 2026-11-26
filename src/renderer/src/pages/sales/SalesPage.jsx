/** Retail sales list and details. Amounts appear only for the owner; voiding is owner-only. */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import BillModal from '../finance/BillModal'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { DATE_PRESETS, formatDate, formatTime } from '../../lib/dates'
import { formatDateTime } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import { formatQty } from '../../lib/qty'

const PAGE = 50

export function SalesTable({ rows, loading, onOpen, showCustomer = true, emptyText = 'No sales found.' }) {
  const withMoney = rows?.some((r) => r.totalMinor !== undefined)
  const cols = 4 + (showCustomer ? 1 : 0) + (withMoney ? 1 : 0)
  return (
    <div className="table-wrap">
      <table className="table table-click">
        <thead>
          <tr>
            <th>Date</th>
            <th>Sale</th>
            {showCustomer && <th>Customer</th>}
            <th>Products</th>
            <th>Status</th>
            {withMoney && <th className="num">Total</th>}
          </tr>
        </thead>
        <tbody>
          {!rows && loading && <tr><td colSpan={cols} className="table-empty">Loading…</td></tr>}
          {rows?.length === 0 && <tr><td colSpan={cols} className="table-empty">{emptyText}</td></tr>}
          {rows?.map((s) => (
            <tr key={s.id} onClick={() => onOpen(s)} className={s.status === 'void' ? 'row-muted' : ''}>
              <td className="nowrap"><div className="cell-strong">{formatDate(s.soldAt)}</div><div className="cell-sub-muted">{formatTime(s.soldAt)}</div></td>
              <td className="mono">{s.saleNo}</td>
              {showCustomer && <td>{s.customerName ?? <span className="muted-text">Walk-in</span>}</td>}
              <td><div className="chips">{s.items.map((i) => <span key={i.productId} className="chip">{i.productName} × {formatQty(i.quantityMilli)}</span>)}</div></td>
              <td>{s.status === 'void' ? <span className="badge badge-danger">Void</span> : <span className="badge badge-success">Completed</span>}</td>
              {withMoney && <td className="num">{formatMoney(s.totalMinor)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function SalesPage() {
  const { can } = useAuth()
  const [query, setQuery] = useState('')
  const [preset, setPreset] = useState('week')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState(null)
  const q = useDebounced(query)
  const range = DATE_PRESETS[preset].range()
  const sales = useLoad(() => window.api.sales.list({ ...range, query: q || undefined, status: status || undefined, limit: PAGE, offset: page * PAGE }), [q, preset, status, page])
  const count = sales.data?.count ?? 0

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Retail Sales</h1>
          <p className="muted">Products sold to customers. Each sale has its own bill.</p>
        </div>
        {can('inventory.sell') && <Link to="/sales/new" className="btn btn-primary"><Icon name="plus" /> New sale</Link>}
      </div>
      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Customer, product or sale number…" value={query} onChange={(e) => (setPage(0), setQuery(e.target.value))} />
        </div>
        <select className="select" value={preset} onChange={(e) => (setPage(0), setPreset(e.target.value))} aria-label="Date range">
          {Object.entries(DATE_PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
        </select>
        <select className="select" value={status} onChange={(e) => (setPage(0), setStatus(e.target.value))} aria-label="Status">
          <option value="">Any status</option>
          <option value="completed">Completed</option>
          <option value="void">Void</option>
        </select>
      </div>
      {sales.error && <div className="alert alert-error">{sales.error}</div>}
      <div className="result-count">{sales.data ? `${count} sale${count === 1 ? '' : 's'}` : ' '}</div>
      <SalesTable rows={sales.data?.rows} loading={sales.loading} onOpen={setOpen} />
      {count > PAGE && (
        <div className="pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(count / PAGE)}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= count} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}
      {open && <SaleDetailModal sale={open} onClose={() => setOpen(null)} onChanged={sales.reload} />}
    </div>
  )
}

export function SaleDetailModal({ sale, onClose, onChanged }) {
  const { can, handleAuthError } = useAuth()
  const toast = useToast()
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const withMoney = sale.totalMinor !== undefined
  const navigate = useNavigate()
  const [showBill, setShowBill] = useState(false)
  if (showBill) return <BillModal billId={sale.id} onClose={() => setShowBill(false)} onChanged={onChanged} />

  async function doVoid() {
    setBusy(true)
    setError(null)
    try {
      await window.api.sales.void({ id: sale.id, reason })
      toast.success(`Sale ${sale.saleNo} voided and stock restored.`)
      onChanged?.()
      onClose()
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={`Sale ${sale.saleNo}`} subtitle={`${formatDateTime(sale.soldAt)} · by ${sale.soldBy ?? '—'}${sale.customerName ? ` · ${sale.customerName}` : ''}`} onClose={onClose} busy={busy} width={560}>
      {sale.linkedVisitId && <div className="alert alert-info alert-tight">Bought during a customer visit — paid together with that visit at checkout.</div>}
      {sale.status === 'void' && <div className="alert alert-error">Void{sale.voidReason ? `: ${sale.voidReason}` : ''}{sale.voidedBy ? ` (by ${sale.voidedBy})` : ''}</div>}
      {error && <div className="alert alert-error">{error}</div>}
      <table className="table table-compact">
        <thead><tr><th>Product</th><th className="num">Quantity</th>{withMoney && <th className="num">Price</th>}{withMoney && <th className="num">Line total</th>}</tr></thead>
        <tbody>
          {sale.items.map((i) => (
            <tr key={i.productId}>
              <td>{i.productName}</td>
              <td className="num">{formatQty(i.quantityMilli)} {i.unit}</td>
              {withMoney && <td className="num">{formatMoney(i.unitPriceMinor)}</td>}
              {withMoney && <td className="num">{formatMoney(i.lineTotalMinor)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {withMoney && (
        <div className="bill-summary">
          {sale.taxMinor > 0 && <div><span>Tax</span><span>{formatMoney(sale.taxMinor)}</span></div>}
          <div className="bill-total"><span>Total</span><span>{formatMoney(sale.totalMinor)}</span></div>
          <div><span>Payment</span><span>{{ unpaid: 'Unpaid', partial: 'Partially paid', paid: 'Paid' }[sale.paymentStatus]}</span></div>
        </div>
      )}
      {sale.notes && <div className="note-box"><div className="note-label">Notes</div>{sale.notes}</div>}
      {voiding ? (
        <div className="cancel-box">
          <div className="field">
            <label htmlFor="void-reason">Reason for voiding</label>
            <input id="void-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            <span className="hint">The products will be returned to stock.</span>
          </div>
          <div className="form-actions">
            <button className="btn" onClick={() => setVoiding(false)} disabled={busy}>Keep sale</button>
            <button className="btn btn-danger-solid" onClick={doVoid} disabled={busy || !reason.trim()}>{busy ? 'Voiding…' : 'Void sale'}</button>
          </div>
        </div>
      ) : (
        <div className="form-actions">
          {can('sales.void') && sale.status === 'completed' && <button className="btn btn-danger" onClick={() => setVoiding(true)}>Void sale…</button>}
          {can('finance.view') && <button className="btn" onClick={() => setShowBill(true)}>Bill &amp; payments</button>}
          {can('payments.record') && sale.status === 'completed' && sale.paymentStatus !== 'paid' && (
            <button className="btn" onClick={() => navigate(sale.customerId ? `/checkout?customer=${sale.customerId}&bill=${sale.id}` : `/checkout?walkin=1&bill=${sale.id}`)}>Collect payment</button>
          )}
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      )}
    </Modal>
  )
}
