/**
 * Owner: financial reports for a period (Pakistan dates, weeks Monday–Sunday).
 * Revenue and profit by bill date; money received by payment date; inventory costs at
 * weighted average cost. Each section can be saved as CSV (Windows save dialog).
 */
import { useState } from 'react'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatMoney } from '../../lib/money'
import { formatQty } from '../../lib/qty'
import { bucketLabel, formatPkDate } from '../../lib/periods'
import Icon from '../../components/Icon'
import { FinanceTabs, PeriodPicker, initialPeriod } from './common'
import { Link } from 'react-router-dom'

export default function ReportsPage() {
  const [period, setPeriod] = useState(initialPeriod('thisMonth'))
  const [grain, setGrain] = useState('')
  const report = useLoad(() => window.api.reports.financial({ from: period.from, to: period.to, grain: grain || undefined }), [period.from, period.to, grain])
  const r = report.data
  const s = r?.summary

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Finance</h1>
          <p className="muted">Revenue and profit by bill date · money received by payment date · Pakistan time.</p>
        </div>
      </div>
      <FinanceTabs />
      <div className="filters">
        <PeriodPicker value={period} onChange={setPeriod} />
        <select className="select" aria-label="Group by" value={grain} onChange={(e) => setGrain(e.target.value)}>
          <option value="">Automatic grouping</option>
          <option value="day">By day</option>
          <option value="week">By week (Mon–Sun)</option>
          <option value="month">By month</option>
        </select>
        {r && <span className="muted-text small">{formatPkDate(r.period.from)} – {formatPkDate(r.period.to)}</span>}
      </div>
      {report.error && <div className="alert alert-error">{report.error}</div>}
      {r?.provisional && (
        <div className="alert alert-warning alert-row">
          <span>
            <strong>Provisional figures.</strong> {r.uncostedReceiptLines} stock receipt line{r.uncostedReceiptLines === 1 ? ' has' : 's have'} no purchase cost yet,
            so cost of goods sold and profit are estimates until the costs are entered.
          </span>
          <Link to="/inventory/receipts" className="btn btn-sm">Enter costs</Link>
        </div>
      )}
      {!r && report.loading && <p className="muted">Loading…</p>}

      {r && (
        <>
          <div className="stat-row">
            <Kpi label="Revenue" value={s.revenueMinor} sub={`${s.billCount} bill${s.billCount === 1 ? '' : 's'} · after discounts, excl. tax`} />
            <Kpi label="Gross profit" value={s.grossProfitMinor} sub={s.revenueMinor ? `${Math.round((s.grossProfitMinor / s.revenueMinor) * 100)}% of revenue` : ' '} />
            <Kpi label="Net profit" value={s.netProfitMinor} sub="after expenses and stock losses" />
            <Kpi label="Money received" value={s.collectedMinor} sub="cash + card + online" />
          </div>

          <div className="report-grid">
            <ReportCard title="Profit and loss" section="summary" period={period} grain={grain}>
              <table className="table table-compact pl-table">
                <tbody>
                  <tr><td>Service revenue</td><td className="num">{formatMoney(s.serviceRevenueMinor)}</td></tr>
                  <tr><td>Retail revenue</td><td className="num">{formatMoney(s.retailRevenueMinor)}</td></tr>
                  <tr className="muted-row"><td>Discounts given (already deducted)</td><td className="num">{formatMoney(s.discountsMinor)}</td></tr>
                  <tr className="pl-sum"><td>Revenue</td><td className="num">{formatMoney(s.revenueMinor)}</td></tr>
                  <tr><td>Cost of goods sold (retail)</td><td className="num">{neg(s.cogsMinor)}</td></tr>
                  <tr><td>Cost of service supplies</td><td className="num">{neg(s.suppliesMinor)}</td></tr>
                  <tr className="pl-sum"><td>Gross profit</td><td className="num">{formatMoney(s.grossProfitMinor)}</td></tr>
                  <tr><td>Operating expenses</td><td className="num">{neg(s.expensesMinor)}</td></tr>
                  <tr><td>Inventory losses (damaged, expired, lost)</td><td className="num">{neg(s.lossesMinor)}</td></tr>
                  <tr className="pl-total"><td>Net profit</td><td className={`num${s.netProfitMinor < 0 ? ' text-danger' : ''}`}>{formatMoney(s.netProfitMinor)}</td></tr>
                  <tr className="muted-row"><td>Tax collected (owed, not revenue)</td><td className="num">{formatMoney(s.taxMinor)}</td></tr>
                </tbody>
              </table>
            </ReportCard>

            <ReportCard title="Money received" section="collections" period={period} grain={grain}>
              <div className="method-row">
                {[['cash', 'Cash'], ['card', 'Card'], ['online', 'Online']].map(([k, l]) => (
                  <div key={k} className="method-cell"><div className="stat-label">{l}</div><div className="cell-strong">{formatMoney(r.collections.byMethod[k])}</div></div>
                ))}
              </div>
              <p className="muted-text small">
                {r.collections.receiptCount} collection{r.collections.receiptCount === 1 ? '' : 's'}
                {r.collections.voidedCount ? ` · ${r.collections.voidedCount} voided (excluded)` : ''}
                {r.collections.changeGivenMinor ? ` · ${formatMoney(r.collections.changeGivenMinor)} change given` : ''}
              </p>
              <h4 className="mini-title">Expenses by category</h4>
              {r.expenses.byCategory.length === 0 ? <p className="muted-text small">No expenses in this period.</p> : (
                <table className="table table-compact"><tbody>
                  {r.expenses.byCategory.map((e) => <tr key={e.name}><td>{e.name}</td><td className="num">{formatMoney(e.amountMinor)}</td></tr>)}
                  <tr className="pl-sum"><td>Total</td><td className="num">{formatMoney(r.expenses.totalMinor)}</td></tr>
                </tbody></table>
              )}
            </ReportCard>
          </div>

          <ReportCard title="Revenue over time" section="series" period={period} grain={grain}>
            <RevenueChart series={r.series} grain={r.period.grain} />
            <div className="table-wrap">
              <table className="table table-compact">
                <thead><tr><th>Period</th><th className="num">Revenue</th><th className="num">Money received</th><th className="num">Expenses</th><th className="num">Stock costs</th><th className="num">Net profit</th></tr></thead>
                <tbody>
                  {r.series.map((x) => (
                    <tr key={x.key}>
                      <td>{bucketLabel(x.key, r.period.grain)}</td>
                      <td className="num">{formatMoney(x.revenueMinor)}</td>
                      <td className="num">{formatMoney(x.collectedMinor)}</td>
                      <td className="num">{formatMoney(x.expensesMinor)}</td>
                      <td className="num">{formatMoney(x.costsMinor)}</td>
                      <td className={`num${x.netProfitMinor < 0 ? ' text-danger' : ''}`}>{formatMoney(x.netProfitMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ReportCard>

          <div className="report-grid">
            <ReportCard title="Services" section="services" period={period} grain={grain}>
              <SimpleTable rows={r.services} empty="No services in this period." cols={[
                ['Service', (x) => <>{x.serviceName} <span className="muted-text small">{x.categoryName}</span></>],
                ['Count', (x) => x.count, 'num'],
                ['Revenue', (x) => formatMoney(x.revenueMinor), 'num']
              ]} />
            </ReportCard>
            <ReportCard title="Staff performance" section="staff" period={period} grain={grain}>
              <SimpleTable rows={r.staff} empty="No services in this period." cols={[
                ['Staff member', (x) => x.staffName],
                ['Services', (x) => x.services, 'num'],
                ['Customers', (x) => x.customers, 'num'],
                ['Service revenue', (x) => formatMoney(x.revenueMinor), 'num']
              ]} />
              <p className="muted-text small">Bill discounts are shared across a bill’s services in proportion to their prices.</p>
            </ReportCard>
          </div>

          <ReportCard title="Retail sales" section="retail" period={period} grain={grain}>
            <SimpleTable rows={r.retail} empty="No retail sales in this period." cols={[
              ['Product', (x) => x.productName],
              ['Quantity', (x) => `${formatQty(x.quantityMilli)} ${x.unit ?? ''}`, 'num'],
              ['Revenue', (x) => formatMoney(x.revenueMinor), 'num'],
              ['Cost (avg)', (x) => formatMoney(x.cogsMinor), 'num'],
              ['Margin', (x) => formatMoney(x.marginMinor), 'num']
            ]} />
          </ReportCard>

          <ReportCard title="Inventory costs" section="inventory" period={period} grain={grain}>
            <table className="table table-compact pl-table">
              <tbody>
                <tr><td>Stock purchased (cash spent — not a profit item){r.inventory.purchasesUncostedLines ? <span className="badge badge-warning badge-gap">{r.inventory.purchasesUncostedLines} without cost</span> : null}</td><td className="num">{formatMoney(r.inventory.purchasesMinor)}</td></tr>
                <tr><td>Cost of goods sold (retail)</td><td className="num">{formatMoney(r.inventory.retailCogsMinor)}</td></tr>
                <tr><td>Cost of service supplies (products used in the salon)</td><td className="num">{formatMoney(r.inventory.suppliesMinor)}</td></tr>
                <tr><td>Inventory losses</td><td className="num">{formatMoney(r.inventory.lossesMinor)}</td></tr>
                {r.inventory.lossesByReason.map((l) => <tr key={l.code} className="muted-row"><td className="indent">{l.label}</td><td className="num">{formatMoney(l.amountMinor)}</td></tr>)}
                {r.inventory.supplierReturnsMinor > 0 && <tr><td>Returned to suppliers (at cost, no profit effect)</td><td className="num">{formatMoney(r.inventory.supplierReturnsMinor)}</td></tr>}
                <tr className="pl-sum"><td>Current stock value (weighted average cost){r.inventory.stockValueProvisional ? ' — provisional' : ''}</td><td className="num">{formatMoney(r.inventory.stockValueMinor)}</td></tr>
              </tbody>
            </table>
            {r.inventory.suppliesByProduct.length > 0 && (
              <>
                <h4 className="mini-title">Supplies used, by product</h4>
                <SimpleTable rows={r.inventory.suppliesByProduct} cols={[['Product', (x) => x.productName], ['Cost', (x) => formatMoney(x.amountMinor), 'num']]} />
              </>
            )}
          </ReportCard>
        </>
      )}
    </div>
  )
}

function Kpi({ label, value, sub }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value${value < 0 ? ' text-danger' : ''}`}>{formatMoney(value)}</div>
      <div className="muted-text small">{sub}</div>
    </div>
  )
}

function ReportCard({ title, section, period, grain, children }) {
  const { handleAuthError } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function exportCsv() {
    setBusy(true)
    try {
      const res = await window.api.reports.exportCsv({ from: period.from, to: period.to, grain: grain || undefined, section })
      if (res.saved) toast.success(`Saved ${res.fileName}.`)
    } catch (err) {
      if (!handleAuthError(err)) toast.error(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card report-card">
      <div className="card-header">
        <h3>{title}</h3>
        <div className="grow" />
        <button className="btn btn-sm" onClick={exportCsv} disabled={busy} title="Save as CSV (opens in Excel)"><Icon name="download" size={14} /> CSV</button>
      </div>
      {children}
    </section>
  )
}

function SimpleTable({ rows, cols, empty = 'Nothing to show.' }) {
  if (!rows.length) return <p className="muted-text small">{empty}</p>
  return (
    <div className="table-wrap">
      <table className="table table-compact">
        <thead><tr>{cols.map(([h, , c]) => <th key={h} className={c}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((x, i) => <tr key={i}>{cols.map(([h, f, c]) => <td key={h} className={c}>{f(x)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

/** Single-series bar chart of revenue per period; hover shows the exact value. */
function RevenueChart({ series, grain }) {
  const [hover, setHover] = useState(null)
  const max = Math.max(...series.map((x) => x.revenueMinor), 0)
  if (!series.length || max === 0) return <p className="muted-text small">No revenue in this period.</p>
  const W = 720
  const H = 180
  const n = series.length
  const slot = W / n
  const bw = Math.max(Math.min(slot - 2, 36), 2)
  const label = (i) => n <= 12 || i % Math.ceil(n / 12) === 0
  const h = hover !== null ? series[hover] : null
  return (
    <div className="chart" onMouseLeave={() => setHover(null)}>
      <div className="chart-tip" aria-live="polite">
        {h ? <><strong>{bucketLabel(h.key, grain)}</strong> · {formatMoney(h.revenueMinor)}</> : <span className="muted-text">Highest: {formatMoney(max)}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H + 22}`} className="chart-svg" role="img" aria-label="Revenue per period">
        <line x1="0" x2={W} y1={H} y2={H} className="chart-axis" />
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} className="chart-grid" />
        {series.map((x, i) => {
          const bh = Math.max((x.revenueMinor / max) * (H - 8), x.revenueMinor > 0 ? 2 : 0)
          const cx = i * slot + slot / 2
          return (
            <g key={x.key} onMouseEnter={() => setHover(i)}>
              <rect x={i * slot} y="0" width={slot} height={H} fill="transparent" />
              {bh > 0 && <path className={`chart-bar${hover === i ? ' on' : ''}`} d={barPath(cx - bw / 2, H - bh, bw, bh, Math.min(4, bw / 2, bh))} />}
              {label(i) && <text x={cx} y={H + 15} className="chart-label" textAnchor="middle">{bucketLabel(x.key, grain).replace('Week of ', '')}</text>}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** Bar with rounded top corners, square at the baseline. */
function barPath(x, y, w, h, r) {
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
}

/** A deduction shown with a minus sign (zero shown plainly). */
const neg = (minor) => (minor ? `−${formatMoney(minor)}` : formatMoney(0))
