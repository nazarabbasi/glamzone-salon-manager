/**
 * Dashboard: "Outstanding payments" — every unpaid or partly paid bill (one row per bill, never
 * duplicated; void and fully paid bills are never listed), oldest first, with a Collect payment
 * button that opens Collect Payment with that customer and bill already selected.
 *
 * Super Admin sees each bill's amount, what has been paid, the balance and the total outstanding.
 * Admin sees the same list WITHOUT amounts (Admin accounts never receive bill amounts or payment
 * history); the amount to collect appears on the Collect Payment screen once the bill is opened.
 * The list refreshes itself every 30 seconds and whenever the window regains focus.
 */
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../components/Icon'
import { useLoad } from '../lib/useLoad'
import { formatDate, formatTime } from '../lib/dates'
import { formatMoney } from '../lib/money'
import { formatQty } from '../lib/qty'
import { PAYMENT_STATUS } from '../lib/status'

const STATUS = PAYMENT_STATUS
const REFRESH_MS = 30_000

const productText = (p) => (p.measured ? `${p.name} (${formatQty(p.quantityMilli)} ${p.unit ?? ''})`.trim() : `${p.name} ×${formatQty(p.quantityMilli)}`)

export default function OutstandingPayments({ owner }) {
  const navigate = useNavigate()
  const data = useLoad(() => window.api.checkout.outstanding({}), [])
  const { reload } = data

  useEffect(() => {
    const t = setInterval(reload, REFRESH_MS)
    window.addEventListener('focus', reload)
    return () => (clearInterval(t), window.removeEventListener('focus', reload))
  }, [reload])

  const d = data.data
  if (!d && data.loading) return null
  if (data.error) return <div className="alert alert-error">Outstanding payments could not be loaded: {data.error}</div>
  if (!d) return null

  const collect = (b) =>
    navigate(b.customerId ? `/checkout?customer=${b.customerId}&bill=${b.id}` : `/checkout?walkin=1&bill=${b.id}`)
  const open = d.counts.open
  const unpaid = d.entries.filter((b) => b.status === 'unpaid').length
  const partial = open - unpaid

  return (
    <section className="card outstanding-card" aria-labelledby="outstanding-title">
      <div className="card-header">
        <Icon name="cash" />
        <h3 id="outstanding-title">Outstanding payments</h3>
        <div className="grow" />
        {open > 0 && (
          <span className="outstanding-counts">
            {unpaid > 0 && <span className="badge badge-danger">{unpaid} unpaid</span>}
            {partial > 0 && <span className="badge badge-warning">{partial} partially paid</span>}
          </span>
        )}
      </div>

      {open === 0 ? (
        <p className="muted outstanding-empty">Nothing outstanding — every bill is paid.</p>
      ) : (
        <>
          <div className="outstanding-total">
            {owner ? (
              <>
                <span className="outstanding-total-label">Total outstanding</span>
                <span className="outstanding-total-value">{formatMoney(d.totalDueMinor)}</span>
              </>
            ) : (
              <span className="outstanding-total-label">Waiting for payment</span>
            )}
            <span className="muted-text small">
              {open} bill{open === 1 ? '' : 's'} · {d.counts.customers} customer{d.counts.customers === 1 ? '' : 's'}
            </span>
          </div>
          <div className="table-wrap">
            <table className="table outstanding-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Visit date</th>
                  <th>Services &amp; products</th>
                  <th>Status</th>
                  {owner && <th className="num">Bill amount</th>}
                  {owner && <th className="num">Paid</th>}
                  {owner && <th className="num">Balance</th>}
                  <th aria-label="Action" />
                </tr>
              </thead>
              <tbody>
                {d.entries.map((b) => (
                  <tr key={b.id} data-bill={b.docNo}>
                    <td>
                      <div className="cell-strong">
                        {b.customerName ?? 'Walk-in customer'}
                        {b.customerDeleted && <span className="badge badge-neutral badge-gap">Deleted</span>}
                      </div>
                      <div className="cell-sub-muted">{b.phone ?? (b.customerId ? 'No phone' : 'Retail sale')}</div>
                    </td>
                    <td className="nowrap">
                      {formatDate(b.at)}
                      <div className="cell-sub-muted">{formatTime(b.at)} · <span className="mono">{b.docNo}</span></div>
                    </td>
                    <td className="outstanding-items">
                      {b.services.length > 0 && <div><span className="muted-text small">Services: </span>{b.services.join(', ')}</div>}
                      {b.products.length > 0 && <div><span className="muted-text small">Products: </span>{b.products.map(productText).join(', ')}</div>}
                      {!b.services.length && !b.products.length && <span className="muted-text">—</span>}
                    </td>
                    <td><span className={`badge ${STATUS[b.status][1]}`}>{STATUS[b.status][0]}</span></td>
                    {owner && <td className="num">{formatMoney(b.totalMinor)}</td>}
                    {owner && <td className="num">{b.paidMinor ? formatMoney(b.paidMinor) : '—'}</td>}
                    {owner && <td className="num cell-strong">{formatMoney(b.dueMinor)}</td>}
                    <td className="num">
                      <button className="btn btn-sm btn-primary nowrap" onClick={() => collect(b)} title="Collect payment for this bill">
                        <Icon name="cash" size={14} /> Collect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!owner && <div className="hint">Amounts are shown on the Collect Payment screen when you open a bill.</div>}
        </>
      )}
    </section>
  )
}
