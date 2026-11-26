/**
 * Dashboard "My day": the signed-in person's OWN collections today (cash / card / online) and the
 * visits they recorded today. Figures come from dashboard:myDay (actual payment transactions, valid
 * only, credited to whoever collected the money). Refreshes itself when a payment, bill or visit
 * changes anywhere in Glamzone (data-changed signal; no polling, no restart).
 */
import { useState } from 'react'
import Icon from '../components/Icon'
import { AnimatedNumber } from '../components/Motion'
import { useLoad } from '../lib/useLoad'
import { formatMoney } from '../lib/money'
import { formatTime } from '../lib/dates'
import { useDataChanged } from '../lib/useDataChanged'

const LIVE_DOMAINS = ['payments', 'bills', 'visits']
const PAY_LABEL = { paid: 'Paid', partial: 'Part paid', unpaid: 'Awaiting payment' }
const PAY_BADGE = { paid: 'badge-success', partial: 'badge-warning', unpaid: 'badge-neutral' }

export default function MyDay({ onOpenVisit }) {
  const day = useLoad(() => window.api.dashboard.myDay({}), [])
  const [showAll, setShowAll] = useState(false)

  // Live: refresh shortly after a payment, bill or visit changes (debounced; no polling).
  useDataChanged(LIVE_DOMAINS, day.reload)

  const d = day.data
  const c = d?.collections
  const visits = d?.visits ?? []
  const shown = showAll ? visits : visits.slice(0, 5)
  const share = (v) => (c?.totalMinor ? Math.round((v / c.totalMinor) * 100) : 0)

  return (
    <section className="myday" aria-labelledby="myday-title">
      <div className="section-head">
        <h2 className="section-title" id="myday-title">My day</h2>
        <span className="muted small">Only what you collected and recorded today</span>
      </div>

      {c && (
        <div className="myday-cards">
          <div className="myday-card myday-total">
            <div className="myday-card-top">
              <span className="myday-ico"><Icon name="wallet" size={18} /></span>
              <span className="myday-label">Collected by you today</span>
            </div>
            <div className="myday-amount" aria-live="polite"><AnimatedNumber value={c.totalMinor} format={formatMoney} /></div>
            <div className="myday-foot">{c.receiptCount} payment{c.receiptCount === 1 ? '' : 's'} recorded</div>
            {c.totalMinor > 0 && (
              <div className="myday-split" aria-hidden="true">
                <span className="m-cash" style={{ flexGrow: c.cashMinor }} />
                <span className="m-card" style={{ flexGrow: c.cardMinor }} />
                <span className="m-online" style={{ flexGrow: c.onlineMinor }} />
              </div>
            )}
          </div>
          <MethodCard tone="cash" icon="cash" label="Cash" value={c.cashMinor} pct={share(c.cashMinor)} />
          <MethodCard tone="cardpay" icon="receipt" label="Card" value={c.cardMinor} pct={share(c.cardMinor)} />
          <MethodCard tone="online" icon="phone" label="Online" value={c.onlineMinor} pct={share(c.onlineMinor)} />
        </div>
      )}

      <div className="card myday-visits">
        <div className="card-header">
          <Icon name="visit" />
          <h3>Visits you recorded today</h3>
          <span className="badge badge-accent">{visits.length}</span>
        </div>
        {day.loading && !d ? (
          <p className="muted small myday-empty">Loading…</p>
        ) : visits.length === 0 ? (
          <p className="muted small myday-empty">No visits recorded by you yet today.</p>
        ) : (
          <ul className="myday-list">
            {shown.map((v) => (
              <li key={v.id}>
                <button type="button" className="myday-row" onClick={() => onOpenVisit?.(v)}>
                  <span className="myday-time">{formatTime(v.visitAt)}</span>
                  <span className="myday-who">
                    <strong>{v.customerName}</strong>
                    <span className="muted small">{v.services.join(', ')}</span>
                  </span>
                  <span className="myday-status">
                    {v.status === 'cancelled' ? (
                      <span className="badge badge-danger">Cancelled</span>
                    ) : (
                      <>
                        <span className="badge badge-success">Completed</span>
                        {v.paymentStatus && <span className={`badge ${PAY_BADGE[v.paymentStatus]}`}>{PAY_LABEL[v.paymentStatus]}</span>}
                      </>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {visits.length > 5 && (
          <button type="button" className="link small myday-more" onClick={() => setShowAll((s) => !s)}>
            {showAll ? 'Show fewer' : `Show all ${visits.length}`}
          </button>
        )}
      </div>
    </section>
  )
}

function MethodCard({ tone, icon, label, value, pct }) {
  return (
    <div className={`myday-card myday-${tone}`}>
      <div className="myday-card-top">
        <span className="myday-ico"><Icon name={icon} size={16} /></span>
        <span className="myday-label">{label}</span>
      </div>
      <div className="myday-amount myday-amount-sm"><AnimatedNumber value={value} format={formatMoney} /></div>
      <div className="myday-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      <div className="myday-foot">{pct}% of your total</div>
    </div>
  )
}
