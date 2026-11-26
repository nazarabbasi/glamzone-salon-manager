/**
 * One employee's profile (Super Admin): details, masked CNIC with the password-protected
 * "Show CNIC" and "Correct CNIC" (both recorded in the Activity Log, never with the number),
 * assigned services and the optional login.
 */
import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'
import PasswordInput from '../../components/PasswordInput'
import TemporaryPasswordPanel from '../../components/TemporaryPasswordPanel'
import { formatCnicInput } from './EmployeeFormModal'
import { useLoad } from '../../lib/useLoad'

const CNIC_SHOW_SECONDS = 30

export default function EmployeeDetailModal({ employeeId, cnicState, onClose, onEdit, onChanged }) {
  const emp = useLoad(() => window.api.staff.get({ id: employeeId }), [employeeId])
  const services = useLoad(() => window.api.catalog.listServices({ includeInactive: true }), [])
  const [view, setView] = useState('profile') // profile | reveal | login | created
  const [created, setCreated] = useState(null)
  const e = emp.data
  const serviceName = (id) => services.data?.find((s) => s.id === id)?.name ?? `Service #${id}`

  if (view === 'created' && created) {
    return (
      <Modal title={`Login created for ${e?.fullName ?? ''}`} onClose={() => {}} busy width={500}>
        <TemporaryPasswordPanel
          username={created.username}
          password={created.temporaryPassword}
          onDone={() => {
            setCreated(null)
            setView('profile')
            emp.reload()
            onChanged?.()
          }}
        />
      </Modal>
    )
  }

  return (
    <Modal title={e ? e.fullName : 'Employee'} subtitle={e?.jobRole ?? (e ? 'Job role missing' : null)} onClose={onClose} width={620}>
      {emp.error && <div className="alert alert-error">{emp.error}</div>}
      {!e && !emp.error && <p className="muted">Loading…</p>}
      {e && (
        <>
          {!e.isActive && <div className="alert alert-info">This employee is deactivated: not offered for new visits. Their history is kept.</div>}
          <dl className="kv employee-kv">
            <dt>CNIC</dt>
            <dd>
              {e.cnicMissing ? (
                <span className="badge badge-warning">CNIC missing</span>
              ) : (
                <>
                  <CnicReveal employee={e} cnicState={cnicState} />
                  <CorrectCnic employee={e} cnicState={cnicState} onCorrected={() => { emp.reload(); onChanged?.() }} />
                </>
              )}
            </dd>
            <dt>Mobile number</dt>
            <dd>{e.phone || '—'}</dd>
            <dt>Email address</dt>
            <dd>{e.email || '—'}</dd>
            <dt>Residential address</dt>
            <dd>{e.address || '—'}</dd>
            <dt>Joining date</dt>
            <dd>{e.joiningDate || '—'}</dd>
            <dt>Emergency contact</dt>
            <dd>
              {e.emergencyName || e.emergencyPhone
                ? [e.emergencyName, e.emergencyRelationship && `(${e.emergencyRelationship})`, e.emergencyPhone].filter(Boolean).join(' ')
                : '—'}
            </dd>
            <dt>Notes</dt>
            <dd className="pre-wrap">{e.notes || '—'}</dd>
            <dt>Services</dt>
            <dd>
              {e.serviceIds.length ? (
                <div className="chips">{e.serviceIds.map((id) => <span key={id} className="chip">{serviceName(id)}</span>)}</div>
              ) : (
                <span className="badge badge-warning">No services assigned</span>
              )}
            </dd>
            <dt>Services performed</dt>
            <dd>{e.servicesPerformed}</dd>
            <dt>Login</dt>
            <dd>
              {e.linkedLogin ? (
                <>
                  <span className="mono">{e.linkedLogin.username}</span>{' '}
                  {e.linkedLogin.isActive ? <span className="badge badge-success">Active</span> : <span className="badge badge-danger">Disabled</span>}
                </>
              ) : (
                <span className="muted-text">No login</span>
              )}
            </dd>
          </dl>

          {view === 'login' ? (
            <CreateLogin
              employee={e}
              onCancel={() => setView('profile')}
              onCreated={(acct) => {
                setCreated(acct)
                setView('created')
              }}
            />
          ) : (
            <div className="form-actions">
              {!e.linkedLogin && e.isActive && (
                <button className="btn" onClick={() => setView('login')}>Create login</button>
              )}
              <button className="btn" onClick={onClose}>Close</button>
              <button className="btn btn-primary" onClick={() => onEdit(e)}>Edit</button>
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

/** Masked CNIC; the full number only after the owner's password, hidden again after 30 s. */
function CnicReveal({ employee, cnicState }) {
  const [asking, setAsking] = useState(false)
  const [password, setPassword] = useState('')
  const [shown, setShown] = useState(null)
  const [left, setLeft] = useState(0)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!shown) return undefined
    if (left <= 0) {
      setShown(null)
      return undefined
    }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [shown, left])

  async function reveal(ev) {
    ev.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await window.api.staff.revealCnic({ id: employee.id, password })
      setShown(res.cnic)
      setLeft(CNIC_SHOW_SECONDS)
      setAsking(false)
    } catch (err) {
      setError(err.message)
    } finally {
      setPassword('')
      setBusy(false)
    }
  }

  if (shown) {
    return (
      <span className="cnic-shown">
        <span className="mono cnic-full" aria-label="Full CNIC">{shown}</span>{' '}
        <span className="muted-text small">hidden in {left}s</span>{' '}
        <button type="button" className="btn btn-sm" onClick={() => setShown(null)}>Hide</button>
      </span>
    )
  }
  if (employee.cnicLocked) {
    return (
      <div>
        <span className="mono">{employee.cnicMasked}</span> <span className="badge badge-warning">Locked</span>
        <p className="hint">
          Recorded under a CNIC key that is locked on this computer. Unlock it in CNIC security (Employees tab) with the recovery key
          named there, or a newer backup. Nothing has been lost.
        </p>
      </div>
    )
  }
  return (
    <div>
      <span className="mono">{employee.cnicMasked}</span>{' '}
      {!asking && (
        <button type="button" className="btn btn-sm" onClick={() => setAsking(true)} disabled={cnicState !== 'ready'} title={cnicState !== 'ready' ? 'CNIC access is locked on this computer' : undefined}>
          Show CNIC
        </button>
      )}
      {asking && (
        <form className="cnic-reveal-form" onSubmit={reveal} noValidate>
          <p className="hint">Enter your password to view the full CNIC. This is recorded in the Activity Log.</p>
          {error && <div className="alert alert-error small">{error}</div>}
          <div className="row-gap">
            <PasswordInput id="cnic-pw" value={password} onChange={setPassword} autoFocus />
            <button className="btn btn-primary" disabled={busy || !password}>{busy ? 'Checking…' : 'Show'}</button>
            <button type="button" className="btn" onClick={() => { setAsking(false); setError(null) }}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}

/**
 * Correct a wrongly entered CNIC: the new number + the owner's password. Recorded in the Activity
 * Log without either number. Also the way to re-enter a CNIC that is locked under an earlier key.
 */
function CorrectCnic({ employee, cnicState, onCorrected }) {
  const [open, setOpen] = useState(false)
  const [cnic, setCnic] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const valid = /^\d{5}-\d{7}-\d$/.test(cnic)

  async function submit(ev) {
    ev.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await window.api.staff.correctCnic({ id: employee.id, cnic, password })
      setOpen(false)
      setCnic('')
      onCorrected()
    } catch (err) {
      setError(err.message)
    } finally {
      setPassword('')
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" className="link-button small cnic-correct-link" onClick={() => setOpen(true)} disabled={cnicState !== 'ready'}>
        Correct CNIC
      </button>
    )
  }
  return (
    <form className="cnic-correct-form" onSubmit={submit} noValidate>
      <div className="form-section-title">Correct CNIC</div>
      <p className="hint">
        Enter the correct number and your password. The Activity Log records that the CNIC was corrected, never the old or new number.
      </p>
      {error && <div className="alert alert-error small">{error}</div>}
      <div className="grid-form-2">
        <div className="field">
          <label htmlFor="cnic-correct">Correct CNIC</label>
          <input
            id="cnic-correct"
            className={`input mono${cnic && !valid ? ' input-invalid' : ''}`}
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder="XXXXX-XXXXXXX-X"
            value={cnic}
            onChange={(e) => setCnic(formatCnicInput(e.target.value))}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="cnic-correct-pw">Your password</label>
          <PasswordInput id="cnic-correct-pw" value={password} onChange={setPassword} />
        </div>
      </div>
      <div className="form-actions">
        <button type="button" className="btn" onClick={() => { setOpen(false); setError(null); setCnic('') }} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !valid || !password}>{busy ? 'Saving…' : 'Save corrected CNIC'}</button>
      </div>
    </form>
  )
}

/** Optional Admin login for this employee; Glamzone generates the temporary password. */
function CreateLogin({ employee, onCancel, onCreated }) {
  const [username, setUsername] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  async function submit(ev) {
    ev.preventDefault()
    setBusy(true)
    setError(null)
    try {
      onCreated(await window.api.users.create({ username, displayName: employee.fullName, staffId: employee.id }))
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <form className="create-login" onSubmit={submit} noValidate>
      <div className="form-section-title">Create an Admin login</div>
      <p className="hint">
        Admins can register visits, record payments and manage stock quantities, but never see financial information. Glamzone
        generates a secure temporary password and shows it once; they choose their own at first sign-in.
      </p>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="field">
        <label htmlFor="login-username">Username</label>
        <input id="login-username" className="input" value={username} onChange={(e) => setUsername(e.target.value)} spellCheck={false} autoComplete="off" autoFocus />
      </div>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || username.trim().length < 3}>{busy ? 'Creating…' : 'Create login'}</button>
      </div>
    </form>
  )
}
