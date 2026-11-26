/**
 * Displays a freshly generated owner recovery key exactly once.
 * The key lives only in this component's memory; it is never stored by the UI.
 *
 * Ways to keep it (all at the owner's request, none automatic):
 *   Copy · Save as text file · Save as PDF (branded A4) · Print (Windows print dialog — choose a printer)
 * The main process re-checks that the key is the one just created before saving or printing it.
 * The owner must confirm it has been stored safely before continuing.
 */
import { useState } from 'react'
import Icon from './Icon'

/** Fallback for when the async Clipboard API is unavailable (e.g. window not focused). */
function legacyCopy(text) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}

export default function RecoveryKeyPanel({ recoveryKey, onDone, doneLabel = 'Continue' }) {
  const [saved, setSaved] = useState(false)
  const [status, setStatus] = useState(null) // { kind, text }
  const [busy, setBusy] = useState(null)
  const [createdOn] = useState(() => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))
  const [kept, setKept] = useState({}) // which ways were used: copy / txt / pdf / print

  async function copy() {
    let ok = false
    try {
      await navigator.clipboard.writeText(recoveryKey)
      ok = true
    } catch {
      ok = legacyCopy(recoveryKey)
    }
    if (ok) setKept((k) => ({ ...k, copy: true }))
    setStatus(ok ? { kind: 'success', text: 'Copied. Paste it somewhere private — not in an email or chat.' } : { kind: 'error', text: 'Could not copy automatically — save it as a file or print it instead.' })
  }

  async function act(kind, call, done) {
    setBusy(kind)
    setStatus(null)
    try {
      const r = await call()
      if (r?.saved || r?.printed) {
        setKept((k) => ({ ...k, [kind]: true }))
        setStatus({ kind: 'success', text: done(r) })
      }
    } catch (err) {
      setStatus({ kind: 'error', text: err.message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div>
      <div className="alert alert-warning">
        <strong>Save this recovery key now.</strong> It is shown only once. Glamzone keeps only a scrambled form and can never show it again.
      </div>

      <div className="recovery-key" aria-label="Recovery key">
        {recoveryKey.split('-').map((g, i) => (
          <span key={i}>{g}</span>
        ))}
      </div>
      <p className="hint" style={{ textAlign: 'center' }}>Created {createdOn}. If you copy it by hand, write this date next to it.</p>

      <div className="recovery-actions">
        <button type="button" className="btn" onClick={copy}>
          <Icon name={kept.copy ? 'check' : 'copy'} /> Copy
        </button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => act('txt', () => window.api.auth.saveRecoveryKeyFile({ recoveryKey }), (r) => `Saved ${r.fileName}.`)}>
          <Icon name={kept.txt ? 'check' : 'download'} /> {busy === 'txt' ? 'Saving…' : 'Save as text file'}
        </button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => act('pdf', () => window.api.auth.saveRecoveryKeyPdf({ recoveryKey }), (r) => `Saved ${r.fileName}.`)}>
          <Icon name={kept.pdf ? 'check' : 'download'} /> {busy === 'pdf' ? 'Saving…' : 'Save as PDF'}
        </button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => act('print', () => window.api.auth.printRecoveryKey({ recoveryKey }), () => 'Sent to the printer.')}>
          <Icon name={kept.print ? 'check' : 'printer'} /> {busy === 'print' ? 'Opening…' : 'Print'}
        </button>
      </div>
      {status && <div className={`alert alert-${status.kind === 'success' ? 'success' : 'error'} alert-tight`}>{status.text}</div>}

      <ul className="recovery-steps">
        <li>Keep it <strong>private and away from the salon computer</strong> — a printed copy at home, or the PDF on a USB drive kept safely.</li>
        <li>Do not email it, send it on WhatsApp or keep it in cloud storage. Anyone with this key can reset the owner password.</li>
        <li>Losing <strong>both</strong> the recovery email account and this key can make the owner password and protected CNIC records permanently inaccessible.</li>
      </ul>

      <label className="checkbox">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I have stored my recovery key somewhere safe and private.</span>
      </label>

      <button className="btn btn-primary btn-block" disabled={!saved} onClick={onDone}>
        {doneLabel}
      </button>
    </div>
  )
}
