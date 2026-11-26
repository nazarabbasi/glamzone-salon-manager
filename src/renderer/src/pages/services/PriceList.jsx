/**
 * Service price list (Services page, "Price list" tab): every active service with its current price,
 * for answering customers quickly. Read-only, for Super Admin and Admin. The prices come from
 * catalog:priceList — the same price a visit is billed at.
 */
import { useMemo, useState } from 'react'
import Icon from '../../components/Icon'
import { useLoad } from '../../lib/useLoad'
import { formatMoney } from '../../lib/money'

export default function PriceList() {
  const list = useLoad(() => window.api.catalog.priceList(), [])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')

  const categories = useMemo(() => {
    const seen = new Map()
    for (const s of list.data ?? []) seen.set(s.categoryId, s.categoryName)
    return [...seen]
  }, [list.data])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const out = new Map()
    for (const s of list.data ?? []) {
      if (category && s.categoryId !== Number(category)) continue
      if (q && !s.name.toLowerCase().includes(q) && !s.categoryName.toLowerCase().includes(q)) continue
      if (!out.has(s.categoryId)) out.set(s.categoryId, { name: s.categoryName, items: [] })
      out.get(s.categoryId).items.push(s)
    }
    return [...out.values()]
  }, [list.data, query, category])
  const shown = groups.reduce((n, g) => n + g.items.length, 0)

  return (
    <div className="price-list">
      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Find a service or category…" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus aria-label="Find a service" />
        </div>
        <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {list.data && <span className="muted small">{shown} of {list.data.length} services · current prices, as charged on the bill</span>}
      </div>

      {list.error && <div className="alert alert-error">{list.error}</div>}
      {!list.data && !list.error && <div className="table-wrap"><div className="table-empty">Loading…</div></div>}
      {list.data && shown === 0 && <div className="table-wrap"><div className="table-empty">{list.data.length ? 'No service matches your search.' : 'No active services yet.'}</div></div>}

      {groups.map((g) => (
        <section key={g.name} className="table-wrap price-group" aria-label={g.name}>
          <table className="table">
            <thead>
              <tr>
                <th>{g.name}</th>
                <th className="num">Price</th>
              </tr>
            </thead>
            <tbody>
              {g.items.map((s) => (
                <tr key={s.id} data-service-id={s.id}>
                  <td>
                    <div className="cell-strong">{s.name}</div>
                    {s.durationMinutes ? <div className="cell-sub-muted">{s.durationMinutes} min</div> : null}
                  </td>
                  <td className="num price-list-price">{formatMoney(s.priceMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  )
}
