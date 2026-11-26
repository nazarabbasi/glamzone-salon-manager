/**
 * Settings → Account recovery (Super Admin only).
 *
 *  - Recovery email: where password-reset emails go. Changing it needs the current password and a
 *    six-digit code sent to the NEW address; the old address is told about the change.
 *  - Sending account: the salon's dedicated Gmail account (address + Google App Password) Glamzone
 *    sends from. Changing it needs the current password; it is checked by signing in to Gmail.
 *    "Send test email" proves delivery end to end.
 *  - Recovery key: create a replacement (current password; the old key stops working; CNIC protection
 *    is re-sealed with the new key, never destroyed).
 * Nothing here shows or returns the App Password.
 */
import { useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import PasswordInput from '../../components/PasswordInput'
import { useToast } from '../../components/Toast'
import { useLoad } from '../../lib/useLoad'
import { RegenerateRecoveryKeyModal } from '../../layout/AppLayout'

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' }) : '—')

export default function AccountRecoverySettings() {
  const toast = useToast()
  const info = useLoad(() => window.api.auth.recoveryEmail(), [])
  const [dialog, setDialog] = useState(null) // 'email' | 'mail' | 'key'
  const [testing, setTesting] = useState(false)
  const d = info.data

  async function sendTest() {
    setTesting(true)
    try {
      const r = await window.api.auth.sendTestEmail()
      toast.success(`Test email sent to ${r.sentTo}. Check that it arrived (and the spam folder).`)
    } catch (err) {
      toast.error(err.message)
    } finally {
      setTesting(false)
    }
  }

  return (
    <>
      {info.error && <div className="alert alert-error">{info.error}</div>}
      <section className="card">
        <div className="settings-row">
          <div className="grow">
            <h3><Icon name="mail" size={16} /> Recovery email</h3>
            <p>Password-reset emails (a six-digit code, valid once for 20 minutes) are sent here.</p>
            <div className="row-gap" style={{ marginTop: 10 }}>
              <span className="cell-strong">{d?.email ?? (info.loading ? 'Loading…' : 'Not set')}</span>
              {d?.verifiedAt && <span className="badge badge-success">Verified {when(d.verifiedAt)}</span>}
            </div>
          </div>
          <button className="btn" onClick={() => setDialog('email')} disabled={!d}>Change email</button>
        </div>
        <div className="settings-row">
          <div className="grow">
            <h3><Icon name="shield" size={16} /> Sending account (Gmail)</h3>
            <p>The salon’s dedicated Gmail account Glamzone sends emails from, as “Glamzone Salon Manager”, using a Google App Password.</p>
            <div className="row-gap" style={{ marginTop: 10 }}>
              {d?.mail?.configured ? (
                <>
                  <span className="cell-strong">{d.mail.address}</span>
                  <span className="badge badge-success">Connected</span>
                  {d.mail.savedAt && <span className="muted-text small">since {when(d.mail.savedAt)}</span>}
                </>
              ) : (
                <span className="badge badge-warning">Not connected — password-reset emails cannot be sent</span>
              )}
            </div>
          </div>
          <div className="row-gap">
            <button className="btn" onClick={sendTest} disabled={testing || !d?.mail?.configured || !d?.email}>
              <Icon name="mail" size={15} /> {testing ? 'Sending…' : 'Send test email'}
            </button>
            <button className="btn" onClick={() => setDialog('mail')} disabled={!d}>{d?.mail?.configured ? 'Change account' : 'Connect account'}</button>
          </div>
        </div>
        <div className="settings-row">
          <div className="grow">
            <h3><Icon name="key" size={16} /> Recovery key</h3>
            <p>
              Resets the owner password without email and unlocks protected CNIC records after a restore on another computer. It was shown once
              when created and cannot be displayed again. Creating a new key makes the old one stop working; CNIC protection moves to the new key.
            </p>
          </div>
          <button className="btn" onClick={() => setDialog('key')}>Create new recovery key</button>
        </div>
      </section>

      <details className="card more-details-card">
        <summary>How Glamzone keeps these details safe</summary>
        <ul className="bullet-list small">
          <li>The App Password is encrypted with Windows data protection (DPAPI) for this Windows user and stored in Glamzone’s data folder on this computer — never in the database, backups, logs, screenshots or the screen.</li>
          <li>The app windows never receive it: emails are sent by Glamzone’s background process over an encrypted connection to Gmail (smtp.gmail.com, port 465, TLS).</li>
          <li>Limitation: anyone who can sign in to this Windows account could, with technical skill, use the stored App Password to send email from the salon’s Gmail. Use a dedicated Gmail account, keep Windows protected with a password, and revoke the App Password in your Google Account if the computer is lost.</li>
          <li>Reset codes are stored only as scrambled hashes, expire after 20 minutes and work once. Resetting the password never changes the recovery key or the CNIC encryption.</li>
        </ul>
      </details>

      {dialog === 'email' && <ChangeEmailModal current={d?.email} onClose={() => setDialog(null)} onDone={() => (setDialog(null), info.reload())} />}
      {dialog === 'mail' && <ChangeMailAccountModal current={d?.mail} onClose={() => setDialog(null)} onDone={() => (setDialog(null), info.reload())} />}
      {dialog === 'key' && <RegenerateRecoveryKeyModal onClose={() => setDialog(null)} />}
    </>
  )
}

function ChangeEmailModal({ current, onClose, onDone }) {
  const toast = useToast()
  const [step, setStep] = useState('details')
  const [form, setForm] = useState({ currentPassword: '', newEmail: '', code: '' })
  const [sentTo, setSentTo] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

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

  return (
    <Modal title="Change recovery email" subtitle={current ? `Currently ${current}` : null} onClose={onClose} busy={busy} width={500}>
      {error && <div className="alert alert-error">{error}</div>}
      {step === 'details' ? (
        <form onSubmit={(e) => (e.preventDefault(), run(async () => {
          const r = await window.api.auth.startEmailChange({ currentPassword: form.currentPassword, newEmail: form.newEmail })
          setSentTo(r.sentTo)
          setStep('code')
        }))} noValidate>
          <div className="field">
            <label htmlFor="ce-email">New recovery email</label>
            <input id="ce-email" type="email" className="input" value={form.newEmail} onChange={(e) => setForm({ ...form, newEmail: e.target.value })} autoFocus />
          </div>
          <div className="field">
            <label htmlFor="ce-pw">Your current password</label>
            <PasswordInput id="ce-pw" value={form.currentPassword} onChange={(v) => setForm({ ...form, currentPassword: v })} />
          </div>
          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" disabled={busy || !form.newEmail || !form.currentPassword}>{busy ? 'Sending code…' : 'Send code to new email'}</button>
          </div>
        </form>
      ) : (
        <form onSubmit={(e) => (e.preventDefault(), run(async () => {
          await window.api.auth.confirmEmailChange({ code: form.code })
          toast.success('Recovery email changed. The old address was told about the change.')
          onDone()
        }))} noValidate>
          <p className="modal-message">Enter the six-digit code sent to {sentTo}. Outstanding reset emails stop working once the email is changed.</p>
          <div className="field" style={{ marginTop: 14 }}>
            <label htmlFor="ce-code">Code</label>
            <input id="ce-code" className="input code-input" inputMode="numeric" maxLength={7} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/[^\d ]/g, '') })} autoFocus />
          </div>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setStep('details')}>Back</button>
            <button className="btn btn-primary" disabled={busy || form.code.replace(/\s/g, '').length !== 6}>{busy ? 'Checking…' : 'Confirm new email'}</button>
          </div>
        </form>
      )}
    </Modal>
  )
}

