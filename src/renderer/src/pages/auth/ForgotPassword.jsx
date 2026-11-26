/**
 * Owner "Forgot password" by email.
 *
 *   1. Enter the registered email → Glamzone sends a reset email (same answer whether or not the
 *      address is registered, so nobody can find out which addresses exist).
 *   2. Type the six-digit code from the email. (The email has no link: Gmail disables glamzone:// links.
 *      A glamzone:// link from an older email still fills in its one-time token.)
 *   3. Choose a new password. The code works once, for 20 minutes. Every session of the owner ends;
 *      the recovery key and the encrypted CNIC records are NOT changed.
 *
 * Staff (Admin) accounts have no email: the owner resets them.
 */
import { useState } from 'react'
import AuthLayout from './AuthLayout'
import PasswordInput, { PASSWORD_HINT } from '../../components/PasswordInput'

export default function ForgotPassword({ onBack, initialToken = null }) {
  const [step, setStep] = useState(initialToken ? 'reset' : 'email') // email | reset | done
  const [token] = useState(initialToken)
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState(null)
  const [code, setCode] = useState('')
  const [pw, setPw] = useState({ password: '', confirm: '' })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [doneUser, setDoneUser] = useState(null)

  async function run(fn) {
    setError(null)
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const request = (e) => {
    e?.preventDefault()
    run(async () => {
      const r = await window.api.auth.requestPasswordReset({ email })
      setMessage(r.message)
      setStep('reset')
    })
  }

  const reset = (e) => {
    e.preventDefault()
    if (pw.password !== pw.confirm) return setError('The two passwords do not match.')
    run(async () => {
      const r = await window.api.auth.resetPassword({ ...(token ? { token } : { code }), newPassword: pw.password })
      setDoneUser(r.username)
      setStep('done')
    })
  }

  if (step === 'done') {
    return (
      <AuthLayout title="Password changed" subtitle="Your new password is active. Sign in with it now.">
        <div className="alert alert-success">
          The password for <strong>{doneUser}</strong> was changed. Any open sessions were signed out. Your recovery key and encrypted records were not changed.
        </div>
        <button className="btn btn-primary btn-block" onClick={onBack} autoFocus>Back to sign in</button>
      </AuthLayout>
    )
  }

  if (step === 'reset') {
    return (
      <AuthLayout
        title="Choose a new password"
        subtitle={token ? 'The reset link from your email was opened on this computer.' : 'Enter the six-digit code from the reset email, then your new password.'}
        footer={<button className="link-button" onClick={onBack}>Back to sign in</button>}
      >
        <form onSubmit={reset} noValidate>
          {message && !error && <div className="alert alert-info">{message}</div>}
          {error && <div className="alert alert-error">{error}</div>}
          {!token && (
            <div className="field">
              <label htmlFor="reset-code">Code from the email</label>
              <input id="reset-code" className="input code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))} autoFocus />
              <span className="hint">The code works once and expires 20 minutes after it was sent.</span>
            </div>
          )}
          <div className="field">
            <label htmlFor="reset-new">New password</label>
            <PasswordInput id="reset-new" value={pw.password} onChange={(v) => setPw({ ...pw, password: v })} autoComplete="new-password" autoFocus={!!token} />
            <span className="hint">{PASSWORD_HINT}</span>
          </div>
          <div className="field">
            <label htmlFor="reset-confirm">Confirm new password</label>
            <PasswordInput id="reset-confirm" value={pw.confirm} onChange={(v) => setPw({ ...pw, confirm: v })} autoComplete="new-password" />
          </div>
          <button className="btn btn-primary btn-block" disabled={busy || (!token && code.replace(/\s/g, '').length !== 6) || !pw.password || !pw.confirm}>
            {busy ? 'Saving…' : 'Set new password'}
          </button>
          {!token && (
            <div className="auth-links">
              <button type="button" className="link-button" disabled={busy || !email} onClick={() => request()}>Send a new email</button>
            </div>
          )}
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title="Forgot password"
      subtitle="Owner account: enter your registered recovery email. We’ll email a six-digit code."
      footer={<button className="link-button" onClick={onBack}>Back to sign in</button>}
    >
      <form onSubmit={request} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="reset-email">Recovery email</label>
          <input id="reset-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" spellCheck={false} autoFocus />
        </div>
        <button className="btn btn-primary btn-block" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Send reset email'}</button>
        <div className="auth-note" style={{ marginTop: 18, marginBottom: 0 }}>
          <strong>Staff:</strong> ask the salon owner to reset your password. <strong>No email access?</strong> The owner can use the recovery key instead.
        </div>
      </form>
    </AuthLayout>
  )
}
