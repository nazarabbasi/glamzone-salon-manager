/**
 * Backup & Restore (Super Admin only). The backend refuses every request from an Admin.
 *
 * Backups go to this computer and, if chosen, to a USB / external drive. Folders and files are
 * chosen in Windows dialogs opened by the main process; this screen never sends a path.
 * There is no button to delete a backup: only the automatic clean-up removes old automatic ones.
 */
import { useEffect, useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatDate, formatTime } from '../../lib/dates'

const when = (iso) => (iso ? `${formatDate(iso)}, ${formatTime(iso)}` : '—')
const size = (b) => (!Number.isFinite(b) ? '—' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)
const n = (v) => (v === null || v === undefined ? '—' : v.toLocaleString())

export default function BackupsPage() {
  const toast = useToast()
  const { handleAuthError } = useAuth()
  const status = useLoad(() => window.api.backups.status(), [])
  const list = useLoad(() => window.api.backups.list(), [])
  const [busy, setBusy] = useState(null)
  const [restoring, setRestoring] = useState(null) // { id, location } | { fromFile: true }
  const s = status.data
  const reload = () => (status.reload(), list.reload())

  async function run(label, fn, success) {
    setBusy(label)
    try {
      const r = await fn()
      if (success) {
        const msg = typeof success === 'function' ? success(r) : success
        if (msg) toast.success(msg)
      }
      return r
    } catch (err) {
      if (!handleAuthError(err)) toast.error(err.message)
      return null
    } finally {
      setBusy(null)
      reload()
    }
  }

  const backupNow = () =>
    run('backup', () => window.api.backups.backupNow(), (r) =>
      r.external === 'saved' ? 'Backup saved on this computer and on the external drive.' : r.external === 'not connected' ? 'Backup saved on this computer. The external drive is not connected.' : r.external.startsWith('failed') ? `Backup saved on this computer. External drive: ${r.external}.` : 'Backup saved on this computer.'
    )
  const chooseExternal = () => run('external', () => window.api.backups.chooseExternal(), (r) => (r.chosen ? `Backups will also be saved in ${r.dir}.` : null))
  const clearExternal = () => run('external', () => window.api.backups.clearExternal(), 'Backups are now saved on this computer only. Existing files on the drive were not touched.')
  const setAuto = (enabled) => run('auto', () => window.api.backups.setAuto({ enabled }), enabled ? 'Automatic backups turned on.' : 'Automatic backups turned off.')
  const verify = (id, location) => run(`verify:${id}:${location}`, () => window.api.backups.verify({ id, location }), (r) => (r.ok ? 'Backup checked: it is complete and usable.' : null))

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Backup &amp; Restore</h1>
          <p className="muted">Copies of all Glamzone data, kept on this computer and on a USB drive. Everything stays offline.</p>
        </div>
        <div className="row-gap">
          <button className="btn" onClick={() => setRestoring({ fromFile: true })} disabled={!!busy}>
            <Icon name="download" size={16} /> Restore from a file…
          </button>
          <button className="btn btn-primary" onClick={backupNow} disabled={!!busy || !!s?.busy}>
            <Icon name="shield" size={16} /> {busy === 'backup' ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
      </div>

      <div className="alert alert-warning backup-warning">
        <Icon name="alertTriangle" size={16} /> {s?.warning ?? 'Backup files contain sensitive customer and business information. Keep external backup drives in a secure location and do not share them with unauthorized people.'}
      </div>
      {status.error && <div className="alert alert-error">{status.error}</div>}
      {s?.lastFailure && (
        <div className="alert alert-error">
          <strong>Last backup problem ({when(s.lastFailure.at)}):</strong> {s.lastFailure.message}
        </div>
      )}

      {s && (
        <div className="grid-2 backup-cards">
          <section className="card">
            <div className="cell-strong"><Icon name="box" size={16} /> This computer</div>
            <dl className="kv backup-kv">
              <dt>Last good backup</dt>
              <dd>{s.lastBackup ? `${when(s.lastBackup.createdAt)} · ${s.lastBackup.kindLabel}` : 'None yet'}</dd>
              <dt>Folder</dt>
              <dd className="path">{s.localDir}</dd>
            </dl>
            <label className="checkbox" style={{ marginTop: 14 }}>
              <input type="checkbox" checked={s.autoEnabled} disabled={!!busy} onChange={(e) => setAuto(e.target.checked)} />
              <span>Automatic backups: on the first start each day and when Glamzone is closed</span>
            </label>
            {s.reminders.noRecentBackup && <p className="hint text-danger" style={{ marginTop: 8 }}>No backup in the last 3 days. Press “Back up now”.</p>}
          </section>

          <section className="card">
            <div className="cell-strong"><Icon name="download" size={16} /> USB / external drive</div>
            {!s.external.configured && (
              <>
                <p className="muted small">Not set up. Choose a folder on a USB drive so a copy of every backup is kept away from this computer.</p>
                <button className="btn" onClick={chooseExternal} disabled={!!busy}>Choose USB folder…</button>
              </>
            )}
            {s.external.configured && (
              <>
                <dl className="kv backup-kv">
                  <dt>Status</dt>
                  <dd>
                    {s.external.available ? <span className="badge badge-success">Connected</span> : <span className="badge badge-warning">Not connected</span>}
                  </dd>
                  <dt>Folder</dt>
                  <dd className="path">{s.external.dir}</dd>
                  <dt>Last USB backup</dt>
                  <dd>{when(s.external.lastBackupAt)}</dd>
                </dl>
                {s.external.relocatedFrom && <p className="hint">The drive now has another letter; Glamzone found it automatically.</p>}
                {!s.external.available && (
                  <p className="hint text-danger">
                    The drive is not connected{s.external.missingSince ? ` (since ${when(s.external.missingSince)})` : ''}. Backups are still saved on this computer. Connect the drive, or choose the folder again.
                  </p>
                )}
                {s.reminders.externalOverdue && <p className="hint text-danger">No USB backup for more than 7 days.</p>}
                <div className="row-gap" style={{ marginTop: 12 }}>
                  <button className="btn btn-sm" onClick={chooseExternal} disabled={!!busy}>{s.external.available ? 'Change folder…' : 'Choose the folder again…'}</button>
                  <button className="btn btn-sm" onClick={clearExternal} disabled={!!busy}>Stop using this drive</button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      <div className="subsection-title">Backups</div>
      <p className="muted small">
        Kept automatically: the latest automatic backup of each of the last 14 days, 8 weeks and 12 months. Manual backups and the safety
        backups made before upgrades, updates and restores are never removed automatically. There is no way to delete backups from Glamzone.
      </p>
      {list.error && <div className="alert alert-error">{list.error}</div>}
      <div className="table-wrap">
        <table className="table backup-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Saved on</th>
              <th className="num">Size</th>
              <th>Check</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!list.data && list.loading && <tr><td colSpan={6} className="table-empty">Loading…</td></tr>}
            {list.data?.length === 0 && <tr><td colSpan={6} className="table-empty">No backups yet. Press “Back up now”.</td></tr>}
            {list.data?.map((b) => {
              const locs = Object.entries(b.locations)
              const bad = locs.some(([, l]) => !l.good)
              const best = b.locations.local?.good ? 'local' : b.locations.external?.good ? 'external' : null
              return (
                <tr key={b.id} data-backup={b.id}>
                  <td className="nowrap">
                    <div className="cell-strong">{formatDate(b.createdAt)}</div>
                    <div className="cell-sub-muted">{formatTime(b.createdAt)}</div>
                  </td>
                  <td>
                    <div>{b.kindLabel}</div>
                    <div className="cell-sub-muted">
                      {b.protected ? 'Kept permanently' : 'Automatic clean-up'}
                      {b.createdBy ? ` · by ${b.createdBy}` : ''}
                      {b.otherInstallation ? ' · from another installation' : ''}
                    </div>
                  </td>
                  <td>
                    <div className="badge-group">
                      {b.locations.local && <span className={`badge ${b.locations.local.good ? 'badge-neutral' : 'badge-danger'}`}>This computer</span>}
                      {b.locations.external && <span className={`badge ${b.locations.external.good ? 'badge-accent' : 'badge-danger'}`}>USB drive</span>}
                    </div>
                  </td>
                  <td className="num nowrap">{size(b.sizeBytes)}</td>
                  <td>
                    {bad ? <span className="badge badge-danger">Problem found</span> : <span className="badge badge-success">OK</span>}
                    <div className="cell-sub-muted">{locs.map(([, l]) => l.lastCheck?.at).filter(Boolean).sort().at(-1) ? `Checked ${formatDate(locs.map(([, l]) => l.lastCheck?.at).filter(Boolean).sort().at(-1))}` : ''}</div>
                  </td>
                  <td className="nowrap backup-actions">
                    {locs.map(([loc]) => (
                      <button key={loc} className="btn btn-sm" disabled={!!busy} onClick={() => verify(b.id, loc)} title={`Check the copy on ${loc === 'local' ? 'this computer' : 'the USB drive'}`}>
                        {busy === `verify:${b.id}:${loc}` ? 'Checking…' : locs.length > 1 ? `Check ${loc === 'local' ? 'PC' : 'USB'}` : 'Check'}
                      </button>
                    ))}
                    <button className="btn btn-sm" disabled={!!busy || !best} onClick={() => setRestoring({ id: b.id, location: best })}>Restore…</button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {restoring && <RestoreDialog source={restoring} onClose={() => (setRestoring(null), reload())} />}
    </div>
  )
}

function RestoreDialog({ source, onClose }) {
  const { handleAuthError, endSession } = useAuth()
  const [step, setStep] = useState('checking') // checking | problems | confirm | running | failed
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState(null)
  const [password, setPassword] = useState('')
  const [typed, setTyped] = useState('')
  const [otherOk, setOtherOk] = useState(false)

  // Check the chosen backup once when the dialog opens (nothing is changed by this).
  useEffect(() => {
    let live = true
    window.api.backups
      .prepareRestore(source)
      .then((p) => {
        if (!live) return
        if (!p.chosen) return onClose()
        setPreview(p)
        setStep(p.ok ? 'confirm' : 'problems')
      })
      .catch((err) => {
        if (!live || handleAuthError(err)) return
        setError(err.message)
        setStep('failed')
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function restore() {
    setStep('running')
    setError(null)
    try {
      const r = await window.api.backups.confirmRestore({ token: preview.token, password, confirmText: typed, confirmOtherInstallation: preview.otherInstallation ? otherOk : undefined })
      endSession(`The backup from ${when(r.backupCreatedAt)} was restored. Everyone has been signed out — please sign in again (with the password from that time).`)
    } catch (err) {
      if (handleAuthError(err)) return
      setError(err.message)
      setStep(err.code === 'VALIDATION' ? 'confirm' : 'failed')
    }
  }

  const b = preview?.backup
  const c = preview?.current
  const canRestore = password && typed === 'RESTORE' && (!preview?.otherInstallation || otherOk)
  const busy = step === 'running' || step === 'checking'
  return (
    <Modal
      title="Restore a backup"
      subtitle={b ? `${b.kindLabel} · ${when(b.createdAt)}` : 'Checking the backup…'}
      onClose={onClose}
      busy={busy}
      width={640}
      footer={
        step === 'confirm' ? (
          <>
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn btn-danger" disabled={!canRestore} onClick={restore}>Restore this backup</button>
          </>
        ) : step === 'running' || step === 'checking' ? null : (
          <button className="btn" onClick={onClose}>Close</button>
        )
      }
    >
      {step === 'checking' && <p className="muted-text">Checking the backup (checksum and full database check)…</p>}
      {step === 'running' && (
        <div className="alert alert-info">
          <strong>Restoring… do not close Glamzone.</strong> A safety backup of the current data is being made first.
        </div>
      )}
      {error && <div className="alert alert-error">{error}</div>}
      {step === 'problems' && preview && (
        <>
          <div className="alert alert-error">
            <strong>This backup cannot be restored.</strong> Nothing has been changed.
            <ul className="verify-issues">{preview.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          </div>
          <p className="small muted-text">File: {b?.fileName}</p>
        </>
      )}
      {step === 'confirm' && preview && (
        <>
          {preview.otherInstallation && (
            <div className="alert alert-warning">
              <strong>This backup came from {preview.unknownInstallation ? 'an unknown or older installation' : 'another Glamzone installation'}</strong>
              {b.salonName ? ` (${b.salonName})` : ''}, for example another computer. Restoring it replaces all data on this computer with that installation’s data.
              This computer keeps its own identity and backup settings.
            </div>
          )}
          <table className="table restore-compare">
            <thead>
              <tr>
                <th />
                <th className="num">In the backup</th>
                <th className="num">Now</th>
              </tr>
            </thead>
            <tbody>
              {[['Customers', 'customers'], ['Visits', 'visits'], ['Payments', 'payments'], ['Products', 'products'], ['User accounts', 'users'], ['Activity records', 'activity']].map(([label, k]) => (
                <tr key={k}>
                  <td>{label}</td>
                  <td className="num">{n(b.counts[k])}</td>
                  <td className="num">{n(c.counts[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="kv backup-kv">
            <dt>Backup date</dt>
            <dd>{when(b.createdAt)}</dd>
            <dt>File</dt>
            <dd className="path">{b.fileName}</dd>
            <dt>Checksum</dt>
            <dd>{b.checksum}</dd>
            {b.appVersion && (<><dt>Glamzone version</dt><dd>{b.appVersion}</dd></>)}
          </dl>
          {preview.willUpgrade && <p className="hint">This backup is from an older version of Glamzone. It will be upgraded after restoring.</p>}
          <div className="alert alert-warning" style={{ marginTop: 12 }}>
            Everything returns to how it was on <strong>{when(b.createdAt)}</strong>. <strong>User accounts and passwords also return to their state on that date.</strong> Everyone
            will be signed out. Before anything is replaced, a checked safety backup of the current data is made automatically. If the restore fails, the current data
            is put back automatically.
          </div>
          {preview.otherInstallation && (
            <label className="checkbox" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={otherOk} onChange={(e) => setOtherOk(e.target.checked)} />
              <span>I understand this backup came from another installation and want to restore it.</span>
            </label>
          )}
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="restore-password">Your password</label>
            <input id="restore-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="restore-confirm">Type RESTORE to confirm</label>
            <input id="restore-confirm" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
        </>
      )}
    </Modal>
  )
}
