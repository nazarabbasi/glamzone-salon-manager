/** Stock history: every movement, with filters. */
import { useState } from 'react'
import InventoryTabs from './InventoryTabs'
import MovementTable from './MovementTable'
import { useLoad } from '../../lib/useLoad'
import { DATE_PRESETS } from '../../lib/dates'
import { MOVEMENT_LABELS } from '../../lib/qty'

const PAGE = 100

export default function MovementsPage() {
  const [productId, setProductId] = useState('')
  const [type, setType] = useState('')
  const [userId, setUserId] = useState('')
  const [preset, setPreset] = useState('month')
  const [page, setPage] = useState(0)
  const products = useLoad(() => window.api.inventory.listProducts({ status: 'all' }), [])
  const users = useLoad(() => window.api.stock.movementUsers(), [])
  const range = DATE_PRESETS[preset].range()
  const moves = useLoad(
    () => window.api.stock.movements({ ...range, productId: productId || undefined, type: type || undefined, userId: userId || undefined, limit: PAGE, offset: page * PAGE }),
    [productId, type, userId, preset, page]
  )
  const reset = (fn) => (e) => (setPage(0), fn(e.target.value))
  const count = moves.data?.count ?? 0

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Inventory</h1>
          <p className="muted">Every stock change is recorded permanently with who made it and why.</p>
        </div>
      </div>
      <InventoryTabs />
      <div className="filters">
        <select className="select" value={preset} onChange={reset(setPreset)} aria-label="Date range">
          {Object.entries(DATE_PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
        </select>
        <select className="select" value={productId} onChange={reset(setProductId)} aria-label="Product">
          <option value="">All products</option>
          {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select className="select" value={type} onChange={reset(setType)} aria-label="Type">
          <option value="">All types</option>
          {Object.entries(MOVEMENT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select className="select" value={userId} onChange={reset(setUserId)} aria-label="User">
          <option value="">Everyone</option>
          {users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
      {moves.error && <div className="alert alert-error">{moves.error}</div>}
      <div className="result-count">{moves.data ? `${count} movement${count === 1 ? '' : 's'}` : ' '}</div>
      <MovementTable rows={moves.data?.rows} loading={moves.loading} emptyText="No stock movements match these filters." />
      {count > PAGE && (
        <div className="pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(count / PAGE)}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= count} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}
    </div>
  )
}
