import { useState } from 'react'
import Modal from '../../components/Modal'
import TemporaryPasswordPanel from '../../components/TemporaryPasswordPanel'

/** Reset an Admin's password: Glamzone generates a new temporary password and shows it once. */
export default function ResetPasswordModal({ account, onClose, onReset }) {
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)

  async function reset() {
    setError(null)
    setBusy(true)
    try {
      setResult(await onReset())
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Reset password — ${account.displayName}`}
      subtitle={result ? null : 'Glamzone generates a new temporary password. They are signed out now and must choose a new password at next sign-in. This also unlocks the account.'}
      onClose={result ? () => {} : onClose}
      busy={busy || !!result}
      width={500}
    >
      {result ? (
        <TemporaryPasswordPanel username={account.username} password={result.temporaryPassword} onDone={onClose} />
      ) : (
        <>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn btn-primary" onClick={reset} disabled={busy}>{busy ? 'Generating…' : 'Generate new temporary password'}</button>
          </div>
        </>
      )}
    </Modal>
  )
}
