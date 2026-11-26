/**
 * Add or edit an employee profile (Super Admin).
 * Required: full name, CNIC (new employees), job role, at least one service.
 * The CNIC is typed here and sent once; the screen never receives a stored CNIC back
 * (editing shows only the masked form; leave the field empty to keep it).
 */
import { useMemo, useState } from 'react'
import Modal from '../../components/Modal'
import { useLoad } from '../../lib/useLoad'

/** Types dashes automatically: 3520212345671 -> 35202-1234567-1 */
export function formatCnicInput(v) {
  const d = String(v).replace(/\D/g, '').slice(0, 13)
  if (d.length <= 5) return d
  if (d.length <= 12) return `${d.slice(0, 5)}-${d.slice(5)}`
  return `${d.slice(0, 5)}-${d.slice(5, 12)}-${d.slice(12)}`
}
const CNIC_RE = /^\d{5}-\d{7}-\d$/

const EMPTY = {
  fullName: '',
  cnic: '',
  jobRoleId: '',
  phone: '',
  email: '',
  address: '',
  joiningDate: '',
  emergencyName: '',
  emergencyPhone: '',
  emergencyRelationship: '',
  notes: ''
}

export default function EmployeeFormModal({ employee, cnicState, onClose, onSaved, onManageRoles }) {
  const editing = !!employee
  const [form, setForm] = useState(() =>
    editing
      ? Object.fromEntries(Object.keys(EMPTY).map((k) => [k, k === 'cnic' ? '' : k === 'jobRoleId' ? String(employee.jobRoleId ?? '') : employee[k] ?? '']))
      : EMPTY
  )
  const [serviceIds, setServiceIds] = useState(() => new Set(employee?.serviceIds ?? []))
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const roles = useLoad(() => window.api.jobRoles.list({}), [])
  const services = useLoad(() => window.api.catalog.listServices({ includeInactive: true }), [])
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  // Active services, plus inactive ones this employee is still assigned to (kept unless unticked).
  const groups = useMemo(() => {
    const list = (services.data ?? []).filter((s) => s.isActive || serviceIds.has(s.id))
    const byCat = new Map()
    for (const s of list) {
      if (!byCat.has(s.categoryName)) byCat.set(s.categoryName, [])
      byCat.get(s.categoryName).push(s)
    }
    return [...byCat.entries()].map(([name, items]) => ({ name, items }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services.data])

  const toggle = (id) =>
    setServiceIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  const toggleGroup = (items) =>
    setServiceIds((prev) => {
      const next = new Set(prev)
      const all = items.every((s) => next.has(s.id))
      for (const s of items) all ? next.delete(s.id) : next.add(s.id)
      return next
    })

  const roleChoices = (roles.data ?? []).filter((r) => r.isActive || String(r.id) === form.jobRoleId)
  const cnicNeeded = !editing || employee.cnicMissing
  const cnicTyped = form.cnic.trim() !== ''
  const cnicValid = !cnicTyped || CNIC_RE.test(form.cnic)
  const cnicBlocked = (cnicTyped || !editing) && cnicState && cnicState !== 'ready'
  const missing = []
  if (!form.fullName.trim()) missing.push('full name')
  if (!editing && !cnicTyped) missing.push('CNIC')
  if (!form.jobRoleId && (!editing || employee.jobRoleId)) missing.push('job role')
  if (serviceIds.size === 0) missing.push('at least one service')

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const payload = {
      ...form,
      jobRoleId: form.jobRoleId ? Number(form.jobRoleId) : null,
      serviceIds: [...serviceIds],
      cnic: cnicTyped ? form.cnic : undefined
    }
    try {
      const saved = editing ? await window.api.staff.update({ id: employee.id, ...payload }) : await window.api.staff.create(payload)
      onSaved(saved)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={editing ? `Edit employee — ${employee.fullName}` : 'Add employee'} onClose={onClose} busy={busy} width={720}>
      <form onSubmit={submit} noValidate className="employee-form">
        {error && <div className="alert alert-error">{error}</div>}
        {cnicBlocked && (
          <div className="alert alert-warning">
            {cnicState === 'setup-needed'
              ? 'CNIC numbers cannot be saved until the owner creates a new recovery key (see the notice at the top of the page).'
              : 'CNIC access is locked on this computer. Unlock it with the recovery key (CNIC security, above) before saving a CNIC.'}
          </div>
        )}

        <div className="form-section-title">Identity</div>
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="emp-name">Full name *</label>
            <input id="emp-name" className="input" value={form.fullName} onChange={set('fullName')} autoFocus />
          </div>
          {editing && !employee.cnicMissing ? (
            <div className="field">
              <label htmlFor="emp-cnic">CNIC</label>
              <input id="emp-cnic" className="input mono" value={employee.cnicMasked ?? ''} readOnly disabled />
              <span className="hint">To fix a wrongly entered CNIC, use “Correct CNIC” on the employee’s profile (your password is required).</span>
            </div>
          ) : (
          <div className="field">
            <label htmlFor="emp-cnic">CNIC {cnicNeeded && !editing ? '*' : ''}</label>
            <input
              id="emp-cnic"
              className={`input mono${cnicValid ? '' : ' input-invalid'}`}
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              placeholder="XXXXX-XXXXXXX-X"
              value={form.cnic}
              onChange={(e) => setForm((f) => ({ ...f, cnic: formatCnicInput(e.target.value) }))}
            />
            {!cnicValid ? (
              <span className="hint hint-error">13 digits in the format XXXXX-XXXXXXX-X.</span>
            ) : editing && employee.cnicMissing ? (
              <span className="hint hint-warning">CNIC missing — please add it.</span>
            ) : (
              <span className="hint">Stored encrypted. Only the owner can view the full number.</span>
            )}
          </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="emp-role">Job role *</label>
          <div className="row-gap">
            <select id="emp-role" className="select grow" value={form.jobRoleId} onChange={set('jobRoleId')}>
              <option value="">{roles.data ? 'Choose a job role…' : 'Loading…'}</option>
              {roleChoices.map((r) => (
                <option key={r.id} value={r.id}>{r.name}{r.isActive ? '' : ' (no longer in use)'}</option>
              ))}
            </select>
            <button type="button" className="btn" onClick={onManageRoles}>Manage job roles</button>
          </div>
          {roles.data?.length === 0 && <span className="hint">No job roles yet — add one with “Manage job roles”.</span>}
          {editing && !employee.jobRoleId && <span className="hint hint-warning">Job role missing — please choose one.</span>}
        </div>

        <div className="form-section-title">
          Services this employee performs * <span className="muted-text small">({serviceIds.size} selected)</span>
        </div>
        <p className="hint section-hint">On the visit form, an employee can only be chosen for the services ticked here.</p>
        <div className="service-assign">
          {!services.data && <div className="muted-text">Loading services…</div>}
          {services.data && groups.length === 0 && <div className="muted-text">No active services yet. Add services on the Services page first.</div>}
          {groups.map((g) => (
            <div key={g.name} className="service-assign-group">
              <label className="checkbox inline service-assign-head">
                <input type="checkbox" checked={g.items.every((s) => serviceIds.has(s.id))} onChange={() => toggleGroup(g.items)} />
                <span className="cell-strong">{g.name}</span>
              </label>
              <div className="service-assign-items">
                {g.items.map((s) => (
                  <label key={s.id} className="checkbox inline">
                    <input type="checkbox" checked={serviceIds.has(s.id)} onChange={() => toggle(s.id)} aria-label={s.name} />
                    <span>{s.name}{s.isActive ? '' : ' (inactive)'}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="form-section-title">Contact (optional)</div>
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="emp-phone">Mobile number</label>
            <input id="emp-phone" className="input" inputMode="tel" value={form.phone} onChange={set('phone')} placeholder="03XX-XXXXXXX" />
          </div>
          <div className="field">
            <label htmlFor="emp-email">Email address</label>
            <input id="emp-email" className="input" type="email" value={form.email} onChange={set('email')} />
          </div>
        </div>
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="emp-address">Residential address</label>
            <input id="emp-address" className="input" value={form.address} onChange={set('address')} />
          </div>
          <div className="field">
            <label htmlFor="emp-joined">Joining date</label>
            <input id="emp-joined" className="input" type="date" value={form.joiningDate} onChange={set('joiningDate')} />
          </div>
        </div>

        <div className="form-section-title">Emergency contact (optional)</div>
        <div className="grid-form-3">
          <div className="field">
            <label htmlFor="emp-em-name">Name</label>
            <input id="emp-em-name" className="input" value={form.emergencyName} onChange={set('emergencyName')} />
          </div>
          <div className="field">
            <label htmlFor="emp-em-phone">Phone number</label>
            <input id="emp-em-phone" className="input" inputMode="tel" value={form.emergencyPhone} onChange={set('emergencyPhone')} />
          </div>
          <div className="field">
            <label htmlFor="emp-em-rel">Relationship</label>
            <input id="emp-em-rel" className="input" value={form.emergencyRelationship} onChange={set('emergencyRelationship')} placeholder="e.g. Brother" />
          </div>
        </div>

        <div className="field">
          <label htmlFor="emp-notes">Additional notes (optional)</label>
          <textarea id="emp-notes" className="input" rows={2} value={form.notes} onChange={set('notes')} />
        </div>

        <div className="form-actions">
          {missing.length > 0 && <span className="hint form-actions-hint">Still needed: {missing.join(', ')}.</span>}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || missing.length > 0 || !cnicValid || cnicBlocked}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add employee'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
