/**
 * Owner: one payment collection — allocations, void, correct, and the customer receipt
 * (reprint on the receipt printer, or preview on screen).
 * A correction voids this collection and records a new one that points back to it.
 */
import { useMemo, useState } from 'react'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatDateTime } from '../../lib/format'
import { formatMoney, inputToMinor, minorToInput } from '../../lib/money'

const METHOD_LABEL = { cash: 'Cash', card: 'Card', online: 'Online' }

export default function ReceiptModal({ receiptId, onClose, onChanged }) {
  const { can, handleAuthError } = useAuth()
  const toast = useToast()
  const [id, setId] = useState(receiptId)
  const r = useLoad(() => window.api.payments.get({ id }), [id])
  const [mode, setMode] = useState(null) // 'void' | 'correct'
  const [reason, setReason] = useState('')
  const [t, setT] = useState({ cash: '', card: '', online: '', cardRef: '', onlineRef: '', cashReceived: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const x = r.data
  const billIds = useMemo(() => [...new Set((x?.allocations ?? []).map((a) => a.billId))], [x])

  async function receipt(kind) {
    setError(null)
    try {
      if (kind === 'print') {
        const res = await window.api.receipts.print({ receiptId: id })
        toast.success(`Receipt ${x.receiptNo} sent to ${res.printer}.`)
      } else await window.api.receipts.preview({ receiptId: id })
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    }
  }

  function startCorrect() {
    const by = Object.fromEntries((x.methods ?? []).map((m) => [m.method, minorToInput(m.amountMinor)]))
    const ref = (m) => x.allocations.find((a) => a.method === m && a.reference)?.reference ?? ''
    setT({ cash: by.cash ?? '', card: by.card ?? '', online: by.online ?? '', cardRef: ref('card'), onlineRef: ref('online'), cashReceived: x.cashReceivedMinor ? minorToInput(x.cashReceivedMinor) : '' })
    setMode('correct')
  }

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      if (mode === 'void') {
        await window.api.payments.void({ id, reason })
        toast.success(`${x.receiptNo} voided.`)
      } else {
        const tenders = ['cash', 'card', 'online']
          .filter((m) => inputToMinor(t[m]) > 0)
          .map((m) => ({ method: m, amount: t[m], ...(m !== 'cash' && t[`${m}Ref`].trim() ? { reference: t[`${m}Ref`].trim() } : {}) }))
        const res = await window.api.payments.correct({
          id, reason, billIds, tenders, cashReceived: inputToMinor(t.cash) > 0 && t.cashReceived ? t.cashReceived : undefined
        })
        toast.success(`${x.receiptNo} corrected as ${res.receiptNo}.`)
        setId(res.id)
      }
      setMode(null)
      setReason('')
      onChanged?.()
      r.reload()
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={x ? `Payment ${x.receiptNo}` : 'Payment'} subtitle={x ? `${formatDateTime(x.receivedAt)} · by ${x.receivedBy} · ${x.customerName ?? 'Walk-in'}` : ''} onClose={onClose} busy={busy} width={600}>
      {r.error && <div className="alert alert-error">{r.error}</div>}
      {x && (
        <>
          {x.isVoid && <div className="alert alert-error">Void: {x.voidReason} ({x.voidedBy}, {formatDateTime(x.voidedAt)}){x.replacedByReceiptNo ? ` — replaced by ${x.replacedByReceiptNo}` : ''}</div>}
          {x.replacesReceiptNo && <div className="alert alert-info">This corrects {x.replacesReceiptNo}.</div>}
          <table className="table table-compact">
            <thead><tr><th>Bill</th><th>Method</th><th>Reference</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {x.allocations.map((a, i) => (
                <tr key={i}>
                  <td className="mono">{a.billNo} <span className="muted-text">({a.kind === 'visit' ? 'visit' : 'retail'})</span></td>
                  <td>{METHOD_LABEL[a.method]}</td>
                  <td>{a.reference ?? '—'}</td>
                  <td className="num">{formatMoney(a.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="bill-summary">
            <div className="bill-total"><span>Total collected</span><span>{formatMoney(x.amountMinor)}</span></div>
            {x.cashReceivedMinor != null && <div><span>Cash handed over</span><span>{formatMoney(x.cashReceivedMinor)}</span></div>}
            {x.changeMinor > 0 && <div><span>Change given</span><span>{formatMoney(x.changeMinor)}</span></div>}
          </div>
          {x.notes && <div className="note-box"><div className="note-label">Notes</div>{x.notes}</div>}

          {mode && (
            <div className="cancel-box">
              {mode === 'correct' && (
                <>
                  <p className="muted small">Enter the payment as it should have been. The original stays on record as void.</p>
                  <div className="grid-form-3">
                    {['cash', 'card', 'online'].map((m) => (
                      <div className="field" key={m}>
                        <label htmlFor={`c-${m}`}>{METHOD_LABEL[m]}</label>
                        <input id={`c-${m}`} className="input" inputMode="decimal" value={t[m]} onChange={(e) => setT((s) => ({ ...s, [m]: e.target.value }))} />
                      </div>
                    ))}
                  </div>
                  {inputToMinor(t.cash) > 0 && (
                    <div className="field">
                      <label htmlFor="c-cr">Cash handed over (optional)</label>
                      <input id="c-cr" className="input" inputMode="decimal" value={t.cashReceived} onChange={(e) => setT((s) => ({ ...s, cashReceived: e.target.value }))} />
                    </div>
                  )}
                </>
              )}
              <div className="field">
                <label htmlFor="r-reason">Reason</label>
                <input id="r-reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
              </div>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="form-actions">
                <button className="btn" onClick={() => (setMode(null), setError(null))} disabled={busy}>Back</button>
                <button className={`btn ${mode === 'void' ? 'btn-danger-solid' : 'btn-primary'}`} onClick={submit} disabled={busy || !reason.trim()}>
                  {busy ? 'Saving…' : mode === 'void' ? 'Void payment' : 'Save correction'}
                </button>
              </div>
            </div>
          )}

          {!mode && (
            <div className="form-actions">
              <button className="btn" onClick={() => receipt('preview')}>Preview receipt</button>
              <button className="btn" onClick={() => receipt('print')}>Print receipt</button>
              {can('finance.edit') && !x.isVoid && <button className="btn btn-danger" onClick={() => setMode('void')}>Void…</button>}
              {can('finance.edit') && !x.isVoid && <button className="btn" onClick={startCorrect}>Correct…</button>}
              <button className="btn btn-primary" onClick={onClose}>Close</button>
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
