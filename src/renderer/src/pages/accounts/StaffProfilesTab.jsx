/**
 * Employees (Super Admin): profiles with job role, assigned services, masked CNIC and optional
 * login. Profiles are never deleted — deactivated employees keep their history.
 */
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import EmployeeFormModal from './EmployeeFormModal'
import EmployeeDetailModal from './EmployeeDetailModal'
import JobRolesModal from './JobRolesModal'
import CnicSecurityPanel from './CnicSecurityPanel'

export default function StaffProfilesTab() {
  const toast = useToast()
  const { refreshCnicKeyState } = useAuth()
  const [params] = useSearchParams()
  const [showInactive, setShowInactive] = useState(true)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState(null) // null | {} | employee
  const [viewing, setViewing] = useState(null) // employee id
  const [roles, setRoles] = useState(false)
  const [deactivating, setDeactivating] = useState(null)
  const staff = useLoad(() => window.api.staff.list({ includeInactive: showInactive }), [showInactive])
  const cnic = useLoad(() => window.api.staff.cnicStatus({}), [])
  const services = useLoad(() => window.api.catalog.listServices({ includeInactive: true }), [])
  const serviceName = (id) => services.data?.find((s) => s.id === id)?.name

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (staff.data ?? []).filter((s) => !q || [s.fullName, s.jobRole, s.phone, s.linkedUsername].some((v) => v?.toLowerCase().includes(q)))
  }, [staff.data, query])

  const reloadAll = () => {
    staff.reload()
    cnic.reload()
    refreshCnicKeyState()
  }

  async function reactivate(s) {
    try {
      await window.api.staff.setActive({ id: s.id, active: true })
      toast.success(
        s.linkedLogin && !s.linkedLogin.isActive
          ? `${s.fullName} is active again. Their login (${s.linkedLogin.username}) stays disabled until you enable it under Login accounts.`
          : `${s.fullName} is active again.`
      )
      staff.reload()
    } catch (err) {
      toast.error(err.message)
    }
  }

  return (
    <div>
      <CnicSecurityPanel status={cnic.data} onChanged={reloadAll} startUnlocking={params.get('cnic') === 'unlock'} />

      <div className="tab-toolbar">
        <div className="row-gap">
          <input className="input search" placeholder="Search by name, job role, mobile or login…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label className="checkbox inline">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            <span>Show inactive</span>
          </label>
        </div>
        <div className="row-gap">
          <button className="btn" onClick={() => setRoles(true)}>Job roles</button>
          <button className="btn btn-primary" onClick={() => setEditing({})}>
            <Icon name="plus" /> Add employee
          </button>
        </div>
      </div>

      {staff.error && <div className="alert alert-error">{staff.error}</div>}
      <div className="table-wrap">
        <table className="table employees-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Services</th>
              <th>Mobile</th>
              <th>CNIC</th>
              <th>Login</th>
              <th>Status</th>
              <th className="col-actions" />
            </tr>
          </thead>
          <tbody>
            {!staff.data && <tr><td colSpan={7} className="table-empty">Loading…</td></tr>}
            {staff.data?.length === 0 && (
              <tr><td colSpan={7} className="table-empty">No employees yet. Add the people who perform services.</td></tr>
            )}
            {staff.data?.length > 0 && rows.length === 0 && <tr><td colSpan={7} className="table-empty">No employees match your search.</td></tr>}
            {rows.map((s) => (
              <tr key={s.id} className={s.isActive ? '' : 'row-muted'}>
                <td>
                  <button className="link-button cell-strong" onClick={() => setViewing(s.id)}>{s.fullName}</button>
                  <div className="cell-sub">{s.jobRole ?? <span className="text-warning">Job role missing</span>}</div>
                </td>
                <td>
                  {s.serviceIds.length === 0 ? (
                    <span className="badge badge-warning">None</span>
                  ) : (
                    <span title={s.serviceIds.map(serviceName).filter(Boolean).join(', ')}>
                      {s.serviceIds.length} service{s.serviceIds.length === 1 ? '' : 's'}
                      <span className="cell-sub-muted"> {s.serviceIds.slice(0, 2).map(serviceName).filter(Boolean).join(', ')}{s.serviceIds.length > 2 ? '…' : ''}</span>
                    </span>
                  )}
                </td>
                <td>{s.phone ?? <span className="muted-text">—</span>}</td>
                <td>
                  {s.cnicMissing ? (
                    <span className="badge badge-warning">CNIC missing</span>
                  ) : (
                    <>
                      <span className="mono">{s.cnicMasked}</span>
                      {s.cnicLocked && <span className="badge badge-warning badge-inline" title="Recorded under a CNIC key that is locked on this computer">Locked</span>}
                    </>
                  )}
                </td>
                <td>
                  {s.linkedLogin ? (
                    <>
                      <span className="mono">{s.linkedLogin.username}</span>
                      {!s.linkedLogin.isActive && <span className="badge badge-danger badge-inline">Disabled</span>}
                    </>
                  ) : (
                    <span className="muted-text">No login</span>
                  )}
                </td>
                <td>{s.isActive ? <span className="badge badge-success">Active</span> : <span className="badge badge-neutral">Inactive</span>}</td>
                <td className="col-actions">
                  <div className="row-actions">
                    <button className="btn btn-sm" onClick={() => setEditing(s)}>Edit</button>
                    {s.isActive ? (
                      <button className="btn btn-sm" onClick={() => setDeactivating(s)}>Deactivate</button>
                    ) : (
                      <button className="btn btn-sm" onClick={() => reactivate(s)}>Reactivate</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <EmployeeFormModal
          employee={editing.id ? editing : null}
          cnicState={cnic.data?.state}
          onManageRoles={() => setRoles(true)}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            toast.success(editing.id ? `${s.fullName}’s profile was updated.` : `${s.fullName} was added.`)
            setEditing(null)
            reloadAll()
          }}
        />
      )}
      {viewing && !editing && (
        <EmployeeDetailModal
          employeeId={viewing}
          cnicState={cnic.data?.state}
          onClose={() => setViewing(null)}
          onEdit={(e) => setEditing(e)}
          onChanged={reloadAll}
        />
      )}
      {roles && <JobRolesModal onClose={() => setRoles(false)} />}
      {deactivating && (
        <DeactivateModal
          employee={deactivating}
          onClose={() => setDeactivating(null)}
          onDone={(msg) => {
            toast.success(msg)
            setDeactivating(null)
            staff.reload()
          }}
        />
      )}
    </div>
  )
}

/** Deactivate an employee; if they have an active login, that login is disabled too (owner decision C4). */
function DeactivateModal({ employee, onClose, onDone }) {
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const login = employee.linkedLogin?.isActive ? employee.linkedLogin : null
  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      await window.api.staff.setActive({ id: employee.id, active: false, disableLogin: !!login })
      onDone(login ? `${employee.fullName} was deactivated and the login “${login.username}” was disabled.` : `${employee.fullName} was deactivated.`)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Deactivate ${employee.fullName}?`}
      onClose={onClose}
      busy={busy}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-danger-solid" onClick={confirm} disabled={busy}>
            {busy ? 'Working…' : login ? 'Deactivate and disable login' : 'Deactivate employee'}
          </button>
        </>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      <p className="modal-message">They will no longer be offered for new visits. Their past visits and history are kept.</p>
      {login && (
        <div className="alert alert-warning">
          {employee.fullName} has an active login (<span className="mono">{login.username}</span>). It will be <strong>disabled</strong> and signed out now.
          Reactivating the employee later does not enable the login again — you would enable it yourself under Login accounts.
        </div>
      )}
    </Modal>
  )
}
