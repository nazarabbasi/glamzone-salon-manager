/** Owner: customers who still owe money, oldest first, with ageing. */
import { useNavigate } from 'react-router-dom'
import { useLoad } from '../../lib/useLoad'
import { formatDate } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { FinanceTabs } from './common'

export default function OutstandingPage() {
  const navigate = useNavigate()
  const data = useLoad(() => window.api.finance.outstanding({}), [])
  const t = data.data?.totals

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Finance</h1>
          <p className="muted">Unpaid and partly paid bills, grouped by customer. Click a row to collect payment.</p>
        </div>
      </div>
      <FinanceTabs />
      {data.error && <div className="alert alert-error">{data.error}</div>}
      <div className="stat-row">
        <div className="stat"><div className="stat-label">Total outstanding</div><div className="stat-value">{t ? formatMoney(t.dueMinor) : '—'}</div><div className="muted-text small">{t ? `${t.bills} bill${t.bills === 1 ? '' : 's'}` : ''}</div></div>
        <div className="stat"><div className="stat-label">Up to 7 days old</div><div className="stat-value stat-value-sm">{t ? formatMoney(t.d0_7) : '—'}</div></div>
        <div className="stat"><div className="stat-label">8 – 30 days</div><div className="stat-value stat-value-sm">{t ? formatMoney(t.d8_30) : '—'}</div></div>
        <div className={`stat${t?.d31 ? ' stat-warn' : ''}`}><div className="stat-label">Over 30 days</div><div className="stat-value stat-value-sm">{t ? formatMoney(t.d31) : '—'}</div></div>
      </div>
      <div className="table-wrap">
        <table className="table table-click">
          <thead><tr><th>Customer</th><th>Phone</th><th className="num">Bills</th><th>Oldest</th><th className="num">0–7 days</th><th className="num">8–30</th><th className="num">30+</th><th className="num">Due</th></tr></thead>
          <tbody>
            {!data.data && data.loading && <tr><td colSpan={8} className="table-empty">Loading…</td></tr>}
            {data.data?.customers.length === 0 && <tr><td colSpan={8} className="table-empty">Nothing outstanding. Every bill is paid.</td></tr>}
            {data.data?.customers.map((c) => (
              <tr key={c.customerId ?? 'walk-in'} onClick={() => navigate(c.customerId ? `/checkout?customer=${c.customerId}` : '/checkout?walkin=1')}>
                <td className="cell-strong">{c.customerName}{c.customerDeleted && <span className="badge badge-neutral badge-gap">Deleted</span>}</td>
                <td>{c.phone ?? '—'}</td>
                <td className="num">{c.billCount}</td>
                <td className="nowrap">{formatDate(c.oldestAt)}</td>
                <td className="num">{c.aging.d0_7 ? formatMoney(c.aging.d0_7) : '—'}</td>
                <td className="num">{c.aging.d8_30 ? formatMoney(c.aging.d8_30) : '—'}</td>
                <td className={`num${c.aging.d31 ? ' text-warning' : ''}`}>{c.aging.d31 ? formatMoney(c.aging.d31) : '—'}</td>
                <td className="num cell-strong">{formatMoney(c.dueMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
