/** Change own password. Used for the forced change after a reset and from the account menu. */
import { useState } from 'react'
import PasswordInput, { PASSWORD_HINT } from './PasswordInput'
import { useAuth } from '../context/AuthContext'

export default function ChangePasswordForm({ onDone, onCancel, submitLabel = 'Change password' }) {
  const { changePassword } = useAuth()
  const [form, setForm] = useState({ current: '', next: '', confirm: '' })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  async function submit(e) {
    e.preventDefault()
    setError(null)
    if (form.next !== form.confirm) return setError('The new passwords do not match.')
    setBusy(true)
    try {
      await changePassword({ currentPassword: form.current, newPassword: form.next })
      onDone?.()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="field">
        <label htmlFor="cp-current">Current password</label>
        <PasswordInput id="cp-current" value={form.current} onChange={set('current')} autoFocus />
      </div>
      <div className="field">
        <label htmlFor="cp-next">New password</label>
        <PasswordInput id="cp-next" value={form.next} onChange={set('next')} autoComplete="new-password" />
        <span className="hint">{PASSWORD_HINT}</span>
      </div>
      <div className="field">
        <label htmlFor="cp-confirm">Confirm new password</label>
        <PasswordInput id="cp-confirm" value={form.confirm} onChange={set('confirm')} autoComplete="new-password" />
      </div>
      <div className="form-actions">
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        <button className={`btn btn-primary${onCancel ? '' : ' btn-block'}`} disabled={busy || !form.current || !form.next}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  )
}
