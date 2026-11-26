/** Receipts & costs (Super Admin): purchase costs and receipts awaiting costs. */
import { useState } from 'react'
import InventoryTabs from './InventoryTabs'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useLoad } from '../../lib/useLoad'
import { formatDateTime } from '../../lib/format'
import { formatMoney, minorToInput } from '../../lib/money'
import { formatQty } from '../../lib/qty'

export default function ReceiptsPage() {
  const [pendingOnly, setPendingOnly] = useState(false)
  const [editing, setEditing] = useState(null)
  const receipts = useLoad(() => window.api.stock.listReceipts({ costsPending: pendingOnly, limit: 200 }), [pendingOnly])
  const rows = receipts.data?.rows

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Inventory</h1>
          <p className="muted">Purchase costs are visible only to the owner. They set the weighted average cost used for stock value, cost of goods sold and profit. Receipts without a cost make reports provisional.</p>
        </div>
      </div>
      <InventoryTabs />
      <div className="filters">
        <label className="checkbox inline">
          <input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} />
          <span>Only receipts with costs still to enter</span>
        </label>
      </div>
      {receipts.error && <div className="alert alert-error">{receipts.error}</div>}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Received</th><th>Supplier</th><th>Products</th><th className="num">Total cost</th><th>Status</th><th className="col-actions" /></tr>
          </thead>
          <tbody>
            {!rows && <tr><td colSpan={6} className="table-empty">Loading…</td></tr>}
            {rows?.length === 0 && <tr><td colSpan={6} className="table-empty">{pendingOnly ? 'All receipts have costs entered.' : 'No stock has been received yet.'}</td></tr>}
            {rows?.map((r) => (
              <tr key={r.id}>
                <td className="nowrap"><div className="cell-strong">{formatDateTime(r.receivedAt)}</div><div className="cell-sub-muted">by {r.receivedBy}</div></td>
                <td>{r.supplierName ?? <span className="muted-text">—</span>}{r.invoiceRef && <div className="cell-sub-muted">Ref {r.invoiceRef}</div>}</td>
                <td>
                  <div className="chips">{r.items.map((i) => <span key={i.id} className="chip">{i.productName} × {formatQty(i.quantityMilli)}</span>)}</div>
                </td>
                <td className="num">{formatMoney(r.totalCostMinor)}</td>
                <td>{r.costsPending ? <span className="badge badge-warning">Costs pending</span> : <span className="badge badge-success">Complete</span>}</td>
                <td className="col-actions"><button className="btn btn-sm" onClick={() => setEditing(r)}>{r.costsPending ? 'Enter costs' : 'Edit costs'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <CostsModal receipt={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), receipts.reload())} />}
    </div>
  )
}

function CostsModal({ receipt, onClose, onSaved }) {
  const toast = useToast()
  const [costs, setCosts] = useState(() => Object.fromEntries(receipt.items.map((i) => [i.id, i.lineCostMinor != null ? minorToInput(i.lineCostMinor) : ''])))
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    setError(null)
    try {
      const items = receipt.items.filter((i) => costs[i.id] !== '').map((i) => ({ itemId: i.id, lineCost: costs[i.id] }))
      await window.api.stock.setReceiptCosts({ receiptId: receipt.id, items })
      toast.success('Costs saved.')
      onSaved()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal title="Purchase costs" subtitle={`${receipt.supplierName ?? 'Receipt'} · ${formatDateTime(receipt.receivedAt)}. Enter the total cost of each line.`} onClose={onClose} busy={busy} width={560}>
      {error && <div className="alert alert-error">{error}</div>}
      <table className="table table-compact">
        <thead><tr><th>Product</th><th className="num">Quantity</th><th className="num">Line cost (Rs)</th></tr></thead>
        <tbody>
          {receipt.items.map((i) => (
            <tr key={i.id}>
              <td>{i.productName}</td>
              <td className="num">{formatQty(i.quantityMilli)} {i.unit}</td>
              <td className="num"><input className="input select-sm input-num" inputMode="decimal" aria-label={`Cost of ${i.productName}`} value={costs[i.id]} onChange={(e) => setCosts((c) => ({ ...c, [i.id]: e.target.value }))} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="form-actions">
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save costs'}</button>
      </div>
    </Modal>
  )
}
