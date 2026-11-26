import { formatDate } from '../../lib/dates'

/** List of possibly-duplicate customers, with a "use this one" action. */
export default function DuplicateMatches({ matches, onUse, useLabel = 'Use this customer', title }) {
  if (!matches?.length) return null
  return (
    <div className="dup-box">
      <div className="dup-title">{title ?? 'Possible existing customer — please check before creating a new record'}</div>
      {matches.map((m) => (
        <div key={m.id} className="dup-row">
          <div>
            <div className="cell-strong">{m.fullName}</div>
            <div className="cell-sub-muted">
              {m.phone || 'No phone'} · {m.visitCount} visit{m.visitCount === 1 ? '' : 's'}
              {m.lastVisitAt ? ` · last ${formatDate(m.lastVisitAt)}` : ''}
            </div>
            <div className="badge-group" style={{ marginTop: 4 }}>
              {m.reasons.map((r) => (
                <span key={r} className="badge badge-warning">{r}</span>
              ))}
            </div>
          </div>
          {onUse && (
            <button type="button" className="btn btn-sm" onClick={() => onUse(m)}>
              {useLabel}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
