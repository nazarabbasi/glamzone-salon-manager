/** Owner: one bill in full — lines, discount, payments, discount history. */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../../components/Modal'
import { useLoad } from '../../lib/useLoad'
import { formatDateTime } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import { formatQty } from '../../lib/qty'
import DiscountModal from '../checkout/DiscountModal'
import ReceiptModal from './ReceiptModal'
import { PAYMENT_STATUS } from '../../lib/status'

const STATUS = PAYMENT_STATUS
export const METHOD_LABEL = { cash: 'Cash', card: 'Card', online: 'Online' }

export function discountText(type, value) {
  if (type === 'percent') return `${value / 100}%`
  if (type === 'fixed') return formatMoney(value)
  return 'None'
}

export default function BillModal({ billId, onClose, onChanged }) {
  const navigate = useNavigate()
  const bill = useLoad(() => window.api.bills.get({ id: billId }), [billId])
  const [discounting, setDiscounting] = useState(false)
  const [receipt, setReceipt] = useState(null)
  const b = bill.data

  if (discounting && b) {
    return (
      <DiscountModal
        bill={b}
        current={{ type: b.discountType, value: b.discountValue }}
        onClose={() => setDiscounting(false)}
        onApplied={() => (setDiscounting(false), bill.reload(), onChanged?.())}
      />
    )
  }
  if (receipt) return <ReceiptModal receiptId={receipt} onClose={() => (setReceipt(null), bill.reload())} onChanged={() => (bill.reload(), onChanged?.())} />

  return (
    <Modal
      title={b ? `Bill ${b.billNo}` : 'Bill'}
      subtitle={b ? `${b.kind === 'visit' ? 'Visit' : 'Retail sale'} · ${formatDateTime(b.billAt)} · ${b.customerName ?? 'Walk-in'}` : ''}
      onClose={onClose}
      width={640}
    >
      {bill.error && <div className="alert alert-error">{bill.error}</div>}
      {!b && !bill.error && <p className="muted">Loading…</p>}
      {b && (
        <>
          {b.isVoid && <div className="alert alert-error">Void{b.voidReason ? `: ${b.voidReason}` : ''}</div>}
          <table className="table table-compact">
            <thead><tr><th>Item</th><th>Staff</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
            <tbody>
              {b.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.description}</td>
                  <td>{l.staffName ?? '—'}</td>
                  <td className="num">{formatQty(l.quantityMilli)}</td>
                  <td className="num">{formatMoney(l.unitPriceMinor)}</td>
                  <td className="num">{formatMoney(l.lineTotalMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="bill-summary">
            <div><span>Subtotal</span><span>{formatMoney(b.subtotalMinor)}</span></div>
            <div>
              <span>Discount {b.discountType !== 'none' && <span className="muted-text">({discountText(b.discountType, b.discountValue)}{b.discountReason ? ` · ${b.discountReason}` : ''})</span>}</span>
              <span>{b.discountMinor ? `-${formatMoney(b.discountMinor)}` : '—'}</span>
            </div>
            {b.taxMinor > 0 && <div><span>Tax ({b.taxRateBp / 100}%)</span><span>{formatMoney(b.taxMinor)}</span></div>}
            <div className="bill-total"><span>Total</span><span>{formatMoney(b.totalMinor)}</span></div>
            <div><span>Paid</span><span>{formatMoney(b.paidMinor)}</span></div>
            <div><span>Due</span><span className={b.dueMinor > 0 ? 'text-warning' : ''}>{formatMoney(b.dueMinor)}</span></div>
            <div><span>Status</span><span className={`badge ${STATUS[b.paymentStatus][1]}`}>{STATUS[b.paymentStatus][0]}</span></div>
          </div>

          <h3 className="section-title small-title">Payments</h3>
          {b.payments.length === 0 ? (
            <p className="muted-text small">No payments recorded.</p>
          ) : (
            <table className="table table-compact table-click">
              <thead><tr><th>Collection</th><th>Date</th><th>Method</th><th>By</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {b.payments.map((p, i) => (
                  <tr key={i} className={p.isVoid ? 'row-muted' : ''} onClick={() => setReceipt(p.receiptId)}>
                    <td className="mono">{p.receiptNo}{p.isVoid && <span className="badge badge-danger badge-gap">Void</span>}</td>
                    <td className="nowrap">{formatDateTime(p.receivedAt)}</td>
                    <td>{METHOD_LABEL[p.method]}{p.reference ? <span className="cell-sub-muted"> · {p.reference}</span> : ''}</td>
                    <td>{p.receivedBy}</td>
                    <td className="num">{formatMoney(p.amountMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {b.discounts.length > 0 && (
            <>
              <h3 className="section-title small-title">Discount history</h3>
              <ul className="history">
                {b.discounts.map((d, i) => (
                  <li key={i} className="history-item">
                    <div className="history-head">
                      <strong>{discountText(d.before.type, d.before.value)} → {discountText(d.after.type, d.after.value)}</strong>
                      <span className="muted-text small">{formatDateTime(d.changedAt)} · {d.changedBy}</span>
                    </div>
                    <div className="history-reason">“{d.reason}” · {formatMoney(d.before.amountMinor)} → {formatMoney(d.after.amountMinor)}</div>
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="form-actions">
            {!b.isVoid && <button className="btn" onClick={() => setDiscounting(true)}>Discount…</button>}
            {!b.isVoid && b.dueMinor > 0 && (
              <button className="btn" onClick={() => navigate(b.customerId ? `/checkout?customer=${b.customerId}&bill=${b.id}` : `/checkout?walkin=1&bill=${b.id}`)}>
                Collect payment
              </button>
            )}
            <button className="btn btn-primary" onClick={onClose}>Close</button>
          </div>
        </>
      )}
    </Modal>
  )
}
