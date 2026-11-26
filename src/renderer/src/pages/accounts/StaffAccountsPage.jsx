/** Staff & Accounts (Super Admin): employee profiles and login accounts, as two tabs. */
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import AccountsPage from './AccountsPage'
import StaffProfilesTab from './StaffProfilesTab'

export default function StaffAccountsPage() {
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState(params.get('tab') === 'accounts' ? 'accounts' : 'staff')
  const select = (t) => {
    setTab(t)
    setParams(t === 'accounts' ? { tab: 'accounts' } : {}, { replace: true })
  }
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Staff & Accounts</h1>
          <p className="muted">Employees are the people who work at the salon. Login accounts let some of them use this app — the two are kept separate.</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'staff'} className={`tab${tab === 'staff' ? ' active' : ''}`} onClick={() => select('staff')}>
          Employees
        </button>
        <button role="tab" aria-selected={tab === 'accounts'} className={`tab${tab === 'accounts' ? ' active' : ''}`} onClick={() => select('accounts')}>
          Login accounts
        </button>
      </div>
      {tab === 'staff' ? <StaffProfilesTab /> : <AccountsPage />}
    </div>
  )
}