function ChangeMailAccountModal({ current, onClose, onDone }) {
  const toast = useToast()
  const [form, setForm] = useState({ currentPassword: '', address: current?.address ?? '', appPassword: '' })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function save(e) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await window.api.auth.changeMailAccount(form)
      toast.success('Sending account connected. Use “Send test email” to check delivery.')
      onDone()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={current?.configured ? 'Change sending account' : 'Connect sending account'} subtitle="Glamzone signs in to Gmail to check the details before saving them." onClose={onClose} busy={busy} width={540}>
      <form onSubmit={save} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="auth-note">
          Use the salon’s dedicated Gmail account with 2-Step Verification on, and a Google <strong>App Password</strong> (Google Account → Security →
          App passwords) — never the account’s normal password.
        </div>
        <div className="field">
          <label htmlFor="ma-address">Gmail address</label>
          <input id="ma-address" type="email" className="input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} autoFocus />
        </div>
        <div className="field">
          <label htmlFor="ma-pass">Google App Password</label>
          <PasswordInput id="ma-pass" value={form.appPassword} onChange={(v) => setForm({ ...form, appPassword: v })} autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="ma-pw">Your Glamzone password</label>
          <PasswordInput id="ma-pw" value={form.currentPassword} onChange={(v) => setForm({ ...form, currentPassword: v })} />
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !form.address || !form.appPassword || !form.currentPassword}>{busy ? 'Checking with Gmail…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  )
}
