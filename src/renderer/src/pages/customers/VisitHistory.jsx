/**
 * Customer visit history (from customers:history), newest first.
 *
 *  VisitHistory           the full, filterable list on the customer profile. Each visit or purchase
 *                         opens in place to show every detail: services with the employee who did each,
 *                         products and quantities, notes, who recorded it, payment status — and for the
 *                         owner the prices, subtotal, discount (amount and %), total, paid, balance,
 *                         payment methods and the receipts (reprint / preview).
 *  ReturningCustomerPanel a compact summary for New visit: last visit and what was done, usual stylist,
 *                         the previous few visits — so reception sees at a glance what the customer had.
 *
 * Admin sees everything except amounts and receipts (financial privacy).
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'
import { formatDate, formatTime } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { formatQty } from '../../lib/qty'
import { PAYMENT_STATUS } from '../../lib/status'

export const SETTLEMENT = PAYMENT_STATUS
const pct = (bp) => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`
const qtyText = (p) => (p.measured ? `${formatQty(p.quantityMilli)} ${p.unit ?? ''}`.trim() : `× ${formatQty(p.quantityMilli)}`)

function Settlement({ value }) {
  const [label, cls] = SETTLEMENT[value] ?? ['—', 'badge-neutral']
  return <span className={`badge ${cls}`}>{label}</span>
}

/** One-line summary of what was done: "Haircut (Hira), Hair Colour (Sana) · Shampoo ×2". */
export function servicesLine(e) {
  const s = e.services.map((x) => (x.staff ? `${x.name} (${x.staff})` : x.name)).join(', ')
  const p = e.products.map((x) => `${x.name} ${qtyText(x)}`).join(', ')
  return [s, p].filter(Boolean).join(' · ') || '—'
}

