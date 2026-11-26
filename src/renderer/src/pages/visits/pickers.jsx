/** Reusable pickers for the visit screens (new visit and visit correction). */
import { useMemo, useState } from 'react'
import Icon from '../../components/Icon'
import { useLoad, useDebounced } from '../../lib/useLoad'

export function CustomerPicker({ onPick, onAddNew }) {
  const [q, setQ] = useState('')
  const query = useDebounced(q, 200)
  const results = useLoad(
    () => (query.trim() ? window.api.customers.search({ query, limit: 8 }) : Promise.resolve(null)),
    [query]
  )
  return (
    <div>
      <div className="row-gap">
        <div className="input-icon grow">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Search by name or phone…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        </div>
        {onAddNew && <button className="btn" onClick={onAddNew}><Icon name="plus" /> New customer</button>}
      </div>
      {results.data && (
        <div className="pick-list">
          {results.data.rows.length === 0 ? (
            <div className="pick-empty">
              No customer found for “{query}”.{' '}
              {onAddNew && <button className="link-button" onClick={onAddNew}>Add a new customer</button>}
            </div>
          ) : (
            results.data.rows.map((c) => (
              <button key={c.id} className="pick-item" onClick={() => onPick(c)}>
                <span className="avatar">{initials(c.fullName)}</span>
                <span className="grow">
                  <span className="cell-strong">{c.fullName}</span>
                  <span className="cell-sub-muted"> {c.phone || 'No phone'}</span>
                </span>
                <span className="cell-sub-muted">{c.visitCount} visit{c.visitCount === 1 ? '' : 's'}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export function ServicePicker({ services, loading, onAdd }) {
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const categories = useMemo(() => [...new Set(services.map((s) => s.categoryName))], [services])
  const filtered = services.filter(
    (s) => (!category || s.categoryName === category) && (!q || s.name.toLowerCase().includes(q.toLowerCase()))
  )
  const grouped = categories
    .map((c) => ({ name: c, items: filtered.filter((s) => s.categoryName === c) }))
    .filter((g) => g.items.length)

  if (!loading && services.length === 0) {
    return <div className="summary-empty">No active services yet. The owner can add services on the Services page.</div>
  }
  return (
    <div>
      <div className="input-icon">
        <Icon name="search" size={16} />
        <input id="service-search" className="input" placeholder="Search services…" aria-label="Search services" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="chips chips-filter">
        <button className={`chip-btn${category === '' ? ' active' : ''}`} onClick={() => setCategory('')}>All</button>
        {categories.map((c) => (
          <button key={c} className={`chip-btn${category === c ? ' active' : ''}`} onClick={() => setCategory(c)}>{c}</button>
        ))}
      </div>
      <div className="service-groups">
        {grouped.map((g) => (
          <div key={g.name}>
            <div className="group-label">{g.name}</div>
            <div className="service-grid">
              {g.items.map((s) => (
                <button key={s.id} className="service-tile" onClick={() => onAdd(s)}>
                  <span>{s.name}</span>
                  {s.durationMinutes && <span className="cell-sub-muted">{s.durationMinutes} min</span>}
                  <Icon name="plus" size={16} className="tile-plus" />
                </button>
              ))}
            </div>
          </div>
        ))}
        {grouped.length === 0 && !loading && <div className="summary-empty">No services match.</div>}
      </div>
    </div>
  )
}

export function initials(name) {
  return String(name)
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}
