/**
 * CNIC security (Super Admin): whether CNICs can be used on this computer, and unlocking locked
 * CNICs — with a recovery key (today's, or the one in use when the backup was made) or with a
 * newer backup. If the recovery key is truly lost, a NEW CNIC key can be started for new entries;
 * nothing is deleted: CNICs under the earlier key stay encrypted and open again once unlocked.
 */
import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'
import PasswordInput from '../../components/PasswordInput'
import RecoveryKeyPanel from '../../components/RecoveryKeyPanel'
import { useAuth } from '../../context/AuthContext'
import { useToast } from '../../components/Toast'
import { RegenerateRecoveryKeyModal } from '../../layout/AppLayout'

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null)
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export default function CnicSecurityPanel({ status, onChanged, startUnlocking = false }) {
  const { refreshCnicKeyState } = useAuth()
  const toast = useToast()
  const [unlocking, setUnlocking] = useState(startUnlocking)
  const [startingNew, setStartingNew] = useState(false)
  const [makingKey, setMakingKey] = useState(false)
  if (!status) return null
  const after = async (msg) => {
    if (msg) toast.success(msg)
    setUnlocking(false)
    await refreshCnicKeyState()
    onChanged()
  }
  const keyDates = (status.lockedKeyDates ?? []).map(fmtDate).filter(Boolean)
  const whichKey = keyDates.length ? `the recovery key created on ${keyDates.join(' or ')}` : 'the recovery key in use when this data was backed up'
  const duplicates = status.duplicates?.length > 0 && (
    <div className="alert alert-warning">
      <strong>Same CNIC recorded twice:</strong> {status.duplicates.map((g) => g.join(' and ')).join('; ')}. Open the employee whose number is
      wrong and use “Correct CNIC”.
    </div>
  )

  if (status.state === 'setup-needed') {
    return (
      <div className="alert alert-warning alert-row">
        <span>
          <strong>CNIC storage is not set up yet.</strong> Create a new recovery key to start storing CNIC numbers. New employees cannot be
          added until then.
        </span>
        <button className="btn btn-sm btn-primary" onClick={() => setMakingKey(true)}>Create new recovery key</button>
        {makingKey && <RegenerateRecoveryKeyModal onClose={() => { setMakingKey(false); after() }} />}
      </div>
    )
  }

  if (status.state === 'ready') {
    return (
      <>
        <div className="cnic-status cnic-status-ok" role="status">
          <span className="badge badge-success">CNIC protection on</span>
          <span className="muted-text">
            CNIC numbers are encrypted{status.recoveryKeyCreatedAt ? `, protected by your recovery key created on ${fmtDate(status.recoveryKeyCreatedAt)}` : ''}.{' '}
            {status.missing > 0 ? `${plural(status.missing, 'employee')} ${status.missing === 1 ? 'has' : 'have'} no CNIC recorded yet.` : 'Every employee has a CNIC recorded.'}
          </span>
        </div>
        {status.lockedRecords > 0 && (
          <div className="alert alert-warning cnic-locked">
            <div className="alert-row">
              <span>
                <strong>{plural(status.lockedRecords, 'CNIC')} recorded under an earlier key {status.lockedRecords === 1 ? 'is' : 'are'} locked.</strong>{' '}
                {status.lockedRecords === 1 ? 'It is' : 'They are'} kept, encrypted, and open{status.lockedRecords === 1 ? 's' : ''} again with {whichKey}, or with a backup
                made while {status.lockedRecords === 1 ? 'it was' : 'they were'} readable.
              </span>
              {!unlocking && <button className="btn btn-sm" onClick={() => setUnlocking(true)}>Unlock</button>}
            </div>
            {unlocking && <UnlockForms onDone={(n) => after(n)} onCancel={() => setUnlocking(false)} />}
          </div>
        )}
        {duplicates}
      </>
    )
  }

  // locked
  return (
    <div className="alert alert-warning cnic-locked">
      <div className="alert-row">
        <span>
          <strong>CNIC access is locked on this computer.</strong> {plural(status.withCnic, 'recorded CNIC')} cannot be shown or checked, and new
          CNICs cannot be saved, until you unlock with {whichKey} (once).
        </span>
        {!unlocking && <button className="btn btn-sm btn-primary" onClick={() => setUnlocking(true)}>Unlock</button>}
      </div>
      {unlocking && <UnlockForms onDone={(n) => after(n)} onCancel={() => setUnlocking(false)} />}
      <button type="button" className="link-button small" onClick={() => setStartingNew(true)}>I no longer have that recovery key</button>
      {startingNew && (
        <StartNewKeyModal
          status={status}
          whichKey={whichKey}
          onClose={() => setStartingNew(false)}
          onDone={() => {
            setStartingNew(false)
            after('A new CNIC key is in use. Earlier CNICs are kept, locked.')
          }}
        />
      )}
    </div>
  )
}

function UnlockForms({ onDone, onCancel }) {
  const [mode, setMode] = useState('key') // key | backup
  return (
    <div className="cnic-unlock">
      <div className="segmented small" role="tablist">
        <button type="button" role="tab" aria-selected={mode === 'key'} className={mode === 'key' ? 'active' : ''} onClick={() => setMode('key')}>
          With a recovery key
        </button>
        <button type="button" role="tab" aria-selected={mode === 'backup'} className={mode === 'backup' ? 'active' : ''} onClick={() => setMode('backup')}>
          With a newer backup
        </button>
      </div>
      {mode === 'key' ? <UnlockWithKey onDone={onDone} onCancel={onCancel} /> : <UnlockWithBackup onDone={onDone} onCancel={onCancel} />}
    </div>
  )
}

