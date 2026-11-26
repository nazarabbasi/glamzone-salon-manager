/**
 * Correction history for a visit. Shows what changed operationally for everyone;
 * the bill effect appears only when the backend included it (Super Admin).
 */
import { formatDateTime } from '../../lib/format'
import { formatMoney } from '../../lib/money'

/** Compare service lines by their stable line id: reassigned, removed, added. */
function diffServices(before, after) {
  const afterById = new Map(after.services.map((s) => [s.lineId, s]))
  const beforeIds = new Set(before.services.map((s) => s.lineId))
  const reassigned = []
  const removed = []
  for (const b of before.services) {
    const a = afterById.get(b.lineId)
    if (!a) removed.push(b)
    else if (a.staffId !== b.staffId) reassigned.push({ service: b.service, from: b.staff, to: a.staff })
  }
  const added = after.services.filter((a) => !beforeIds.has(a.lineId))
  return { reassigned, removed, added }
}

export default function CorrectionHistory({ corrections }) {
  if (!corrections?.length) return null
  return (
    <div className="history">
      <div className="note-label">Correction history</div>
      {corrections.map((c) => {
        const { reassigned, removed, added } = diffServices(c.before, c.after)
        return (
          <div key={c.id} className="history-item">
            <div className="history-head">
              <span className="cell-strong">{c.correctedBy ?? 'Unknown'}</span>
              <span className="cell-sub-muted">{formatDateTime(c.correctedAt)}</span>
            </div>
            <div className="history-reason">“{c.reason}”</div>
            <ul className="diff-list">
              {c.before.customer.id !== c.after.customer.id && (
                <li>Customer: <s>{c.before.customer.name}</s> → {c.after.customer.name}</li>
              )}
              {reassigned.map((r, i) => (
                <li key={'s' + i}>{r.service}: {r.from ?? '—'} → {r.to ?? '—'}</li>
              ))}
              {removed.map((s) => <li key={'r' + s.lineId} className="diff-removed">− {s.service} ({s.staff ?? '—'})</li>)}
              {added.map((s) => <li key={'a' + s.lineId} className="diff-added">+ {s.service} ({s.staff ?? '—'})</li>)}
              {(c.before.notes ?? '') !== (c.after.notes ?? '') && <li>Notes updated</li>}
            </ul>
            {c.billBefore && c.billAfter && (
              <div className="history-bill">
                Bill {c.billAfter.billNo}: {formatMoney(c.billBefore.totalMinor)} → <strong>{formatMoney(c.billAfter.totalMinor)}</strong>
                {c.billAfter.totalMinor !== c.billBefore.totalMinor && (
                  <span className={c.billAfter.totalMinor > c.billBefore.totalMinor ? 'diff-added' : 'diff-removed'}>
                    {' '}({c.billAfter.totalMinor > c.billBefore.totalMinor ? '+' : '−'}
                    {formatMoney(Math.abs(c.billAfter.totalMinor - c.billBefore.totalMinor))})
                  </span>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
