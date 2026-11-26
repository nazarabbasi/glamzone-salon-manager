/**
 * The records behind a chart point or segment, in a panel that slides in from the right.
 * Each row can open the underlying record (customer profile, product, checkout, attendance…).
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import Portal from '../../components/Portal'
import { Skeleton } from '../../components/Motion'
import { formatMoney } from '../../lib/money'
import { formatDateTime } from '../../lib/format'
import { formatQty } from '../../lib/qty'
import { PAYMENT_STATUS } from '../../lib/status'
import { friendlyTime } from '../../context/AttendanceContext'
import { hours, prettyRange } from './format'

const METHOD = { cash: 'Cash', card: 'Card', online: 'Online' }

function cell(col, row) {
  const v = row[col.key]
  if (v === null || v === undefined || v === '') return col.kind === 'money' ? '—' : ''
  switch (col.kind) {
    case 'money':
      return formatMoney(v)
    case 'datetime':
      return formatDateTime(v)
    case 'date':
      return new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    case 'qty':
      return `${v > 0 && col.key === 'qtyMilli' ? '+' : ''}${formatQty(v)} ${row.unit ?? ''}`.trim()
    case 'minutes':
      return v ? hours(v) : '—'
    case 'method':
      return METHOD[v] ?? v
    case 'payment': {
      const [label, cls] = PAYMENT_STATUS[v] ?? [v, 'badge-neutral']
      return <span className={`badge ${cls}`}>{label}</span>
    }
    default:
      return /^\d{1,2}:\d{2}/.test(String(v)) && (col.key === 'checkIn' || col.key === 'checkOut') ? String(v).replace(/^(\d{1,2}:\d{2})/, (m) => friendlyTime(m)) : String(v)
  }
}

export default function DrillDrawer({ request, onClose }) {
  const navigate = useNavigate()
  const [state, setState] = useState({ loading: true, data: null, error: null })
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    let alive = true
    setState({ loading: true, data: null, error: null })
    window.api.analytics
      .records(request.payload)
      .then((data) => alive && setState({ loading: false, data, error: null }))
      .catch((err) => alive && setState({ loading: false, data: null, error: err.message }))
    return () => {
      alive = false
    }
  }, [request])

  const close = () => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return onClose()
    setLeaving(true)
    setTimeout(onClose, 200)
  }
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && close()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const d = state.data
  // Rendered under <body> (see Portal): inside the page it was positioned against the page's animated,
  // scrolling widget area instead of the window, and the top bar behind it stayed clickable.
  return (
    <Portal>
      <div className={`drawer-backdrop${leaving ? ' is-leaving' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <aside className="drawer" role="dialog" aria-modal="true" aria-label={request.title ?? d?.title ?? 'Records'}>
          <header className="drawer-header">
            <div>
              <div className="eyebrow">Records behind the chart</div>
              <h2>{request.title ?? d?.title ?? 'Records'}</h2>
              {d && (
                <p className="muted">
                  {prettyRange(d.period.from, d.period.to)} · {d.rows.length}
                  {d.truncated ? '+' : ''} record{d.rows.length === 1 ? '' : 's'}
                </p>
              )}
            </div>
            <button type="button" className="btn btn-ghost btn-icon" onClick={close} aria-label="Close">
              <Icon name="x" />
            </button>
          </header>
          <div className="drawer-body">
            {state.loading && <Skeleton lines={8} />}
            {state.error && <div className="alert alert-danger">{state.error}</div>}
            {d && !d.rows.length && (
              <div className="empty-state compact">
                <div className="empty-icon"><Icon name="search" size={24} /></div>
                <p>No records for this selection.</p>
              </div>
            )}
            {d && d.rows.length > 0 && (
              <div className="table-wrap">
                <table className="table drawer-table">
                  <thead>
                    <tr>
                      {d.columns.map((c) => (
                        <th key={c.key} className={c.align === 'right' ? 'num' : ''}>{c.label}</th>
                      ))}
                      <th aria-label="Open" />
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r, i) => (
                      <tr key={r.id ?? `${r.at}-${i}`} className={r.link ? 'row-click' : ''} onClick={r.link ? () => navigate(r.link) : undefined}>
                        {d.columns.map((c) => (
                          <td key={c.key} className={c.align === 'right' ? 'num' : ''}>{cell(c, r)}</td>
                        ))}
                        <td className="drawer-open">{r.link && <Icon name="chevron" size={16} className="rot-270" />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {d?.truncated && <p className="muted small">Showing the most recent 400 records. Narrow the period or filters to see the rest.</p>}
          </div>
        </aside>
      </div>
    </Portal>
  )
}
