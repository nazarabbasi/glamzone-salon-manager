/**
 * Super Admin: fingerprint consent, guided enrolment, removal.
 * No fingerprint image or template ever reaches this screen — only names, fingers and quality numbers.
 */
import { useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useLoad } from '../../lib/useLoad'
import { useToast } from '../../components/Toast'
import EnrolModal from './EnrolModal'

const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric' }) : '—')

export default function FingerprintsTab() {
  const toast = useToast()
  const ov = useLoad(() => window.api.fingerprints.overview(), [])
  const [consentFor, setConsentFor] = useState(null)
  const [enrolFor, setEnrolFor] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [withdrawing, setWithdrawing] = useState(null)
  const [busy, setBusy] = useState(false)
  const d = ov.data

  async function removeLeftovers() {
    setBusy(true)
    try {
      const r = await window.api.fingerprints.removeLeftovers()
      toast.success(`${r.removed} leftover fingerprint${r.removed === 1 ? '' : 's'} deleted from this computer.`)
      ov.reload()
    } catch (err) {
      toast.error(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="alert alert-warning" role="note">
        <strong>Validation in progress.</strong> The match threshold and enrolment quality settings are provisional. Do not enrol the salon’s
        real staff until fingerprint validation (G1 and G2) is complete — use volunteers for testing.
      </div>
      {ov.error && <div className="alert alert-error">{ov.error}</div>}
      {d?.leftoverFingers > 0 && (
        <div className="alert alert-info alert-row">
          <span>
            {d.leftoverFingers} leftover fingerprint{d.leftoverFingers === 1 ? ' is' : 's are'} stored on this computer but not used by any
            enrolment (usually after restoring an older backup). They are kept in case you restore a newer backup.
          </span>
          <button className="btn btn-sm" onClick={removeLeftovers} disabled={busy}>Remove leftover fingerprints</button>
        </div>
      )}
      <div className="table-wrap">
        <table className="table" id="fp-table">
          <thead>
            <tr><th>Employee</th><th>Consent</th><th>Enrolled fingers</th><th className="col-actions" /></tr>
          </thead>
          <tbody>
            {!d && <tr><td colSpan={4} className="table-empty">Loading…</td></tr>}
            {d && !d.staff.length && <tr><td colSpan={4} className="table-empty">No employees yet. Add employees under Staff &amp; Accounts.</td></tr>}
            {d?.staff.map((s) => (
              <tr key={s.id} className={s.active ? '' : 'row-muted'}>
                <td className="cell-strong">
                  {s.name}
                  {!s.active && <span className="badge badge-neutral badge-inline">Inactive</span>}
                </td>
                <td>
                  {s.consentGivenAt ? (
                    <span className="badge badge-success" title={`Recorded ${fmt(s.consentGivenAt)}`}>Given {fmt(s.consentGivenAt)}</span>
                  ) : (
                    <span className="badge badge-neutral">Not recorded</span>
                  )}
                </td>
                <td>
                  {!s.fingers.length && <span className="muted-text">None</span>}
                  <div className="finger-list">
                    {s.fingers.map((f) => (
                      <div key={f.id} className="finger-item">
                        <Icon name="fingerprint" size={15} />
                        <span className="cell-strong">{f.label}</span>
                        <span className="cell-sub-muted">
                          {fmt(f.enrolledAt)} · agreement {Math.round(f.quality.minAgreement)} · test {Math.round(f.quality.testScore)}
                        </span>
                        {f.needsReenrolment && <span className="badge badge-warning badge-inline" title="This fingerprint's data is not on this computer (e.g. after restoring onto another computer). Remove it and enrol again.">Needs re-enrolment</span>}
                        {s.active && (
                          <button className="btn btn-sm btn-danger" onClick={() => setRemoving({ ...f, employee: s.name })}>Remove</button>
                        )}
                      </div>
                    ))}
                  </div>
                </td>
                <td className="col-actions">
                  {s.active && (
                    <div className="row-actions">
                      {!s.consentGivenAt && <button className="btn btn-sm btn-primary" onClick={() => setConsentFor(s)}>Record consent</button>}
                      {s.consentGivenAt && s.fingers.length < 2 && (
                        <button className="btn btn-sm btn-primary" onClick={() => setEnrolFor(s)}><Icon name="plus" size={14} /> Enrol finger</button>
                      )}
                      {s.consentGivenAt && <button className="btn btn-sm" onClick={() => setWithdrawing(s)}>Withdraw consent</button>}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Up to two fingers per employee. Fingerprint images are never stored; only an encrypted template is kept on this computer, separate from the
        database and never included in backups. After restoring onto another computer, fingerprints must be enrolled again.
      </p>

      {consentFor && (
        <ConsentModal
          employee={consentFor}
          text={d.consentText}
          onClose={() => setConsentFor(null)}
          onDone={() => {
            toast.success(`Consent recorded for ${consentFor.name}.`)
            setConsentFor(null)
            ov.reload()
          }}
        />
      )}
      {enrolFor && (
        <EnrolModal
          employee={enrolFor}
          fingers={d.fingers}
          taken={enrolFor.fingers.map((f) => f.finger)}
          onClose={(changed) => {
            setEnrolFor(null)
            if (changed) ov.reload()
          }}
        />
      )}
      {removing && (
        <RemoveModal
          finger={removing}
          onClose={() => setRemoving(null)}
          onDone={() => {
            toast.success(`${removing.label} removed for ${removing.employee}.`)
            setRemoving(null)
            ov.reload()
          }}
        />
      )}
      {withdrawing && (
        <WithdrawModal
          employee={withdrawing}
          onClose={() => setWithdrawing(null)}
          onDone={(r) => {
            toast.success(`Consent withdrawn for ${withdrawing.name}. ${r.fingersRemoved} fingerprint${r.fingersRemoved === 1 ? '' : 's'} deleted.`)
            setWithdrawing(null)
            ov.reload()
          }}
        />
      )}
    </div>
  )
}

function ConsentModal({ employee, text, onClose, onDone }) {
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  async function save() {
    setBusy(true)
    setError(null)
    try {
      await window.api.fingerprints.recordConsent({ staffId: employee.id })
      onDone()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Fingerprint consent — ${employee.name}`}
      onClose={onClose}
      busy={busy}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" id="consent-save" onClick={save} disabled={busy || !agreed}>{busy ? 'Saving…' : 'Record consent'}</button>
        </>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      <p className="muted small">Read this to the employee and record their consent before enrolling a fingerprint.</p>
      <blockquote className="consent-text">{text}</blockquote>
      <label className="checkbox">
        <input type="checkbox" id="consent-agree" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>{employee.name} has read or heard this and agrees.</span>
      </label>
    </Modal>
  )
}

function RemoveModal({ finger, onClose, onDone }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  async function remove() {
    setBusy(true)
    setError(null)
    try {
      await window.api.fingerprints.remove({ enrollmentId: finger.id, reason: reason || null })
      onDone()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Remove ${finger.label} — ${finger.employee}?`}
      onClose={onClose}
      busy={busy}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-danger-solid" id="remove-finger" onClick={remove} disabled={busy}>{busy ? 'Removing…' : 'Remove fingerprint'}</button>
        </>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      <p className="modal-message">
        The encrypted fingerprint data and its key are deleted from this computer immediately. Restoring an older backup will not bring it back.
        Attendance history is kept.
      </p>
      <div className="field">
        <label htmlFor="remove-reason">Reason (optional)</label>
        <input id="remove-reason" className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  )
}

function WithdrawModal({ employee, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  async function withdraw() {
    setBusy(true)
    setError(null)
    try {
      onDone(await window.api.fingerprints.withdrawConsent({ staffId: employee.id }))
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Withdraw fingerprint consent — ${employee.name}?`}
      onClose={onClose}
      busy={busy}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-danger-solid" id="withdraw-consent" onClick={withdraw} disabled={busy}>{busy ? 'Working…' : 'Withdraw consent'}</button>
        </>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      <p className="modal-message">
        All of {employee.name}’s enrolled fingerprints are deleted from this computer. They can no longer check in by fingerprint. Their
        attendance history is kept.
      </p>
    </Modal>
  )
}
