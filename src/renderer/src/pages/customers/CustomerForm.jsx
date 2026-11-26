/**
 * Create / edit customer form with live duplicate warnings.
 *
 * While typing, similar existing customers are shown. Saving still goes through the
 * backend's own duplicate check; if it reports DUPLICATE, the user must either pick the
 * existing customer or explicitly confirm "this is a different person".
 */
import { useEffect, useState } from 'react'
import DuplicateMatches from './DuplicateMatches'
import { useDebounced } from '../../lib/useLoad'

const EMPTY = { fullName: '', phone: '', email: '', address: '', notes: '' }

export default function CustomerForm({ customer, onSaved, onUseExisting, onCancel, compact = false, submitLabel }) {
  const editing = !!customer
  // Front-desk accounts receive the phone number masked ("••••••••67"): the field starts empty and a
  // number typed there replaces the stored one; left empty, the stored number is kept (main process).
  const phoneHidden = editing && typeof customer.phone === 'string' && customer.phone.includes('•')
  const [form, setForm] = useState(() => (customer ? { ...EMPTY, ...pick(customer) } : EMPTY))
  const [liveMatches, setLiveMatches] = useState([])
  const [blockedMatches, setBlockedMatches] = useState(null) // from a DUPLICATE response
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }))
    if (k === 'fullName' || k === 'phone') setBlockedMatches(null)
  }

  const name = useDebounced(form.fullName, 300)
  const phone = useDebounced(form.phone, 300)
  useEffect(() => {
    let alive = true
    if (name.trim().length < 3 && phone.replace(/\D/g, '').length < 7) {
      setLiveMatches([])
      return undefined
    }
    window.api.customers
      .checkDuplicates({ fullName: name, phone, excludeId: customer?.id })
      .then((m) => alive && setLiveMatches(m))
      .catch(() => alive && setLiveMatches([]))
    return () => {
      alive = false
    }
  }, [name, phone, customer?.id])

  async function save(allowDuplicate = false) {
    setError(null)
    setBusy(true)
    const data = { ...form, allowDuplicate }
    try {
      const saved = editing
        ? await window.api.customers.update({ id: customer.id, ...data })
        : await window.api.customers.create(data)
      onSaved(saved)
    } catch (err) {
      if (err.code === 'DUPLICATE') setBlockedMatches(err.details?.matches ?? [])
      else setError(err.message)
      setBusy(false)
    }
  }

  const showMatches = blockedMatches ?? liveMatches
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save(false)
      }}
      noValidate
    >
      {error && <div className="alert alert-error">{error}</div>}
      <div className={compact ? 'grid-form-2' : ''}>
        <div className="field">
          <label htmlFor="cf-name">Customer name</label>
          <input id="cf-name" className="input" value={form.fullName} onChange={set('fullName')} autoFocus autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="cf-phone">Phone (optional)</label>
          <input id="cf-phone" className="input" value={form.phone} onChange={set('phone')} placeholder={phoneHidden ? `Hidden (${customer.phone}) — type a new number to replace it` : '0300-1234567'} autoComplete="off" />
        </div>
      </div>
      {!compact && (
        <>
          <div className="grid-form-2">
            <div className="field">
              <label htmlFor="cf-email">Email (optional)</label>
              <input id="cf-email" className="input" value={form.email} onChange={set('email')} autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor="cf-address">Address (optional)</label>
              <input id="cf-address" className="input" value={form.address} onChange={set('address')} autoComplete="off" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="cf-notes">Notes (optional)</label>
            <textarea id="cf-notes" className="textarea" value={form.notes} onChange={set('notes')} placeholder="Allergies, preferences…" />
          </div>
        </>
      )}

      <DuplicateMatches
        matches={showMatches}
        onUse={onUseExisting}
        title={blockedMatches ? 'This looks like an existing customer' : undefined}
      />

      <div className="form-actions">
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        {blockedMatches?.length ? (
          <button type="button" className="btn btn-warning" disabled={busy} onClick={() => save(true)}>
            {busy ? 'Saving…' : 'Different person — save anyway'}
          </button>
        ) : (
          <button className="btn btn-primary" disabled={busy || !form.fullName.trim()}>
            {busy ? 'Saving…' : submitLabel ?? (editing ? 'Save changes' : 'Create customer')}
          </button>
        )}
      </div>
    </form>
  )
}

function pick(c) {
  return {
    fullName: c.fullName ?? '',
    phone: typeof c.phone === 'string' && c.phone.includes('•') ? '' : (c.phone ?? ''),
    email: c.email ?? '',
    address: c.address ?? '',
    notes: c.notes ?? ''
  }
}
