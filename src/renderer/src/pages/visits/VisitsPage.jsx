/** Customer Visits: searchable, filterable visit history. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../../components/Icon'
import VisitTable from './VisitTable'
import VisitDetailModal from './VisitDetailModal'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { DATE_PRESETS, customRange } from '../../lib/dates'

const PAGE = 50

export default function VisitsPage() {
  const [query, setQuery] = useState('')
  const [preset, setPreset] = useState('week')
  const [custom, setCustom] = useState({ from: '', to: '' })
  const [staffId, setStaffId] = useState('')
  const [serviceId, setServiceId] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState(null)
  const q = useDebounced(query)

  const staff = useLoad(() => window.api.staff.list({}), [])
  const services = useLoad(() => window.api.catalog.listServices({}), [])

  const range = preset === 'custom' ? customRange(custom.from, custom.to) : DATE_PRESETS[preset].range()
  const visits = useLoad(
    () =>
      window.api.visits.list({
        ...range,
        query: q || undefined,
        staffId: staffId || undefined,
        serviceId: serviceId || undefined,
        status: status || undefined,
        limit: PAGE,
        offset: page * PAGE
      }),
    [q, preset, custom.from, custom.to, staffId, serviceId, status, page]
  )
  const resetPage = (fn) => (e) => {
    setPage(0)
    fn(e.target.value)
  }

  async function openVisit(v) {
    setOpen(await window.api.visits.get({ id: v.id }).catch(() => v))
  }

  const count = visits.data?.count ?? 0
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Customer Visits</h1>
          <p className="muted">Every visit with its services and the staff who performed them.</p>
        </div>
        <Link to="/visits/new" className="btn btn-primary">
          <Icon name="plus" /> New visit
        </Link>
      </div>

      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Customer name or phone…" value={query} onChange={resetPage(setQuery)} />
        </div>
        <select className="select" value={preset} onChange={resetPage(setPreset)} aria-label="Date range">
          {Object.entries(DATE_PRESETS).map(([k, p]) => (
            <option key={k} value={k}>{p.label}</option>
          ))}
          <option value="custom">Custom range…</option>
        </select>
        {preset === 'custom' && (
          <>
            <input type="date" className="input" value={custom.from} onChange={(e) => (setPage(0), setCustom((c) => ({ ...c, from: e.target.value })))} aria-label="From" />
            <input type="date" className="input" value={custom.to} onChange={(e) => (setPage(0), setCustom((c) => ({ ...c, to: e.target.value })))} aria-label="To" />
          </>
        )}
        <select className="select" value={staffId} onChange={resetPage(setStaffId)} aria-label="Staff">
          <option value="">All staff</option>
          {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
        </select>
        <select className="select" value={serviceId} onChange={resetPage(setServiceId)} aria-label="Service">
          <option value="">All services</option>
          {services.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select className="select" value={status} onChange={resetPage(setStatus)} aria-label="Status">
          <option value="">Any status</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {visits.error && <div className="alert alert-error">{visits.error}</div>}
      <div className="result-count">{visits.data ? `${count} visit${count === 1 ? '' : 's'}` : ' '}</div>
      <VisitTable rows={visits.data?.rows} loading={visits.loading} onOpen={openVisit} emptyText="No visits match these filters." />

      {count > PAGE && (
        <div className="pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(count / PAGE)}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= count} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}

      {open && <VisitDetailModal visit={open} onClose={() => setOpen(null)} onChanged={visits.reload} />}
    </div>
  )
}
