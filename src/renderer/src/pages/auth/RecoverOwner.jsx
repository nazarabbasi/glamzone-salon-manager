/** Owner password recovery with the recovery key (reached from the login screen). */
import { useState } from 'react'
import AuthLayout from './AuthLayout'
import PasswordInput, { PASSWORD_HINT } from '../../components/PasswordInput'
import { useAuth } from '../../context/AuthContext'

export default function RecoverOwner({ onBack }) {
  const { recoverOwner } = useAuth()
  const [form, setForm] = useState({ key: '', next: '', confirm: '' })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: typeof v === 'string' ? v : v.target.value }))

  async function submit(e) {
    e.preventDefault()
    setError(null)
    if (form.next !== form.confirm) return setError('The new passwords do not match.')
    setBusy(true)
    try {
      await recoverOwner({ recoveryKey: form.key, newPassword: form.next })
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title="Reset owner password"
      subtitle="Enter the recovery key you saved when Glamzone was set up. Staff (Admin) passwords are reset by the owner instead."
      footer={<button className="link-button" onClick={onBack}>Back to sign in</button>}
    >
      <form onSubmit={submit} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="rk-key">Recovery key</label>
          <input
            id="rk-key"
            className="input mono"
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            value={form.key}
            onChange={set('key')}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="rk-next">New owner password</label>
          <PasswordInput id="rk-next" value={form.next} onChange={set('next')} autoComplete="new-password" />
          <span className="hint">{PASSWORD_HINT}</span>
        </div>
        <div className="field">
          <label htmlFor="rk-confirm">Confirm new password</label>
          <PasswordInput id="rk-confirm" value={form.confirm} onChange={set('confirm')} autoComplete="new-password" />
        </div>
        <button className="btn btn-primary btn-block" disabled={busy || !form.key || !form.next}>
          {busy ? 'Checking…' : 'Reset password'}
        </button>
      </form>
    </AuthLayout>
  )
}
