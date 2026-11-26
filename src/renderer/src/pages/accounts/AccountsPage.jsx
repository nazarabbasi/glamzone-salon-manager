/**
 * Staff & Accounts — login account management for the Super Admin.
 * (Staff profile management is added in Phase 4.)
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { formatRelative, ROLE_LABELS } from '../../lib/format'
import AccountFormModal from './AccountFormModal'
import ResetPasswordModal from './ResetPasswordModal'
import ConfirmModal from '../../components/ConfirmModal'
import Modal from '../../components/Modal'
import TemporaryPasswordPanel from '../../components/TemporaryPasswordPanel'

export default function AccountsPage() {
  const toast = useToast()
  const { user: me, handleAuthError } = useAuth()
  const [accounts, setAccounts] = useState(null)
  const [staff, setStaff] = useState([])
  const [loadError, setLoadError] = useState(null)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState(null) // { type, account? }

  const load = useCallback(async () => {
    try {
      const [list, staffList] = await Promise.all([window.api.users.list(), window.api.users.staffOptions()])
      setAccounts(list)
      setStaff(staffList)
      setLoadError(null)
    } catch (err) {
      if (!handleAuthError(err)) setLoadError(err.message)
    }
  }, [handleAuthError])

  useEffect(() => {
    load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!accounts) return []
    if (!q) return accounts
    return accounts.filter((a) =>
      [a.displayName, a.username, a.staffName].some((v) => v?.toLowerCase().includes(q))
    )
  }, [accounts, query])

  /** Run an action, show feedback, reload the list. */
  async function run(action, successMessage) {
    try {
      await action()
      toast.success(successMessage)
      setDialog(null)
      await load()
    } catch (err) {
      if (!handleAuthError(err)) toast.error(err.message)
      throw err
    }
  }

  const close = () => setDialog(null)
  const adminCount = accounts?.filter((a) => a.role === 'admin').length ?? 0
  const activeAdmins = accounts?.filter((a) => a.role === 'admin' && a.isActive).length ?? 0

  return (
    <div>
      <div className="tab-toolbar">
        <p className="muted">Login accounts for salon staff. Admin accounts never see financial data.</p>
        <button className="btn btn-primary" onClick={() => setDialog({ type: 'create' })}>
          <Icon name="plus" /> New Admin account
        </button>
      </div>

      <div className="stat-row">
        <div className="stat">
          <div className="stat-label">Admin accounts</div>
          <div className="stat-value">{accounts ? adminCount : '–'}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Active</div>
          <div className="stat-value">{accounts ? activeAdmins : '–'}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Locked</div>
          <div className="stat-value">{accounts ? accounts.filter((a) => a.isLocked).length : '–'}</div>
        </div>
      </div>

      {loadError && <div className="alert alert-error">{loadError}</div>}

      <div className="toolbar">
        <input
          className="input search"
          placeholder="Search by name, username or staff profile…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Username</th>
              <th>Role</th>
              <th>Staff profile</th>
              <th>Status</th>
              <th>Last sign-in</th>
              <th className="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {accounts === null && !loadError && (
              <tr>
                <td colSpan={7} className="table-empty">Loading accounts…</td>
              </tr>
            )}
            {accounts && filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="table-empty">
                  {query ? 'No accounts match your search.' : 'No accounts yet.'}
                </td>
              </tr>
            )}
            {filtered.map((a) => {
              const isOwner = a.role === 'super_admin'
              return (
                <tr key={a.id}>
                  <td>
                    <div className="cell-strong">{a.displayName}</div>
                    {a.id === me.id && <div className="cell-sub">You</div>}
                  </td>
                  <td className="mono">{a.username}</td>
                  <td>
                    <span className={`badge ${isOwner ? 'badge-accent' : 'badge-neutral'}`}>{ROLE_LABELS[a.role]}</span>
                  </td>
                  <td>{a.staffName ?? <span className="muted-text">—</span>}</td>
                  <td>
                    <StatusBadges account={a} />
                  </td>
                  <td className="muted-text">{formatRelative(a.lastLoginAt)}</td>
                  <td className="col-actions">
                    {isOwner ? (
                      <span className="muted-text small">Change your password from the menu at top right</span>
                    ) : (
                      <div className="row-actions">
                        <button className="btn btn-sm" onClick={() => setDialog({ type: 'edit', account: a })}>Edit</button>
                        <button className="btn btn-sm" onClick={() => setDialog({ type: 'reset', account: a })}>Reset password</button>
                        {a.isLocked && (
                          <button
                            className="btn btn-sm"
                            onClick={() => run(() => window.api.users.unlock({ id: a.id }), `${a.displayName} has been unlocked.`).catch(() => {})}
                          >
                            Unlock
                          </button>
                        )}
                        {a.isActive ? (
                          <button className="btn btn-sm btn-danger" onClick={() => setDialog({ type: 'deactivate', account: a })}>Disable</button>
                        ) : (
                          <button
                            className="btn btn-sm"
                            onClick={() =>
                              run(() => window.api.users.setActive({ id: a.id, active: true }), `${a.displayName} can sign in again.`).catch(() => {})
                            }
                          >
                            Enable
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {dialog?.type === 'create' && (
        <AccountFormModal
          staff={staff}
          onClose={close}
          onSubmit={async (data) => {
            try {
              const created = await window.api.users.create(data)
              setDialog({ type: 'created', account: created, password: created.temporaryPassword })
              await load()
            } catch (err) {
              if (!handleAuthError(err)) throw err
            }
          }}
        />
      )}
      {dialog?.type === 'created' && (
        <Modal title={`Account “${dialog.account.username}” created`} onClose={() => {}} busy width={500}>
          <TemporaryPasswordPanel username={dialog.account.username} password={dialog.password} onDone={close} />
        </Modal>
      )}
      {dialog?.type === 'edit' && (
        <AccountFormModal
          account={dialog.account}
          staff={staff}
          onClose={close}
          onSubmit={(data) => run(() => window.api.users.update({ id: dialog.account.id, ...data }), 'Account updated.')}
        />
      )}
      {dialog?.type === 'reset' && (
        <ResetPasswordModal
          account={dialog.account}
          onClose={close}
          onReset={async () => {
            const res = await window.api.users.resetPassword({ id: dialog.account.id })
            load()
            return res
          }}
        />
      )}
      {dialog?.type === 'deactivate' && (
        <ConfirmModal
          title={`Disable ${dialog.account.displayName}?`}
          message="They will be signed out immediately and cannot sign in until you enable the account again. Their history is kept."
          confirmLabel="Disable account"
          danger
          onClose={close}
          onConfirm={() =>
            run(() => window.api.users.setActive({ id: dialog.account.id, active: false }), `${dialog.account.displayName} has been disabled.`)
          }
        />
      )}
    </div>
  )
}

function StatusBadges({ account: a }) {
  return (
    <div className="badge-group">
      {a.isActive ? <span className="badge badge-success">Active</span> : <span className="badge badge-danger">Disabled</span>}
      {a.isLocked && <span className="badge badge-warning">Locked</span>}
      {a.mustChangePassword && a.isActive && <span className="badge badge-neutral">Temporary password</span>}
      {a.role === 'admin' && (a.discountsDisabled ? <span className="badge badge-neutral">No discounts</span> : a.effectiveDiscountPercent && <span className="badge badge-accent">Discounts up to {a.effectiveDiscountPercent}%</span>)}
    </div>
  )
}
