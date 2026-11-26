/** Owner: every payment collection, with filters; open one to void or correct it. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../../components/Icon'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { formatDate, formatTime } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { FinanceTabs, PeriodPicker, initialPeriod } from './common'
import ReceiptModal from './ReceiptModal'

const PAGE = 50
const METHOD_LABEL = { cash: 'Cash', card: 'Card', online: 'Online' }

export default function PaymentsPage() {
  const [period, setPeriod] = useState(initialPeriod('thisMonth'))
  const [method, setMethod] = useState('')
  const [status, setStatus] = useState('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState(null)
  const q = useDebounced(query)
  const list = useLoad(
    () => window.api.payments.list({ from: period.from, to: period.to, method: method || undefined, status, query: q || undefined, limit: PAGE, offset: page * PAGE }),
    [period.from, period.to, method, status, q, page]
  )
  const count = list.data?.count ?? 0
  const reset = (fn) => (v) => (setPage(0), fn(v))

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Finance</h1>
          <p className="muted">Payments received. Collections are permanent; a mistake is voided or corrected, never deleted.</p>
        </div>
        <Link to="/checkout" className="btn btn-primary"><Icon name="cash" /> Collect payment</Link>
      </div>
      <FinanceTabs />
      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Receipt, bill, customer or phone…" value={query} onChange={(e) => reset(setQuery)(e.target.value)} />
        </div>
        <PeriodPicker value={period} onChange={reset(setPeriod)} allowAll />
        <select className="select" aria-label="Method" value={method} onChange={(e) => reset(setMethod)(e.target.value)}>
          <option value="">Any method</option>
          <option value="cash">Cash</option>
          <option value="card">Card</option>
          <option value="online">Online</option>
        </select>
        <select className="select" aria-label="Status" value={status} onChange={(e) => reset(setStatus)(e.target.value)}>
          <option value="all">Valid and void</option>
          <option value="valid">Valid only</option>
          <option value="void">Void only</option>
        </select>
      </div>
      {list.error && <div className="alert alert-error">{list.error}</div>}
      <div className="result-count">
        {list.data ? `${count} collection${count === 1 ? '' : 's'} · ${formatMoney(list.data.validAmountMinor)} received (excluding void)` : ' '}
      </div>
      <div className="table-wrap">
        <table className="table table-click">
          <thead>
            <tr><th>Date</th><th>Receipt</th><th>Customer</th><th>Bills</th><th>Method</th><th>Received by</th><th>Status</th><th className="num">Amount</th></tr>
          </thead>
          <tbody>
            {!list.data && list.loading && <tr><td colSpan={8} className="table-empty">Loading…</td></tr>}
            {list.data?.rows.length === 0 && <tr><td colSpan={8} className="table-empty">No payments in this period.</td></tr>}
            {list.data?.rows.map((r) => (
              <tr key={r.id} onClick={() => setOpen(r.id)} className={r.isVoid ? 'row-muted' : ''}>
                <td className="nowrap"><div className="cell-strong">{formatDate(r.receivedAt)}</div><div className="cell-sub-muted">{formatTime(r.receivedAt)}</div></td>
                <td className="mono">{r.receiptNo}</td>
                <td>{r.customerName ?? <span className="muted-text">Walk-in</span>}</td>
                <td className="mono small">{[...new Set(r.allocations.map((a) => a.billNo))].join(', ')}</td>
                <td>{r.methods.map((m) => METHOD_LABEL[m.method]).join(' + ')}</td>
                <td>{r.receivedBy}</td>
                <td>
                  {r.isVoid ? <span className="badge badge-danger">Void</span> : r.replacesReceiptNo ? <span className="badge badge-accent">Correction</span> : <span className="badge badge-success">Valid</span>}
                </td>
                <td className="num">{formatMoney(r.amountMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {count > PAGE && (
        <div className="pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(count / PAGE)}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= count} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}
      {open && <ReceiptModal receiptId={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
    </div>
  )
}
