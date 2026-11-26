/**
 * Shows a freshly generated temporary Admin password exactly once.
 * The password lives only in this component's memory; it is never stored by the UI and the
 * backend cannot show it again. The Admin must change it at first sign-in.
 */
import { useState } from 'react'
import Icon from './Icon'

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

export default function TemporaryPasswordPanel({ username, password, onDone }) {
  const [copied, setCopied] = useState(false)
  const [noted, setNoted] = useState(false)

  async function copy() {
    let ok = false
    try {
      await navigator.clipboard.writeText(password)
      ok = true
    } catch {
      ok = legacyCopy(password)
    }
    setCopied(ok)
  }

  return (
    <div className="temp-password">
      <div className="alert alert-warning">
        <strong>Shown only once.</strong> Give this temporary password to the person in private. Glamzone cannot show it again; if it is
        lost, reset the password to get a new one. They must choose their own password the first time they sign in.
      </div>
      <dl className="kv temp-password-kv">
        <dt>Username</dt>
        <dd className="mono">{username}</dd>
        <dt>Temporary password</dt>
        <dd>
          <span className="temp-password-value mono" aria-label="Temporary password">{password}</span>
        </dd>
      </dl>
      <div className="recovery-actions">
        <button type="button" className="btn" onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} /> {copied ? 'Copied' : 'Copy password'}
        </button>
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={noted} onChange={(e) => setNoted(e.target.checked)} />
        <span>I have noted the temporary password.</span>
      </label>
      <button className="btn btn-primary btn-block" disabled={!noted} onClick={onDone}>
        Done
      </button>
    </div>
  )
}
