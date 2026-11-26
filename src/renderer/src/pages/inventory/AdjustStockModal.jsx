/**
 * Manual stock adjustment: add, remove, or set the counted quantity. Reason + note required.
 * Container products first choose which stock is being corrected: Available (sealed) or In Use
 * (opened). "Used in salon" is not offered for containers — they are used up with Mark as Empty.
 */
import { useState } from 'react'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { formatQty, qtyUnit } from '../../lib/qty'

const MODES = [
  { value: 'add', label: 'Add' },
  { value: 'remove', label: 'Remove' },
  { value: 'set', label: 'Set counted quantity' }
]

export default function AdjustStockModal({ product, reasonCodes, onClose, onSaved }) {
  const toast = useToast()
  const container = product.trackingType === 'container'
  const whole = product.trackingType !== 'measured'
  const [state, setState] = useState(container ? null : 'available')
  const [mode, setMode] = useState('remove')
  const [quantity, setQuantity] = useState('')
  const [reasonCode, setReasonCode] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const reasons = reasonCodes.filter(
    (r) => !(container && r.code === 'salon_use') && !(state === 'in_use' && r.code === 'returned_to_supplier')
  )
  const current = !container ? product.stockMilli : state === 'in_use' ? product.inUseMilli : product.availableMilli
  const stateName = state === 'in_use' ? 'In Use' : 'Available'

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await window.api.stock.adjust({ productId: product.id, mode, quantity, reasonCode, note, ...(container ? { state } : {}) })
      const [b, a] = container
        ? state === 'in_use' ? [r.inUseBeforeMilli, r.inUseAfterMilli] : [r.availableBeforeMilli, r.availableAfterMilli]
        : [r.beforeMilli, r.afterMilli]
      toast.success(`${product.name}${container ? ` (${stateName})` : ''}: ${formatQty(b)} → ${qtyUnit(a, product)}`)
      onSaved(r)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  const subtitle = container
    ? `Available ${formatQty(product.availableMilli)} · In Use ${formatQty(product.inUseMilli)} · Total ${qtyUnit(product.stockMilli, product)}`
    : `Current stock: ${qtyUnit(product.stockMilli, product)}`

  return (
    <Modal title={`Adjust stock — ${product.name}`} subtitle={subtitle} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        {container && (
          <div className="field">
            <label>Which stock needs correcting?</label>
            <div className="choice-cards">
              <button type="button" className={`choice-card${state === 'available' ? ' active' : ''}`} onClick={() => (setState('available'), setReasonCode(''))}>
                <strong>Available</strong>
                <span>Sealed, unopened — {formatQty(product.availableMilli)}</span>
              </button>
              <button type="button" className={`choice-card${state === 'in_use' ? ' active' : ''}`} onClick={() => (setState('in_use'), setReasonCode(''))}>
                <strong>In Use</strong>
                <span>Opened — {formatQty(product.inUseMilli)}</span>
              </button>
            </div>
          </div>
        )}
        {state && (
          <>
            <div className="segmented">
              {MODES.map((m) => (
                <button type="button" key={m.value} className={mode === m.value ? 'active' : ''} onClick={() => setMode(m.value)}>{m.label}</button>
              ))}
            </div>
            <div className="field">
              <label htmlFor="adj-qty">
                {mode === 'set' ? `Counted ${container ? `${stateName} ` : ''}quantity (${product.unit})` : `Quantity (${product.unit})`}
              </label>
              <input id="adj-qty" className="input" inputMode={whole ? 'numeric' : 'decimal'} value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus />
              <span className="hint">Now {formatQty(current)}{whole ? ' — whole numbers only' : ''}.</span>
            </div>
            <div className="field">
              <label htmlFor="adj-reason">Reason</label>
              <select id="adj-reason" className="select" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
                <option value="">Choose a reason…</option>
                {reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
              {container && <span className="hint">Finished bottles are recorded with Mark as Empty, not here.</span>}
            </div>
            <div className="field">
              <label htmlFor="adj-note">Details</label>
              <input id="adj-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Bottle dropped and broke" maxLength={300} />
            </div>
          </>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !state || !quantity || !reasonCode || !note.trim()}>{busy ? 'Saving…' : 'Save adjustment'}</button>
        </div>
      </form>
    </Modal>
  )
}
