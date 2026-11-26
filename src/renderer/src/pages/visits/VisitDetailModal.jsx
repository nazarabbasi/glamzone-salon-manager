/** Full details of one visit. Prices/bill shown only if present (Super Admin). Cancel for Super Admin. */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import BillModal from '../finance/BillModal'
import Modal from '../../components/Modal'
import { useAuth } from '../../context/AuthContext'
import { useToast } from '../../components/Toast'
import { formatDateTime } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import { formatQty } from '../../lib/qty'
import CorrectVisitModal from './CorrectVisitModal'
import CorrectionHistory from './CorrectionHistory'
import { PAYMENT_LABEL } from '../../lib/status'



export default function VisitDetailModal({ visit: initialVisit, onClose, onChanged }) {
  const { can, handleAuthError } = useAuth()
  const toast = useToast()
  const [visit, setVisit] = useState(initialVisit)
  const [correcting, setCorrecting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const bill = visit.bill
  const navigate = useNavigate()
  const [showBill, setShowBill] = useState(false)
  if (showBill && bill) return <BillModal billId={bill.id} onClose={() => setShowBill(false)} onChanged={onChanged} />

  if (correcting) {
    return (
      <CorrectVisitModal
        visit={visit}
        onClose={() => setCorrecting(false)}
        onSaved={(updated) => {
          setVisit(updated)
          setCorrecting(false)
          onChanged?.()
        }}
      />
    )
  }

  async function cancel() {
    setBusy(true)
    setError(null)
    try {
      await window.api.visits.cancel({ id: visit.id, reason })
      toast.success('Visit cancelled and its bill voided.')
      onChanged?.()
      onClose()
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Visit — ${visit.customerName}`}
      subtitle={`${formatDateTime(visit.visitAt)} · recorded by ${visit.createdBy ?? '—'}`}
      onClose={onClose}
      busy={busy}
      width={620}
    >
      {visit.status === 'cancelled' && (
        <div className="alert alert-error">Cancelled{visit.cancelReason ? `: ${visit.cancelReason}` : ''}</div>
      )}
      {error && <div className="alert alert-error">{error}</div>}

      <table className="table table-compact">
        <thead>
          <tr>
            <th>Service</th>
            <th>Performed by</th>
            {bill !== undefined && <th className="num">Price</th>}
          </tr>
        </thead>
        <tbody>
          {visit.services.map((s) => (
            <tr key={s.id}>
              <td>{s.serviceName}</td>
              <td>{s.staffName ?? '—'}</td>
              {bill !== undefined && <td className="num">{formatMoney(s.priceMinor)}</td>}
            </tr>
          ))}
        </tbody>
      </table>

      {bill && (
        <div className="bill-summary">
          <div><span>Bill</span><span className="mono">{bill.billNo}{bill.isVoid ? ' (void)' : ''}</span></div>
          <div><span>Subtotal</span><span>{formatMoney(bill.subtotalMinor)}</span></div>
          {bill.discountMinor > 0 && <div><span>Discount</span><span>-{formatMoney(bill.discountMinor)}</span></div>}
          {bill.taxMinor > 0 && <div><span>Tax</span><span>{formatMoney(bill.taxMinor)}</span></div>}
          <div className="bill-total"><span>Total</span><span>{formatMoney(bill.totalMinor)}</span></div>
          <div><span>Payment</span><span>{PAYMENT_LABEL[bill.paymentStatus] ?? bill.paymentStatus}</span></div>
        </div>
      )}

      {visit.productSale && (
        <>
          <h3 className="subsection-title">
            Products bought in this visit
            {visit.productSale.status === 'void' && <span className="badge badge-neutral badge-gap">Void</span>}
          </h3>
          <table className="table table-compact">
            <thead><tr><th>Product</th><th className="num">Quantity</th>{bill !== undefined && <th className="num">Line total</th>}</tr></thead>
            <tbody>
              {visit.productSale.items.map((i) => (
                <tr key={i.productId}>
                  <td>{i.productName}</td>
                  <td className="num">{formatQty(i.quantityMilli)} <span className="cell-sub-muted">{i.unit}</span></td>
                  {bill !== undefined && <td className="num">{formatMoney(i.lineTotalMinor)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {visit.productSale.totalMinor !== undefined && (
            <div className="bill-summary">
              <div><span>Product sale</span><span className="mono">{visit.productSale.saleNo}</span></div>
              <div className="bill-total"><span>Total</span><span>{formatMoney(visit.productSale.totalMinor)}</span></div>
              <div><span>Payment</span><span>{PAYMENT_LABEL[visit.productSale.paymentStatus] ?? visit.productSale.paymentStatus}</span></div>
            </div>
          )}
        </>
      )}

      {visit.notes && (
        <div className="note-box">
          <div className="note-label">Notes</div>
          {visit.notes}
        </div>
      )}

      <CorrectionHistory corrections={visit.corrections} />

      {!visit.canCorrect && visit.correctBlockedReason && visit.status === 'completed' && can('visits.correct_own') && (
        <div className="hint correct-hint">{visit.correctBlockedReason}</div>
      )}

      {cancelling ? (
        <div className="cancel-box">
          <div className="field">
            <label htmlFor="cancel-reason">Reason for cancelling</label>
            <input id="cancel-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </div>
          <div className="form-actions">
            <button className="btn" onClick={() => setCancelling(false)} disabled={busy}>Keep visit</button>
            <button className="btn btn-danger-solid" onClick={cancel} disabled={busy || !reason.trim()}>
              {busy ? 'Cancelling…' : 'Cancel visit'}
            </button>
          </div>
        </div>
      ) : (
        <div className="form-actions">
          <Link to={`/customers/${visit.customerId}`} className="btn" onClick={onClose}>Customer profile</Link>
          {can('visits.cancel') && visit.status === 'completed' && (
            <button className="btn btn-danger" onClick={() => setCancelling(true)}>Cancel visit…</button>
          )}
          {visit.canCorrect && (
            <button className="btn" onClick={() => setCorrecting(true)}>Correct visit…</button>
          )}
          {bill && <button className="btn" onClick={() => setShowBill(true)}>Bill &amp; payments</button>}
          {can('payments.record') && visit.status === 'completed' && (!bill || (!bill.isVoid && bill.paymentStatus !== 'paid') || (visit.productSale?.status === 'completed' && visit.productSale.paymentStatus !== 'paid')) && (
            <button className="btn" onClick={() => (onClose(), navigate(`/checkout?customer=${visit.customerId}&visit=${visit.id}`))}>Collect payment</button>
          )}
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      )}
    </Modal>
  )
}
