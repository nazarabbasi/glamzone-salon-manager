/** Shared pieces of the owner's finance screens. */
import { NavLink } from 'react-router-dom'
import { PERIODS, periodRange } from '../../lib/periods'

export function FinanceTabs() {
  const tab = ({ isActive }) => `tab${isActive ? ' active' : ''}`
  return (
    <div className="tabs">
      <NavLink to="/finance" end className={tab}>Reports</NavLink>
      <NavLink to="/finance/payments" className={tab}>Payments</NavLink>
      <NavLink to="/finance/outstanding" className={tab}>Outstanding</NavLink>
    </div>
  )
}

/** Period selector (Pakistan dates). value = { key, from, to } */
export function PeriodPicker({ value, onChange, allowAll = false }) {
  const set = (key, custom = {}) => {
    if (key === 'all') return onChange({ key, from: undefined, to: undefined })
    const [from, to] = periodRange(key, custom)
    onChange({ key, from, to })
  }
  return (
    <>
      <select className="select" aria-label="Period" value={value.key} onChange={(e) => set(e.target.value, { from: value.from, to: value.to })}>
        {Object.entries(PERIODS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
        {allowAll && <option value="all">All time</option>}
      </select>
      {value.key === 'custom' && (
        <>
          <input type="date" className="input input-date" aria-label="From" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
          <span className="muted-text">to</span>
          <input type="date" className="input input-date" aria-label="To" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
        </>
      )}
    </>
  )
}

export const initialPeriod = (key = 'thisMonth') => {
  const [from, to] = periodRange(key)
  return { key, from, to }
}
