/**
 * Dashboard: today's operational counters, the owner's money summary, outstanding payments with
 * one-click collection, stock that needs attention and the latest visits. (System details moved to
 * Settings → About this computer.)
 */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Icon from '../components/Icon'
import { AnimatedNumber } from '../components/Motion'
import VisitTable from './visits/VisitTable'
import VisitDetailModal from './visits/VisitDetailModal'
import { RegenerateRecoveryKeyModal } from '../layout/AppLayout'
import { useAuth } from '../context/AuthContext'
import { useLoad } from '../lib/useLoad'
import { todayRange } from '../lib/dates'
import { formatQty, qtyUnit } from '../lib/qty'
import { formatMoney } from '../lib/money'
import OutstandingPayments from './OutstandingPayments'
import MyDay from './MyDay'
import { useInventoryChanged } from '../lib/barcode'
import { useDataChanged } from '../lib/useDataChanged'

export default function Dashboard() {
  const { user, can, recoveryKeyMissing } = useAuth()
  const navigate = useNavigate()
  const [openVisit, setOpenVisit] = useState(null)
  const [makingKey, setMakingKey] = useState(false)

  const range = todayRange()
  const summary = useLoad(() => window.api.dashboard.summary({ dayStart: range.from, dayEnd: range.to }), [])
  const recent = useLoad(() => window.api.visits.list({ limit: 6 }), [])
  const lowStock = useLoad(
    () => (can('inventory.view') ? window.api.inventory.listProducts({ status: 'attention' }) : Promise.resolve([])),
    []
  )

  useInventoryChanged(lowStock.reload) // stock changed from the scan pop-up
  // The day's counters and recent visits follow new visits and payments live, like "My day".
  useDataChanged(['visits', 'bills', 'payments', 'customers'], () => (summary.reload(), recent.reload()))

  const fin = useLoad(() => (can('finance.view') ? window.api.finance.dashboard({}) : Promise.resolve(null)), [])


  const s = summary.data
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>{greeting}, {user.displayName.split(' ')[0]}</h1>
          <p className="muted">Here is what is happening at the salon today.</p>
        </div>
        <div className="row-gap">
          {can('inventory.receive') && (
            <button className="btn" onClick={() => navigate('/inventory/receive')}>
              <Icon name="truck" /> Receive stock
            </button>
          )}
          {can('visits.create') && (
            <button className="btn btn-primary" onClick={() => navigate('/visits/new')}>
              <Icon name="plus" /> New visit
            </button>
          )}
        </div>
      </div>

      {recoveryKeyMissing && (
        <div className="alert alert-warning alert-row">
          <span><strong>No recovery key is set for the owner account.</strong> Without it, a forgotten owner password cannot be reset.</span>
          <button className="btn btn-sm" onClick={() => setMakingKey(true)}>Create recovery key</button>
        </div>
      )}

      <div className="stat-row">
        <Stat label="Visits today" value={s?.visitsToday} icon="visit" />
        <Stat label="Services performed today" value={s?.servicesToday} icon="scissors" />
        <Stat label="Customers" value={s?.customers} icon="users" />
        <Stat label="Active staff" value={s?.activeStaff} icon="badge" />
      </div>

      {fin.data && (
        <div className="stat-row">
          <MoneyStat icon="chart" label="Revenue today" value={fin.data.today.revenueMinor} sub={`${fin.data.today.billCount} bill${fin.data.today.billCount === 1 ? '' : 's'}`} />
          <MoneyStat icon="cash" label="Received today" value={fin.data.today.collectedMinor} sub="cash + card + online" />
          <MoneyStat icon="receipt" label="Expenses this month" value={fin.data.month.expensesMinor} sub="all categories" />
          <MoneyStat icon="wallet" label="Net profit this month" value={fin.data.month.netProfitMinor} sub={fin.data.month.provisional ? 'provisional — some costs missing' : 'after expenses'} to="/finance" />
        </div>
      )}

      <MyDay onOpenVisit={async (v) => setOpenVisit(await window.api.visits.get({ id: v.id }).catch(() => null))} />

      {can('payments.record') && <OutstandingPayments owner={can('finance.view')} />}

      {can('inventory.view') && lowStock.data?.length > 0 && (
        <section className="card low-stock-card">
          <div className="card-header warn">
            <Icon name="alertTriangle" />
            <h3>Stock needs attention</h3>
            <div className="grow" />
            <Link to="/inventory" className="link small">Open inventory</Link>
          </div>
          <ul className="low-list">
            {lowStock.data.slice(0, 6).map((p) => (
              <li key={p.id}>
                <Link to={`/inventory/${p.id}`} className="link">{p.name}</Link>
                <span className={`badge ${p.status === 'out' ? 'badge-danger' : 'badge-warning'}`}>
                  {p.status === 'out' ? 'Out of stock' : `${qtyUnit(p.stockMilli, p)} ${p.trackingType === 'container' ? 'usable' : 'left'}`}
                </span>
              </li>
            ))}
            {lowStock.data.length > 6 && <li className="muted-text">and {lowStock.data.length - 6} more…</li>}
          </ul>
        </section>
      )}

      <div className="section-head">
        <h2 className="section-title">Recent visits</h2>
        <Link to="/visits" className="link">View all</Link>
      </div>
      <VisitTable
        rows={recent.data?.rows}
        loading={recent.loading}
        onOpen={async (v) => setOpenVisit(await window.api.visits.get({ id: v.id }).catch(() => v))}
        emptyText="No visits yet. Register the first one with “New visit”."
      />


      {openVisit && <VisitDetailModal visit={openVisit} onClose={() => setOpenVisit(null)} onChanged={() => (recent.reload(), summary.reload())} />}
      {makingKey && <RegenerateRecoveryKeyModal onClose={() => setMakingKey(false)} />}
    </div>
  )
}

function Stat({ label, value, icon }) {
  return (
    <div className="stat stat-icon">
      <div className="stat-ico"><Icon name={icon} size={18} /></div>
      <div>
        <div className="stat-label">{label}</div>
        <div className="stat-value">{value === null || value === undefined ? '–' : <AnimatedNumber value={value} />}</div>
      </div>
    </div>
  )
}

function MoneyStat({ icon, label, value, sub, to }) {
  const body = (
    <>
      <div className="stat-ico"><Icon name={icon} size={18} /></div>
      <div className="grow">
        <div className="stat-label">{label}</div>
        <div className={`stat-value stat-value-sm${value < 0 ? ' text-danger' : ''}`}><AnimatedNumber value={value} format={formatMoney} /></div>
        <div className="stat-foot">{sub}</div>
      </div>
    </>
  )
  return to ? <Link to={to} className="stat stat-icon stat-btn">{body}</Link> : <div className="stat stat-icon">{body}</div>
}
