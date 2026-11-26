import { useEffect, useState } from 'react'
import AuthLayout from './AuthLayout'
import RecoverOwner from './RecoverOwner'
import ForgotPassword from './ForgotPassword'
import PasswordInput from '../../components/PasswordInput'
import { useAuth } from '../../context/AuthContext'
import { useAttendance } from '../../context/AttendanceContext'
import AttendancePanel from '../../components/AttendancePanel'

export default function Login() {
  const { login, notice } = useAuth()
  const { backend } = useAttendance()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [recovering, setRecovering] = useState(false)
  const [forgot, setForgot] = useState(null) // null | { token }

  // A glamzone://reset link from the reset email: at start-up, or while Glamzone is open.
  useEffect(() => {
    const take = () =>
      window.api.auth
        .takeResetLink()
        .then((t) => t && setForgot({ token: t }))
        .catch(() => {})
    take()
    return window.api.links?.onResetLink?.(take)
  }, [])

  if (recovering) return <RecoverOwner onBack={() => setRecovering(false)} />
  if (forgot) return <ForgotPassword initialToken={forgot.token} onBack={() => setForgot(null)} />

  async function submit(e) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await login({ username, password })
    } catch (err) {
      setError(err.message)
      setPassword('')
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      aside={backend?.enabled ? <AttendancePanel /> : null}
      title="Sign in"
      subtitle="Use the username and password given to you by the salon owner."
      footer={
        <div className="auth-footer-links">
          <span>Staff: forgot your password? Ask the salon owner to reset it.</span>
          <span>
            Owner:{' '}
            <button className="link-button" onClick={() => setForgot({ token: null })}>Forgot password? Reset by email</button>
            {' · '}
            <button className="link-button" onClick={() => setRecovering(true)}>Use recovery key</button>
          </span>
        </div>
      }
    >
      <form onSubmit={submit} noValidate>
        {notice && !error && <div className="alert alert-info">{notice}</div>}
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="username">Username</label>
          <input
            id="username"
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            spellCheck={false}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <PasswordInput id="password" value={password} onChange={setPassword} />
        </div>
        <button className="btn btn-primary btn-block" disabled={busy || !username || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </AuthLayout>
  )
}