export default function VisitHistory({ history, owner, onOpenVisit }) {
  const [filter, setFilter] = useState('all')
  const [open, setOpen] = useState(() => new Set(history?.entries?.[0] ? [key(history.entries[0])] : []))
  const entries = (history?.entries ?? []).filter((e) =>
    filter === 'all' ? true : filter === 'visits' ? e.kind === 'visit' : filter === 'purchases' ? e.kind === 'sale' : e.settlement === 'unpaid' || e.settlement === 'partial'
  )
  const toggle = (k) => setOpen((s) => {
    const n = new Set(s)
    n.has(k) ? n.delete(k) : n.add(k)
    return n
  })

  return (
    <div>
      <div className="vh-filter">
        <div className="segmented" role="group" aria-label="Show">
          {[['all', 'Everything'], ['visits', 'Visits'], ['purchases', 'Product purchases'], ['open', 'Not fully paid']].map(([k, l]) => (
            <button key={k} type="button" className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <span className="muted-text small">{entries.length} record{entries.length === 1 ? '' : 's'} · newest first · click a record for details</span>
      </div>
      {!entries.length && <div className="summary-empty">{history?.entries?.length ? 'Nothing matches this filter.' : 'No visits yet. Register the first one with “New visit”.'}</div>}
      <div className="vh-list">
        {entries.map((e) => {
          const k = key(e)
          const isOpen = open.has(k)
          return (
            <article key={k} className={`vh-item${e.status === 'cancelled' ? ' cancelled' : ''}${isOpen ? ' open' : ''}`}>
              <button type="button" className="vh-head" onClick={() => toggle(k)} aria-expanded={isOpen}>
                <div>
                  <div className="vh-date">{formatDate(e.at)}</div>
                  <div className="vh-time">{formatTime(e.at)} · {e.kind === 'visit' ? 'Visit' : 'Product purchase'}</div>
                </div>
                <div className="vh-lines">
                  {e.services.map((s, i) => (
                    <div key={`s${i}`} className="vh-line"><span className="cell-strong">{s.name}</span>{s.staff && <span className="who">by {s.staff}</span>}</div>
                  ))}
                  {e.products.length > 0 && (
                    <div className="vh-line"><span className="muted-text small">Products:</span> {e.products.map((p) => `${p.name} ${qtyText(p)}`).join(', ')}</div>
                  )}
                  {e.notes && <div className="vh-line muted-text small"><Icon name="edit" size={13} /> {e.notes}</div>}
                </div>
                <div className="vh-right">
                  {owner && e.totalMinor !== undefined && <span className="vh-amount">{formatMoney(e.totalMinor)}</span>}
                  {e.status === 'cancelled' ? <Settlement value="cancelled" /> : <Settlement value={e.settlement} />}
                  <Icon name="chevron" size={16} />
                </div>
              </button>
              {isOpen && <VisitDetail e={e} owner={owner} onOpenVisit={onOpenVisit} />}
            </article>
          )
        })}
      </div>
    </div>
  )
}

const key = (e) => `${e.kind}-${e.visitId ?? e.saleId}`

function VisitDetail({ e, owner, onOpenVisit }) {
  const toast = useToast()
  const [printing, setPrinting] = useState(null)

  async function reprint(r, preview) {
    setPrinting(r.id)
    try {
      if (preview) await window.api.receipts.preview({ receiptId: r.id })
      else {
        const res = await window.api.receipts.print({ receiptId: r.id })
        toast.success(`Receipt ${r.receiptNo} sent to ${res.printer}.`)
      }
    } catch (err) {
      toast.error(err.message)
    } finally {
      setPrinting(null)
    }
  }

  return (
    <div className="vh-body">
      <div className="vh-cols">
        <div>
          <div className="vh-sub">{e.kind === 'visit' ? 'Services and products' : 'Products'}</div>
          <table className="vh-table">
            <thead>
              <tr><th>Item</th><th>Done by / quantity</th>{owner && <th className="num">Price</th>}</tr>
            </thead>
            <tbody>
              {e.services.map((s, i) => (
                <tr key={`s${i}`}><td className="cell-strong">{s.name}</td><td>{s.staff ?? '—'}</td>{owner && <td className="num">{formatMoney(s.priceMinor)}</td>}</tr>
              ))}
              {e.products.map((p, i) => (
                <tr key={`p${i}`}>
                  <td className="cell-strong">{p.name}</td>
                  <td>{p.measured ? qtyText(p) : `${formatQty(p.quantityMilli)} ${owner ? `× ${formatMoney(p.unitPriceMinor)}` : ''}`}</td>
                  {owner && <td className="num">{formatMoney(p.lineTotalMinor)}</td>}
                </tr>
              ))}
              {!e.services.length && !e.products.length && <tr><td colSpan={3} className="muted-text">No items.</td></tr>}
            </tbody>
          </table>
          <div className="row-gap small muted-text" style={{ marginTop: 10 }}>
            {e.docNos.length > 0 && <span>Bill {e.docNos.join(', ')}</span>}
            {e.recordedBy && <span>· Recorded by {e.recordedBy}</span>}
            {e.status === 'cancelled' && e.cancelReason && <span>· Cancelled: {e.cancelReason}</span>}
          </div>
          {e.notes && <div className="note-box" style={{ marginBottom: 0 }}><div className="note-label">Visit notes</div>{e.notes}</div>}
        </div>
        <div>
          {owner ? (
            <>
              <div className="vh-sub">Bill</div>
              <div className="vh-money">
                <div><span>Subtotal</span><span>{formatMoney(e.subtotalMinor)}</span></div>
                {e.discountMinor > 0 && (
                  <div>
                    <span>Discount{e.discountPercentBp ? ` (${pct(e.discountPercentBp)})` : ''}{e.discountReason ? <span className="muted-text small"> · {e.discountReason}</span> : null}</span>
                    <span>−{formatMoney(e.discountMinor)}</span>
                  </div>
                )}
                {e.taxMinor > 0 && <div><span>Tax</span><span>{formatMoney(e.taxMinor)}</span></div>}
                <div className="total"><span>Total</span><span>{formatMoney(e.totalMinor)}</span></div>
                <div><span>Paid{e.paymentMethods.length ? ` · ${e.paymentMethods.join(' + ')}` : ''}</span><span>{formatMoney(e.paidMinor)}</span></div>
                <div className={e.balanceMinor > 0 ? 'text-danger' : ''}><span>Balance</span><span>{formatMoney(e.balanceMinor)}</span></div>
              </div>
              <div className="vh-sub" style={{ marginTop: 14 }}>Receipts</div>
              <div className="vh-receipts">
                {!e.receipts.length && <span className="muted-text small">No payments recorded yet.</span>}
                {e.receipts.map((r) => (
                  <div key={r.id} className="vh-receipt">
                    <div>
                      <div className="cell-strong">{r.receiptNo}{r.isVoid && <span className="badge badge-neutral badge-gap">Void</span>}</div>
                      <div className="cell-sub-muted">{formatDate(r.at)} {formatTime(r.at)} · {r.methods.map((m) => `${m.label} ${formatMoney(m.amountMinor)}`).join(' + ')}{r.receivedBy ? ` · ${r.receivedBy}` : ''}</div>
                    </div>
                    <div className="row-gap">
                      <button className="btn btn-sm" disabled={printing === r.id} onClick={() => reprint(r, true)}>View</button>
                      <button className="btn btn-sm" disabled={printing === r.id || r.isVoid} onClick={() => reprint(r, false)}><Icon name="printer" size={14} /> Reprint</button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="vh-sub">Payment</div>
              <p className="small" style={{ margin: 0 }}><Settlement value={e.status === 'cancelled' ? 'cancelled' : e.settlement} /></p>
              {(e.settlement === 'unpaid' || e.settlement === 'partial') && e.status !== 'cancelled' && (
                <p className="small muted" style={{ marginTop: 10 }}>Amounts are shown on the Collect payment screen.</p>
              )}
            </>
          )}
          {e.kind === 'visit' && onOpenVisit && (
            <button className="btn btn-sm" style={{ marginTop: 14 }} onClick={() => onOpenVisit(e.visitId)}>Open visit record</button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Compact "returning customer" summary for New visit. */
export function ReturningCustomerPanel({ customerId, history }) {
  if (!history) return null
  const s = history.summary
  const recent = history.entries.filter((e) => e.kind === 'visit' && e.status === 'completed').slice(0, 3)
  if (!s.visitCount) {
    return (
      <div className="returning-panel">
        <div className="returning-head"><span className="cell-strong">First visit</span><span className="badge badge-info">New customer</span></div>
        <p className="small muted" style={{ margin: 0 }}>No previous visits are recorded for this customer.</p>
      </div>
    )
  }
  return (
    <div className="returning-panel" aria-label="Previous visits">
      <div className="returning-head">
        <span className="cell-strong">
          Returning customer · {s.visitCount} visit{s.visitCount === 1 ? '' : 's'}
          {s.usualStaff && <span className="muted-text"> · usually with {s.usualStaff}</span>}
        </span>
        <Link className="link small" to={`/customers/${customerId}`}>Full history</Link>
      </div>
      {s.openCount > 0 && <div className="alert alert-warning alert-tight">{s.openCount} earlier bill{s.openCount === 1 ? ' is' : 's are'} not fully paid.</div>}
      <div className="returning-list">
        {recent.map((e) => (
          <div key={e.visitId} className="returning-visit">
            <div>
              <div className="cell-strong">{formatDate(e.at)}</div>
              <div className="cell-sub-muted">{formatTime(e.at)}</div>
            </div>
            <div>
              {servicesLine(e)}
              {e.notes && <div className="cell-sub-muted">Note: {e.notes}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