function RecoveryKeyInput({ value, onChange, id = 'cnic-recovery-key' }) {
  return (
    <input
      id={id}
      className="input mono grow"
      placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
      aria-label="Recovery key"
      autoComplete="off"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoFocus
    />
  )
}

function UnlockWithKey({ onDone, onCancel }) {
  const [key, setKey] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await window.api.staff.unlockCnic({ recoveryKey: key })
      onDone('CNIC access unlocked on this computer.')
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <p className="hint">Your current recovery key, or the one that was in use when the backup was made.</p>
      {error && <div className="alert alert-error small">{error}</div>}
      <div className="row-gap">
        <RecoveryKeyInput value={key} onChange={setKey} />
        <button className="btn btn-primary" disabled={busy || !key.trim()}>{busy ? 'Checking…' : 'Unlock'}</button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  )
}

/**
 * A newer backup of this salon holds the same CNIC key, sealed with a recovery key the owner
 * still has. The backup is only read, never restored.
 */
function UnlockWithBackup({ onDone, onCancel }) {
  const [backups, setBackups] = useState(null)
  const [choice, setChoice] = useState('')
  const [key, setKey] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    window.api.backups.list().then(
      (list) => {
        if (!live) return
        const usable = list.filter((b) => b.schemaVersion >= 11 && (b.locations.local?.good || b.locations.external?.good))
        setBackups(usable)
        if (usable[0]) setChoice(`${usable[0].id}|${usable[0].locations.local?.good ? 'local' : 'external'}`)
        else setChoice('file')
      },
      () => live && (setBackups([]), setChoice('file'))
    )
    return () => {
      live = false
    }
  }, [])

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const [id, location] = choice.split('|')
      const res = await window.api.staff.unlockCnicFromBackup(choice === 'file' ? { recoveryKey: key, fromFile: true } : { recoveryKey: key, id, location })
      if (res.chosen === false) {
        setBusy(false)
        return
      }
      onDone('CNIC access unlocked using the backup.')
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <p className="hint">
        Choose a backup made <strong>after</strong> the data you are unlocking, and enter the recovery key that was in use when that backup was made
        (usually your current one). The backup is only read; nothing is restored.
      </p>
      {error && <div className="alert alert-error small">{error}</div>}
      <div className="field">
        <label htmlFor="cnic-unlock-backup">Backup</label>
        <select id="cnic-unlock-backup" className="select" value={choice} onChange={(e) => setChoice(e.target.value)} disabled={!backups}>
          {(backups ?? []).flatMap((b) =>
            ['local', 'external']
              .filter((loc) => b.locations[loc]?.good)
              .map((loc) => (
                <option key={`${b.id}|${loc}`} value={`${b.id}|${loc}`}>
                  {new Date(b.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} — {b.kindLabel} ({loc === 'local' ? 'this computer' : 'USB drive'})
                </option>
              ))
          )}
          <option value="file">Another backup file…</option>
        </select>
      </div>
      <div className="row-gap">
        <RecoveryKeyInput id="cnic-backup-recovery-key" value={key} onChange={setKey} />
        <button className="btn btn-primary" disabled={busy || !key.trim() || !choice}>{busy ? 'Checking…' : choice === 'file' ? 'Choose file and unlock' : 'Unlock'}</button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  )
}

/**
 * The recovery key that protects the current CNIC key is lost. Starts a new CNIC key (and a new
 * recovery key) for new entries. Nothing is deleted.
 */
function StartNewKeyModal({ status, whichKey, onClose, onDone }) {
  const { acknowledgeRecoveryKey } = useAuth()
  const [password, setPassword] = useState('')
  const [understood, setUnderstood] = useState(false)
  const [key, setKey] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await window.api.auth.regenerateRecoveryKey({ currentPassword: password, startNewCnicKey: true })
      setKey(res.recoveryKey)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  if (key) {
    return (
      <Modal title="Your new recovery key" onClose={() => {}} busy width={540}>
        <RecoveryKeyPanel
          recoveryKey={key}
          doneLabel="Done"
          onDone={() => {
            acknowledgeRecoveryKey()
            onDone()
          }}
        />
      </Modal>
    )
  }
  return (
    <Modal title="Start a new CNIC key" onClose={onClose} busy={busy} width={580}>
      <form onSubmit={submit} noValidate>
        <div className="alert alert-info">
          <p><strong>Nothing is deleted.</strong> What happens:</p>
          <ul className="bullet-list">
            <li>
              The {plural(status.withCnic, 'recorded CNIC')} stay{status.withCnic === 1 ? 's' : ''} in the database, encrypted, and keep{status.withCnic === 1 ? 's' : ''} showing
              their last four digits. They stay <strong>locked</strong> until the earlier key is unlocked — with {whichKey} if it turns up, with a backup
              of this salon that you can unlock, or on a computer where they were readable. Then they open again automatically.
            </li>
            <li>Glamzone creates a new CNIC key for new CNICs, and a new recovery key (shown once). The old recovery key stops working for owner password recovery.</li>
            <li>A locked CNIC can also be entered again with “Correct CNIC” on the employee’s profile.</li>
            <li>While the earlier key is locked, Glamzone cannot check new CNICs against the locked ones; any duplicates are reported once they are unlocked.</li>
          </ul>
        </div>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="newkey-pw">Your password</label>
          <PasswordInput id="newkey-pw" value={password} onChange={setPassword} autoFocus />
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          <span>I no longer have {whichKey}, and I understand the earlier CNICs stay locked until that key is unlocked.</span>
        </label>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !password || !understood}>{busy ? 'Creating…' : 'Start new CNIC key'}</button>
        </div>
      </form>
    </Modal>
  )
}
