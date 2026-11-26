/**
 * Give a discount on one bill.
 * Admin: percentage only, up to the employee limit the owner sets in Settings (default 15%), or a
 *        lower limit on their own account. Enforced by the backend; the check here only explains it.
 * Owner: percentage, fixed amount, or remove — including more than the employee limit. A reason is always required.
 */
import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'
import { useAuth } from '../../context/AuthContext'
import { useToast } from '../../components/Toast'
import { minorToInput } from '../../lib/money'

export default function DiscountModal({ bill, current = null, onClose, onApplied }) {
  const { handleAuthError } = useAuth()
  const toast = useToast()
  const [allowance, setAllowance] = useState(null)
  const [type, setType] = useState(current && current.type !== 'none' ? current.type : 'percent')
  const [value, setValue] = useState(
    current?.type === 'percent' ? String(current.value / 100) : current?.type === 'fixed' ? minorToInput(current.value) : ''
  )
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    window.api.discounts.allowance({}).then(setAllowance).catch((e) => !handleAuthError(e) && setError(e.message))
  }, [handleAuthError])

  const docNo = bill.docNo ?? bill.billNo
  const owner = allowance?.fixedAllowed
  const pct = Number(value)
  const overLimit = type === 'percent' && allowance?.maxPercent && value.trim() !== '' && (!Number.isFinite(pct) || pct > allowance.maxPercent)
  const notPositive = type !== 'none' && value.trim() !== '' && Number.isFinite(pct) && pct <= 0
  const ownerAboveEmployee = owner && type === 'percent' && allowance?.employeeMaxPercent && pct > allowance.employeeMaxPercent && pct <= 100

  async function apply() {
    setBusy(true)
    setError(null)
    try {
      await window.api.discounts.apply({ billId: bill.id, type, ...(type === 'none' ? {} : { value }), reason })
      toast.success(type === 'none' ? `Discount removed from ${docNo}.` : `Discount applied to ${docNo}.`)
      onApplied()
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={`Discount — ${docNo}`} subtitle={bill.items?.join(', ')} onClose={onClose} busy={busy} width={460}>
      {!allowance && !error && <p className="muted">Loading…</p>}
      {allowance && !allowance.maxPercent && (
        <div className="alert alert-info">You have not been allowed to give discounts. Please ask the owner.</div>
      )}
      {allowance?.maxPercent && (
        <>
          {owner ? (
            <div className="segmented" role="group" aria-label="Discount type">
              {[['percent', 'Percentage'], ['fixed', 'Fixed amount'], ...(current && current.type !== 'none' ? [['none', 'Remove']] : [])].map(([k, l]) => (
                <button key={k} type="button" className={type === k ? 'active' : ''} onClick={() => setType(k)}>{l}</button>
              ))}
            </div>
          ) : (
            <p className="muted small">You can give up to <strong>{allowance.maxPercent}%</strong> off this bill. A bigger discount must be given by the owner.</p>
          )}
          {type !== 'none' && (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="disc-value">{type === 'percent' ? 'Discount (%)' : 'Discount amount (Rs)'}</label>
              <input id="disc-value" className={`input${overLimit ? ' select-missing' : ''}`} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
              {overLimit && (
                <span className="hint text-danger" role="alert">
                  {allowance.maxPercent === allowance.employeeMaxPercent
                    ? `Employees can give at most ${allowance.maxPercent}%. Ask the owner for a bigger discount.`
                    : `Your discount limit is ${allowance.maxPercent}%. Ask the owner for a bigger discount.`}
                </span>
              )}
              {notPositive && <span className="hint text-danger">The discount must be more than zero.</span>}
              {ownerAboveEmployee && <span className="hint">More than the {allowance.employeeMaxPercent}% employee limit — recorded as authorised by you.</span>}
            </div>
          )}
          <div className="field">
            <label htmlFor="disc-reason">Reason</label>
            <input id="disc-reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Loyal customer" />
          </div>
        </>
      )}
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-actions">
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        {allowance?.maxPercent && (
          <button className="btn btn-primary" onClick={apply} disabled={busy || !reason.trim() || (type !== 'none' && !value.trim()) || overLimit || notPositive}>
            {busy ? 'Saving…' : type === 'none' ? 'Remove discount' : 'Apply discount'}
          </button>
        )}
      </div>
    </Modal>
  )
}
