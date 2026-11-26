/** Job roles (Super Admin): add, rename, retire / bring back. Roles are never deleted. */
import { useState } from 'react'
import Modal from '../../components/Modal'
import { useLoad } from '../../lib/useLoad'
import { useToast } from '../../components/Toast'

export default function JobRolesModal({ onClose }) {
  const toast = useToast()
  const roles = useLoad(() => window.api.jobRoles.list({}), [])
  const [name, setName] = useState('')
  const [editing, setEditing] = useState(null) // { id, name }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function act(fn, message) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      if (message) toast.success(message)
      await roles.reload()
      return true
    } catch (err) {
      setError(err.message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Job roles" subtitle="Every employee has one job role. A role in use cannot be retired." onClose={onClose} busy={busy} width={560}>
      {error && <div className="alert alert-error">{error}</div>}
      <form
        className="row-gap job-role-add"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await act(() => window.api.jobRoles.create({ name }), `Job role “${name.trim()}” added.`)) setName('')
        }}
      >
        <input className="input grow" placeholder="New job role, e.g. Hair Stylist" aria-label="New job role" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary" disabled={busy || !name.trim()}>Add</button>
      </form>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Job role</th><th className="num">Active employees</th><th>Status</th><th className="col-actions" /></tr>
          </thead>
          <tbody>
            {!roles.data && <tr><td colSpan={4} className="table-empty">Loading…</td></tr>}
            {roles.data?.length === 0 && <tr><td colSpan={4} className="table-empty">No job roles yet.</td></tr>}
            {roles.data?.map((r) => (
              <tr key={r.id} className={r.isActive ? '' : 'row-muted'}>
                <td>
                  {editing?.id === r.id ? (
                    <input className="input input-sm" aria-label="Job role name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus />
                  ) : (
                    <span className="cell-strong">{r.name}</span>
                  )}
                </td>
                <td className="num">{r.activeEmployees}</td>
                <td>{r.isActive ? <span className="badge badge-success">In use</span> : <span className="badge badge-neutral">Retired</span>}</td>
                <td className="col-actions">
                  <div className="row-actions">
                    {editing?.id === r.id ? (
                      <>
                        <button className="btn btn-sm btn-primary" disabled={busy || !editing.name.trim()} onClick={async () => (await act(() => window.api.jobRoles.update({ id: r.id, name: editing.name, isActive: r.isActive }), 'Job role renamed.')) && setEditing(null)}>Save</button>
                        <button className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button className="btn btn-sm" onClick={() => setEditing({ id: r.id, name: r.name })}>Rename</button>
                        <button className="btn btn-sm" disabled={busy} onClick={() => act(() => window.api.jobRoles.update({ id: r.id, name: r.name, isActive: !r.isActive }), r.isActive ? `“${r.name}” retired.` : `“${r.name}” is in use again.`)}>
                          {r.isActive ? 'Retire' : 'Bring back'}
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="form-actions">
        <button className="btn" onClick={onClose}>Close</button>
      </div>
    </Modal>
  )
}
