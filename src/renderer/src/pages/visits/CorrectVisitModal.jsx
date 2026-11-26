/**
 * Correct a visit: customer, services (add/remove/change) and staff per service.
 * A reason is required. No prices are shown or sent; the backend re-prices only
 * changed/added services and keeps the original price on unchanged ones.
 */
import { useState } from 'react'
import Modal from '../../components/Modal'
import Icon from '../../components/Icon'
import { CustomerPicker, ServicePicker } from './pickers'
import { useAuth } from '../../context/AuthContext'
import { useToast } from '../../components/Toast'
import { useLoad } from '../../lib/useLoad'

let seq = 1

export default function CorrectVisitModal({ visit, onClose, onSaved }) {
  const toast = useToast()
  const { handleAuthError } = useAuth()
  const [customer, setCustomer] = useState({ id: visit.customerId, fullName: visit.customerName, phone: visit.customerPhone })
  const [changingCustomer, setChangingCustomer] = useState(false)
  const [addingService, setAddingService] = useState(false)
  const [lines, setLines] = useState(() =>
    visit.services.map((s) => ({
      key: seq++,
      lineId: s.id,
      serviceId: s.serviceId,
      serviceName: s.serviceName,
      staffId: String(s.staffId ?? ''),
      originalStaffId: String(s.staffId ?? ''),
      originalStaffName: s.staffName
    }))
  )
  const [notes, setNotes] = useState(visit.notes ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const staff = useLoad(() => window.api.staff.list({}), [])
  const services = useLoad(() => window.api.catalog.listServices({}), [])

  const setStaff = (key, staffId) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, staffId } : l)))
  const remove = (key) => setLines((ls) => ls.filter((l) => l.key !== key))
  const add = (s) => {
    setLines((ls) => [...ls, { key: seq++, serviceId: s.id, serviceName: s.name, staffId: '' }])
    setAddingService(false)
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const updated = await window.api.visits.correct({
        id: visit.id,
        reason,
        customerId: customer.id,
        notes: notes.trim() || undefined,
        services: lines.map((l) => ({ ...(l.lineId ? { lineId: l.lineId } : {}), serviceId: l.serviceId, staffId: Number(l.staffId) }))
      })
      toast.success('Visit corrected.')
      onSaved(updated)
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  const canSave = lines.length > 0 && lines.every((l) => l.staffId) && reason.trim() && !busy

  return (
    <Modal title="Correct visit" subtitle="Changes are recorded in the visit history with your name and reason." onClose={onClose} busy={busy} width={640}>
      {error && <div className="alert alert-error">{error}</div>}

      <div className="field">
        <label>Customer</label>
        {changingCustomer ? (
          <div className="correct-picker">
            <CustomerPicker onPick={(c) => (setCustomer(c), setChangingCustomer(false))} />
            <button className="link-button small" onClick={() => setChangingCustomer(false)}>Keep {customer.fullName}</button>
          </div>
        ) : (
          <div className="selected-customer">
            <div className="grow">
              <div className="cell-strong">{customer.fullName}</div>
              <div className="cell-sub-muted">{customer.phone || 'No phone'}</div>
            </div>
            <button className="btn btn-sm" onClick={() => setChangingCustomer(true)}>Change</button>
          </div>
        )}
      </div>

      <div className="field">
        <label>Services and staff</label>
        <ul className="line-list">
          {lines.map((l) => {
            // Only employees assigned to this service; the employee originally recorded on an
            // unchanged line may stay even if no longer assigned or active.
            const performers = (staff.data ?? []).filter((m) => m.serviceIds.includes(l.serviceId))
            const keepOriginal = l.lineId && l.originalStaffId && !performers.some((m) => String(m.id) === l.originalStaffId)
            return (
              <li key={l.key} className="line-item line-row">
                <div className="grow">
                  <div className="cell-strong">{l.serviceName}</div>
                  {!l.lineId && <div className="cell-sub-muted">Added in this correction</div>}
                </div>
                <select className={`select select-sm${l.staffId ? '' : ' select-missing'}`} value={l.staffId} onChange={(e) => setStaff(l.key, e.target.value)} aria-label={`Staff for ${l.serviceName}`}>
                  <option value="">{staff.data && performers.length === 0 && !keepOriginal ? 'No employee assigned to this service' : 'Who performed this?'}</option>
                  {keepOriginal && <option value={l.originalStaffId}>{l.originalStaffName ?? 'Previous staff'} (as recorded)</option>}
                  {performers.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                </select>
                <button className="icon-btn" onClick={() => remove(l.key)} aria-label={`Remove ${l.serviceName}`} disabled={lines.length === 1} title={lines.length === 1 ? 'A visit needs at least one service' : 'Remove'}>
                  <Icon name="x" size={16} />
                </button>
              </li>
            )
          })}
        </ul>
        {addingService ? (
          <div className="correct-picker">
            <ServicePicker services={services.data ?? []} loading={services.loading} onAdd={add} />
            <button className="link-button small" onClick={() => setAddingService(false)}>Close service list</button>
          </div>
        ) : (
          <button className="btn btn-sm" onClick={() => setAddingService(true)}><Icon name="plus" /> Add service</button>
        )}
      </div>

      <div className="field">
        <label htmlFor="cv-notes">Notes</label>
        <textarea id="cv-notes" className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="cv-reason">Reason for correction</label>
        <input id="cv-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong stylist selected" maxLength={300} />
      </div>

      <div className="form-actions">
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" onClick={save} disabled={!canSave}>{busy ? 'Saving…' : 'Save correction'}</button>
      </div>
    </Modal>
  )
}
