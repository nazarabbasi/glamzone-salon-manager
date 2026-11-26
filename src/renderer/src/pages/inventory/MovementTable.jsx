/**
 * Stock movement history table (quantities only; never costs).
 * Container rows show Available and In Use before → after; other products show the stock.
 */
import { Link } from 'react-router-dom'
import { formatDate, formatTime } from '../../lib/dates'
import { formatQty, formatChange, unitPlural, MOVEMENT_LABELS } from '../../lib/qty'

const TYPE_BADGE = {
  purchase: 'badge-success',
  open: 'badge-info',
  empty: 'badge-accent',
  service_usage: 'badge-accent',
  adjustment: 'badge-neutral',
  sale: 'badge-accent',
  sale_reversal: 'badge-warning'
}

const arrow = (before, after) => (
  <>
    {formatQty(before)} → <strong>{formatQty(after)}</strong>
  </>
)

export default function MovementTable({ rows, loading, showProduct = true, emptyText = 'No stock movements yet.' }) {
  const cols = 6 + (showProduct ? 1 : 0)
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Date</th>
            {showProduct && <th>Product</th>}
            <th>Action</th>
            <th className="num">Quantity</th>
            <th className="num">Before → After</th>
            <th>Reason</th>
            <th>By</th>
          </tr>
        </thead>
        <tbody>
          {!rows && loading && <tr><td colSpan={cols} className="table-empty">Loading…</td></tr>}
          {rows?.length === 0 && <tr><td colSpan={cols} className="table-empty">{emptyText}</td></tr>}
          {rows?.map((m) => {
            const container = m.trackingType === 'container'
            const moved = m.type === 'open' ? m.inUseChangeMilli : m.changeMilli
            return (
              <tr key={m.id}>
                <td className="nowrap">
                  <div className="cell-strong">{formatDate(m.at)}</div>
                  <div className="cell-sub-muted">{formatTime(m.at)}</div>
                </td>
                {showProduct && (
                  <td><Link className="link" to={`/inventory/${m.productId}`}>{m.productName}</Link></td>
                )}
                <td><span className={`badge ${TYPE_BADGE[m.type] ?? 'badge-neutral'}`}>{MOVEMENT_LABELS[m.type] ?? m.type}</span></td>
                <td className={`num nowrap qty-change ${m.type === 'open' ? '' : moved > 0 ? 'diff-added' : 'diff-removed'}`}>
                  {m.type === 'open' ? formatQty(moved) : formatChange(moved)}{' '}
                  <span className="cell-sub-muted">{m.trackingType !== 'measured' && Math.abs(moved) !== 1000 ? unitPlural(m.unit) : m.unit}</span>
                </td>
                <td className="num nowrap">
                  {container ? (
                    <div className="state-history">
                      <div><span className="cell-sub-muted">Available</span> {arrow(m.availableBeforeMilli, m.availableAfterMilli)}</div>
                      <div><span className="cell-sub-muted">In Use</span> {arrow(m.inUseBeforeMilli, m.inUseAfterMilli)}</div>
                    </div>
                  ) : (
                    arrow(m.beforeMilli, m.afterMilli)
                  )}
                </td>
                <td className="reason-cell">{m.reason}</td>
                <td className="nowrap">{m.user ?? '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
