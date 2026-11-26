/** Customers: searchable list with sorting and paging; add new (with duplicate warnings). */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import CustomerForm from './CustomerForm'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { formatDate } from '../../lib/dates'

const PAGE = 50

export default function CustomersPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const { can } = useAuth()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('recent')
  const [page, setPage] = useState(0)
  const [adding, setAdding] = useState(false)
  const q = useDebounced(query)

  const list = useLoad(() => window.api.customers.search({ query: q, sort, limit: PAGE, offset: page * PAGE }), [q, sort, page])
  const count = list.data?.count ?? 0

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Customers</h1>
          <p className="muted">Find a customer by name or phone to see their full visit history.</p>
        </div>
        {can('customers.create') && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Icon name="plus" /> New customer
          </button>
        )}
      </div>

      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input
            className="input"
            placeholder="Search name or phone…"
            value={query}
            onChange={(e) => (setPage(0), setQuery(e.target.value))}
            autoFocus
          />
        </div>
        <select className="select" value={sort} onChange={(e) => (setPage(0), setSort(e.target.value))} aria-label="Sort">
          <option value="recent">Most recent visit</option>
          <option value="name">Name (A–Z)</option>
          <option value="visits">Most visits</option>
          <option value="newest">Newest customers</option>
        </select>
      </div>

      {list.error && <div className="alert alert-error">{list.error}</div>}
      <div className="result-count">{list.data ? `${count} customer${count === 1 ? '' : 's'}` : ' '}</div>

      <div className="table-wrap">
        <table className="table table-click">
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th className="num">Visits</th>
              <th>Last visit</th>
              <th>Customer since</th>
            </tr>
          </thead>
          <tbody>
            {!list.data && list.loading && <tr><td colSpan={5} className="table-empty">Loading…</td></tr>}
            {list.data?.rows.length === 0 && (
              <tr>
                <td colSpan={5} className="table-empty">
                  {q ? `No customers match “${q}”.` : 'No customers yet. They are added when registering a visit, or with “New customer”.'}
                </td>
              </tr>
            )}
            {list.data?.rows.map((c) => (
              <tr key={c.id} onClick={() => navigate(`/customers/${c.id}`)}>
                <td className="cell-strong">{c.fullName}</td>
                <td>{c.phone || <span className="muted-text">—</span>}</td>
                <td className="num">{c.visitCount}</td>
                <td>{c.lastVisitAt ? formatDate(c.lastVisitAt) : <span className="muted-text">Never</span>}</td>
                <td className="muted-text">{formatDate(c.createdAt)}</td>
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

      {adding && (
        <Modal title="New customer" onClose={() => setAdding(false)} width={600}>
          <CustomerForm
            onCancel={() => setAdding(false)}
            onSaved={(c) => {
              toast.success(`Customer ${c.fullName} added.`)
              navigate(`/customers/${c.id}`)
            }}
            onUseExisting={(m) => navigate(`/customers/${m.id}`)}
          />
        </Modal>
      )}
    </div>
  )
}
