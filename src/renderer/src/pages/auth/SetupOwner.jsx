/**
 * First-time setup wizard — shown only while no accounts exist.
 *
 *   1. Email account   connect the salon's dedicated Gmail account (address + Google App Password)
 *                      that Glamzone sends recovery emails from. Checked by signing in to Gmail; stored
 *                      on this computer only, protected by Windows. Skipped if already connected.
 *   2. Owner account   full name, username, recovery email, password + confirmation.
 *   3. Verify email    six-digit code sent to the recovery email. Only now is the Super Admin created.
 *   4. Recovery key    (RecoveryKeyScreen, via AuthContext) — copy, TXT, PDF, print, confirm saved.
 */
import { useEffect, useState } from 'react'
import AuthLayout from './AuthLayout'
import PasswordInput, { PASSWORD_HINT } from '../../components/PasswordInput'
import { useAuth } from '../../context/AuthContext'

const STEPS = ['Email account', 'Owner account', 'Verify email', 'Recovery key']

export function Steps({ current }) {
  return (
    <ol className="steps" aria-label="Setup progress">
      {STEPS.map((s, i) => (
        <li key={s} className={`step${i < current ? ' done' : i === current ? ' current' : ''}`} aria-current={i === current ? 'step' : undefined}>
          {i + 1}. {s}
        </li>
      ))}
    </ol>
  )
}

export default function SetupOwner() {
  const { setupOwner } = useAuth()
  const [mail, setMail] = useState(null) // { configured, address }
  const [step, setStep] = useState(null) // 0 | 1 | 2
  const [form, setForm] = useState({ displayName: '', username: '', email: '', password: '', confirm: '' })
  const [account, setAccount] = useState({ address: '', appPassword: '' })
  const [sent, setSent] = useState(null) // { sentTo, expiresInMinutes }
  const [code, setCode] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: typeof v === 'string' ? v : v.target.value }))

  useEffect(() => {
    window.api.auth
      .mailStatus()
      .then((s) => {
        setMail(s)
        setStep(s.configured ? 1 : 0)
      })
      .catch(() => setStep(0))
  }, [])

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

  const connect = (e) => {
    e.preventDefault()
    run(async () => {
      const s = await window.api.auth.setupMailAccount({ address: account.address, appPassword: account.appPassword })
      setMail(s)
      setAccount({ address: '', appPassword: '' })
      setStep(1)
    })
  }

  const sendCode = (e) => {
    e?.preventDefault()
    if (form.password !== form.confirm) return setError('The two passwords do not match.')
    run(async () => {
      const r = await window.api.auth.setupStart({ username: form.username, displayName: form.displayName, password: form.password, email: form.email })
      setSent(r)
      setCode('')
      setStep(2)
    })
  }

  const verify = (e) => {
    e.preventDefault()
    run(async () => {
      await setupOwner({ code })
      // AuthContext now shows the recovery-key screen (step 4).
    })
  }

  if (step === null) return <AuthLayout title="Setting up…" />

  if (step === 0) {
    return (
      <AuthLayout title="Welcome to Glamzone" subtitle="Let’s set up the salon’s owner account. First, connect the email account Glamzone sends password-recovery emails from." wide>
        <Steps current={0} />
        <form onSubmit={connect} noValidate>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="auth-note">
            Use a <strong>dedicated Gmail account for the salon</strong> (for example <em>glamzone.salon@gmail.com</em>) with 2-Step Verification
            switched on. Create an <strong>App Password</strong> for it in your Google Account (Security → App passwords) and paste the 16 letters
            below. Never use the account’s normal password. The App Password is stored only on this computer, protected by Windows — never in
            backups, never shown again.
          </div>
          <div className="field">
            <label htmlFor="mail-address">Sending Gmail address</label>
            <input id="mail-address" type="email" className="input" value={account.address} onChange={(e) => setAccount({ ...account, address: e.target.value })} autoComplete="off" spellCheck={false} autoFocus />
          </div>
          <div className="field">
            <label htmlFor="mail-password">Google App Password</label>
            <PasswordInput id="mail-password" value={account.appPassword} onChange={(v) => setAccount({ ...account, appPassword: v })} autoComplete="off" />
            <span className="hint">16 letters, shown by Google in four groups — spaces are fine.</span>
          </div>
          <button className="btn btn-primary btn-block" disabled={busy || !account.address || !account.appPassword}>
            {busy ? 'Connecting to Gmail…' : 'Connect email account'}
          </button>
        </form>
      </AuthLayout>
    )
  }

  if (step === 1) {
    return (
      <AuthLayout title="Create the owner account" subtitle="The owner (Super Admin) has full access, including finance, staff accounts and settings. This screen appears only once." wide>
        <Steps current={1} />
        <form onSubmit={sendCode} noValidate>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="grid-form-2">
            <div className="field">
              <label htmlFor="displayName">Your full name</label>
              <input id="displayName" className="input" value={form.displayName} onChange={set('displayName')} autoFocus />
            </div>
            <div className="field">
              <label htmlFor="username">Username</label>
              <input id="username" className="input" value={form.username} onChange={set('username')} autoComplete="username" spellCheck={false} />
              <span className="hint">Letters, numbers, dots, dashes or underscores.</span>
            </div>
          </div>
          <div className="field">
            <label htmlFor="email">Recovery email (yours)</label>
            <input id="email" type="email" className="input" value={form.email} onChange={set('email')} autoComplete="email" spellCheck={false} />
            <span className="hint">Password-reset emails are sent here. We’ll send a code to confirm it is yours.</span>
          </div>
          <div className="grid-form-2">
            <div className="field">
              <label htmlFor="password">Password</label>
              <PasswordInput id="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
            </div>
            <div className="field">
              <label htmlFor="confirm">Confirm password</label>
              <PasswordInput id="confirm" value={form.confirm} onChange={set('confirm')} autoComplete="new-password" />
            </div>
          </div>
          <p className="hint" style={{ marginTop: -8 }}>{PASSWORD_HINT}</p>
          {mail?.address && <p className="hint">Emails will be sent from {mail.address}.</p>}
          <button className="btn btn-primary btn-block" disabled={busy || !form.displayName || !form.username || !form.email || !form.password || !form.confirm}>
            {busy ? 'Sending code…' : 'Continue — send verification code'}
          </button>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Check your email" subtitle={`We sent a six-digit code to ${sent?.sentTo ?? 'your email'}. It expires in ${sent?.expiresInMinutes ?? 20} minutes.`} wide>
      <Steps current={2} />
      <form onSubmit={verify} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="code">Verification code</label>
          <input id="code" className="input code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))} autoFocus />
          <span className="hint">Not there? Check the spam folder, wait a minute, or send a new code.</span>
        </div>
        <button className="btn btn-primary btn-block" disabled={busy || code.replace(/\s/g, '').length !== 6}>
          {busy ? 'Creating the owner account…' : 'Verify and create account'}
        </button>
        <div className="auth-links">
          <button type="button" className="link-button" disabled={busy} onClick={() => sendCode()}>Send a new code</button>
          <button type="button" className="link-button" disabled={busy} onClick={() => (setError(null), setStep(1))}>Change the details or email</button>
        </div>
      </form>
    </AuthLayout>
  )
}
