/** Create a new Admin account, or edit an existing one (name + linked staff profile). */
import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'

export default function AccountFormModal({ account, staff, onClose, onSubmit }) {
  const editing = !!account
  const [form, setForm] = useState({
    displayName: account?.displayName ?? '',
    username: account?.username ?? '',
    staffId: account?.staffId ? String(account.staffId) : '',
    discountMode: account?.discountsDisabled ? 'none' : account?.discountLimitPercent ? 'lower' : 'standard',
    discountLimit: account?.discountLimitPercent ? String(account.discountLimitPercent) : ''
  })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  // The employee discount limit from Settings (owner-only screen, so settings:get is allowed).
  const [employeeMax, setEmployeeMax] = useState(null)
  useEffect(() => {
    window.api.settings.get().then((s) => setEmployeeMax(s.employeeDiscountMaxBp / 100), () => {})
  }, [])
  const maxLabel = employeeMax === null ? 'the employee limit' : `${employeeMax}%`
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: typeof e === 'string' ? e : e.target.value }))

  // Active employee profiles that are free, or the one already linked to this account.
  const staffChoices = staff.filter((s) => (!s.linkedUserId && s.isActive) || s.linkedUserId === account?.id)

  async function submit(e) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    const staffId = form.staffId ? Number(form.staffId) : null
    // 'none' = no discounts at all; null = the employee limit from Settings; a number = a lower limit.
    const discountLimit = form.discountMode === 'none' ? 'none' : form.discountMode === 'lower' ? form.discountLimit.trim() || null : null
    const data = editing
      ? { displayName: form.displayName, staffId, discountLimit }
      : { displayName: form.displayName, username: form.username, staffId, discountLimit }
    try {
      await onSubmit(data)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={editing ? 'Edit account' : 'New Admin account'}
      subtitle={
        editing
          ? `Username: ${account.username}`
          : 'Admins can register visits, record payments and manage stock quantities. They cannot see any financial information.'
      }
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="af-name">Full name</label>
          <input id="af-name" className="input" value={form.displayName} onChange={set('displayName')} />
        </div>
        {!editing && (
          <>
            <div className="field">
              <label htmlFor="af-username">Username</label>
              <input id="af-username" className="input" value={form.username} onChange={set('username')} spellCheck={false} autoComplete="off" />
            </div>
            <p className="hint">
              Glamzone generates a secure 12-character temporary password and shows it to you once. They must choose their own
              password the first time they sign in.
            </p>
          </>
        )}
        <div className="field">
          <label htmlFor="af-staff">Linked employee profile (optional)</label>
          <select id="af-staff" className="select" value={form.staffId} onChange={set('staffId')}>
            <option value="">Not linked</option>
            {staffChoices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName}
                {s.jobRole ? ` — ${s.jobRole}` : ''}
                {!s.isActive ? ' (inactive)' : ''}
              </option>
            ))}
          </select>
          {staff.length === 0 && <span className="hint">No employee profiles yet — add them on the Employees tab.</span>}
        </div>
        <div className="field">
          <label htmlFor="af-discount-mode">Discount permission</label>
          <select id="af-discount-mode" className="select" value={form.discountMode} onChange={set('discountMode')}>
            <option value="standard">Up to {maxLabel} (the employee limit in Settings)</option>
            <option value="lower">A lower limit…</option>
            <option value="none">No discounts</option>
          </select>
          {form.discountMode === 'lower' && (
            <input id="af-discount" className="input input-num" style={{ marginTop: 8 }} inputMode="decimal" placeholder="e.g. 5" aria-label="Lower discount limit (%)" value={form.discountLimit} onChange={set('discountLimit')} />
          )}
          <span className="hint">
            {form.discountMode === 'none'
              ? 'This person cannot give any discount. The Discount button is hidden for them and the request is refused if tried.'
              : `Percentage discounts only, with a reason. Employees can never give more than ${maxLabel} (change it in Settings → Employee discounts) — only you can. Every discount is recorded in the Activity Log.`}
          </span>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Create account'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
