/**
 * Collect payment (Admin and Super Admin).
 *
 * Pick a customer (or walk-in sales) -> tick open bills -> the backend quotes the amount
 * due for exactly those bills -> enter cash / card / online amounts -> collect.
 *
 * Admin never sees per-bill amounts or history: the open-bill list has no amounts, and the
 * only figures shown are the quote for the current selection and the result of the
 * collection just made. The owner additionally sees each bill's total and amount due.
 */
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import { SuccessMark } from '../../components/Motion'
import { CustomerPicker } from '../visits/pickers'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatDate, formatTime } from '../../lib/dates'
import { formatMoney, inputToMinor, minorToInput } from '../../lib/money'
import DiscountModal from './DiscountModal'
import BillModal from '../finance/BillModal'
import { PAYMENT_STATUS } from '../../lib/status'

const STATUS = PAYMENT_STATUS
const METHODS = [
  { key: 'cash', label: 'Cash', icon: 'cash' },
  { key: 'card', label: 'Card', icon: 'wallet', ref: 'Card reference (optional)' },
  { key: 'online', label: 'Online transfer', icon: 'phone', ref: 'Transaction ID (optional)' }
]
const EMPTY_TENDERS = { cash: '', card: '', online: '', cardRef: '', onlineRef: '', cashReceived: '' }

export default function CheckoutPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { can, handleAuthError } = useAuth()
  const owner = can('finance.view')

  const [walkIn, setWalkIn] = useState(params.get('walkin') === '1')
  const [customer, setCustomer] = useState(null)
  const [selected, setSelected] = useState(null) // Set of bill ids; null = not initialised
  const [due, setDue] = useState(null) // { amountDueMinor } | { error }
  const [tenders, setTenders] = useState(EMPTY_TENDERS)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const [print, setPrint] = useState({ state: 'idle' }) // customer receipt for the payment just recorded
  const [discountFor, setDiscountFor] = useState(null)
  const [billFor, setBillFor] = useState(null)
  const [quoteKey, setQuoteKey] = useState(0)

  // Pre-select from the link that opened this screen (new visit / new sale / customer page).
  const preCustomer = Number(params.get('customer')) || null
  const preVisit = Number(params.get('visit')) || null
  const preBill = Number(params.get('bill')) || null
  useEffect(() => {
    if (preCustomer) window.api.customers.get({ id: preCustomer }).then(setCustomer).catch((e) => handleAuthError(e))
  }, [preCustomer, handleAuthError])

  const active = walkIn || customer
  const bills = useLoad(
    () => (walkIn ? window.api.checkout.openBills({ walkIn: true }) : customer ? window.api.checkout.openBills({ customerId: customer.id }) : Promise.resolve(null)),
    [walkIn, customer?.id, quoteKey]
  )

  // Initial selection once bills arrive.
  useEffect(() => {
    if (!bills.data || selected) return
    // A visit link selects its service bill and the products bought in it.
    let pick = bills.data.filter((b) => (preVisit && (b.visitId === preVisit || b.linkedVisitId === preVisit)) || (preBill && b.id === preBill))
    if (!pick.length && !walkIn) pick = bills.data
    if (walkIn && !pick.length) pick = []
    setSelected(new Set(pick.map((b) => b.id)))
  }, [bills.data, selected, preVisit, preBill, walkIn])

  // Ask the backend for the amount due whenever the selection changes.
  const selKey = selected ? [...selected].sort((a, b) => a - b).join(',') : ''
  useEffect(() => {
    setDue(null)
    if (!selKey) return
    let alive = true
    window.api.checkout
      .quote({ billIds: selKey.split(',').map(Number) })
      .then((q) => alive && setDue(q))
      .catch((e) => alive && !handleAuthError(e) && setDue({ error: e.message }))
    return () => {
      alive = false
    }
  }, [selKey, quoteKey, handleAuthError])

  const amountDue = due?.amountDueMinor ?? null
  const amounts = useMemo(() => Object.fromEntries(METHODS.map((m) => [m.key, inputToMinor(tenders[m.key])])), [tenders])
  const invalid = METHODS.some((m) => Number.isNaN(amounts[m.key]))
  const entered = invalid ? NaN : METHODS.reduce((s, m) => s + amounts[m.key], 0)
  const cashReceived = inputToMinor(tenders.cashReceived)
  const change = tenders.cashReceived && amounts.cash > 0 && !Number.isNaN(cashReceived) ? cashReceived - amounts.cash : null
  const remaining = amountDue !== null && !Number.isNaN(entered) ? amountDue - entered : null

  function reset(keepCustomer = false) {
    setSelected(null)
    setDue(null)
    setTenders(EMPTY_TENDERS)
    setNotes('')
    setError(null)
    setDone(null)
    setPrint({ state: 'idle' })
    if (!keepCustomer) (setCustomer(null), setWalkIn(false))
    setQuoteKey((k) => k + 1)
  }

  function payAllWith(method) {
    if (amountDue === null) return
    const others = METHODS.filter((m) => m.key !== method).reduce((s, m) => s + (Number.isNaN(amounts[m.key]) ? 0 : amounts[m.key]), 0)
    setTenders((t) => ({ ...t, [method]: minorToInput(Math.max(amountDue - others, 0)) }))
  }

  async function collect() {
    setBusy(true)
    setError(null)
    try {
      const list = METHODS.filter((m) => amounts[m.key] > 0).map((m) => ({
        method: m.key,
        amount: tenders[m.key],
        ...(m.ref && tenders[`${m.key}Ref`].trim() ? { reference: tenders[`${m.key}Ref`].trim() } : {})
      }))
      const res = await window.api.checkout.collect({
        billIds: [...selected],
        tenders: list,
        cashReceived: amounts.cash > 0 && tenders.cashReceived ? tenders.cashReceived : undefined,
        notes: notes.trim() || undefined
      })
      toast.success(`Payment ${res.receiptNo} recorded.`)
      setDone(res)
      // The payment is saved. Printing comes after and can never change it.
      if (res.printing?.auto) printReceipt(res.receiptId)
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  /** Ask the main process to print the customer receipt (it never sends the amounts back here). */
  async function printReceipt(receiptId) {
    setPrint({ state: 'printing' })
    try {
      const r = await window.api.receipts.print({ receiptId })
      setPrint({ state: 'sent', printer: r.printer })
    } catch (err) {
      if (!handleAuthError(err)) setPrint({ state: 'failed', message: err.message })
    }
  }

  if (done) {
    return (
      <div className="page page-narrow">
        <div className="card success-card success-enter">
          <div className="success-burst" aria-hidden="true"><SuccessMark size={72} /></div>
          <h2>Payment recorded</h2>
          <p className="muted mono">{done.receiptNo}{customer ? ` · ${customer.fullName}` : walkIn ? ' · Walk-in' : ''}</p>
          <div className="checkout-amount">
            <div className="checkout-label">Collected</div>
            <div className="checkout-value">{formatMoney(done.collectedMinor)}</div>
          </div>
          {done.changeMinor > 0 && (
            <div className="change-box">Give change: <strong>{formatMoney(done.changeMinor)}</strong></div>
          )}
          {done.remainingMinor > 0 ? (
            <div className="alert alert-warning">Still to pay on these bills: <strong>{formatMoney(done.remainingMinor)}</strong></div>
          ) : (
            <div className="alert alert-success">The selected bills are fully paid.</div>
          )}
          <ReceiptPrintStatus done={done} print={print} onPrint={() => printReceipt(done.receiptId)} isOwner={can('settings.manage')} />
          <ul className="plain-list">
            {done.documents.map((d) => (
              <li key={d.docNo}><span className="mono">{d.docNo}</span> — <span className={`badge ${STATUS[d.status][1]}`}>{STATUS[d.status][0]}</span></li>
            ))}
          </ul>
          <div className="form-actions center">
            <button className="btn" onClick={() => navigate('/')}>Done</button>
            <button className="btn btn-primary" onClick={() => reset(false)}>New payment</button>
          </div>
        </div>
      </div>
    )
  }

  const canCollect = selected?.size > 0 && amountDue !== null && !invalid && entered > 0 && remaining >= 0 && !busy &&
    !(change !== null && change < 0)
  const toggle = (id) => setSelected((s) => {
    const n = new Set(s)
    n.has(id) ? n.delete(id) : walkIn ? (n.clear(), n.add(id)) : n.add(id)
    return n
  })

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Collect payment</h1>
          <p className="muted">Choose the bills being paid, then enter how the customer is paying. Split payments are allowed.</p>
        </div>
      </div>

      <div className="visit-grid">
        <div className="visit-main">
          <section className="card">
            <div className="step-title"><span className="step-num">1</span> Customer</div>
            {customer || walkIn ? (
              <div className="selected-customer">
                <div className="grow">
                  <div className="cell-strong">{walkIn ? 'Walk-in sales' : customer.fullName}</div>
                  <div className="cell-sub-muted">{walkIn ? 'Retail sales not linked to a customer' : customer.phone || 'No phone'}</div>
                </div>
                <button className="btn btn-sm" onClick={() => reset(false)}>Change</button>
              </div>
            ) : (
              <>
                <CustomerPicker onPick={(c) => (setSelected(null), setCustomer(c))} />
                <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => (setSelected(null), setWalkIn(true))}>
                  <Icon name="bag" size={16} /> Walk-in sale (no customer)
                </button>
              </>
            )}
          </section>

          {active && (
            <section className="card">
              <div className="step-title"><span className="step-num">2</span> Bills to pay</div>
              {bills.error && <div className="alert alert-error">{bills.error}</div>}
              {bills.data?.length === 0 && <div className="summary-empty">Nothing is waiting for payment.</div>}
              <ul className="bill-pick">
                {bills.data?.map((b) => (
                  <li key={b.id} className={selected?.has(b.id) ? 'on' : ''}>
                    <label className="bill-pick-row">
                      <input type={walkIn ? 'radio' : 'checkbox'} name="bill" checked={!!selected?.has(b.id)} onChange={() => toggle(b.id)} />
                      <div className="grow">
                        <div className="cell-strong">
                          {b.kind === 'visit' ? 'Visit' : 'Retail sale'} <span className="mono muted-text">{b.docNo}</span>
                        </div>
                        <div className="cell-sub-muted">{formatDate(b.at)} {formatTime(b.at)} · {b.items.join(', ')}</div>
                      </div>
                      <span className={`badge ${STATUS[b.status][1]}`}>{STATUS[b.status][0]}</span>
                      {owner && <span className="num cell-strong">{formatMoney(b.dueMinor)}</span>}
                    </label>
                    <div className="bill-pick-actions">
                      {can('discounts.apply') && (
                        <button className="link-button" onClick={() => setDiscountFor(b)}><Icon name="percent" size={14} /> Discount</button>
                      )}
                      {owner && <button className="link-button" onClick={() => setBillFor(b.id)}>Bill details</button>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="card visit-summary">
          <div className="step-title"><span className="step-num">3</span> Payment</div>
          <div className="checkout-amount" aria-live="polite">
            <div className="checkout-label">Amount to collect</div>
            <div className="checkout-value">
              {!selected?.size ? '—' : due?.error ? '—' : amountDue === null ? '…' : formatMoney(amountDue)}
            </div>
          </div>
          {due?.error && <div className="alert alert-error">{due.error}</div>}

          {METHODS.map((m) => (
            <div key={m.key} className="tender">
              <div className="tender-head">
                <label htmlFor={`t-${m.key}`}><Icon name={m.icon} size={16} /> {m.label}</label>
                <button className="link-button small" disabled={amountDue === null} onClick={() => payAllWith(m.key)}>Pay rest</button>
              </div>
              <input id={`t-${m.key}`} className={`input${Number.isNaN(amounts[m.key]) ? ' select-missing' : ''}`} inputMode="decimal" placeholder="0"
                value={tenders[m.key]} onChange={(e) => setTenders((t) => ({ ...t, [m.key]: e.target.value }))} />
              {m.key === 'cash' && amounts.cash > 0 && (
                <input className="input tender-sub" inputMode="decimal" placeholder="Cash handed over (for change)" aria-label="Cash handed over"
                  value={tenders.cashReceived} onChange={(e) => setTenders((t) => ({ ...t, cashReceived: e.target.value }))} />
              )}
              {m.ref && amounts[m.key] > 0 && (
                <input className="input tender-sub" placeholder={m.ref} aria-label={m.ref} maxLength={80}
                  value={tenders[`${m.key}Ref`]} onChange={(e) => setTenders((t) => ({ ...t, [`${m.key}Ref`]: e.target.value }))} />
              )}
            </div>
          ))}

          {remaining !== null && entered > 0 && (
            <div className="bill-summary">
              <div><span>Entered</span><span>{formatMoney(entered)}</span></div>
              {remaining > 0 && <div><span>Left unpaid</span><span>{formatMoney(remaining)}</span></div>}
              {remaining < 0 && <div className="text-danger"><span>More than the amount due</span><span>{formatMoney(-remaining)}</span></div>}
              {change !== null && change >= 0 && <div className="bill-total"><span>Change to give</span><span>{formatMoney(change)}</span></div>}
              {change !== null && change < 0 && <div className="text-danger"><span>Cash handed over is less than the cash amount</span><span /></div>}
            </div>
          )}
          {invalid && <div className="hint text-danger">Enter amounts as numbers, e.g. 1500 or 1500.50.</div>}

          <div className="field">
            <label htmlFor="pay-notes">Notes (optional)</label>
            <input id="pay-notes" className="input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {error && <div className="alert alert-error">{error}</div>}
          <button className="btn btn-primary btn-block" disabled={!canCollect} onClick={collect}>
            {busy ? 'Recording…' : remaining > 0 ? 'Record partial payment' : 'Record payment'}
          </button>
          <div className="hint">Payments cannot be edited afterwards. If a mistake is made, ask the owner to correct it.</div>
        </aside>
      </div>

      {discountFor && (
        <DiscountModal
          bill={discountFor}
          onClose={() => setDiscountFor(null)}
          onApplied={() => (setDiscountFor(null), setQuoteKey((k) => k + 1))}
        />
      )}
      {billFor && <BillModal billId={billFor} onClose={() => setBillFor(null)} onChanged={() => setQuoteKey((k) => k + 1)} />}
      <p className="muted-text small" style={{ marginTop: 16 }}>
        <Link to="/" className="link">Back to dashboard</Link>
      </p>
    </div>
  )
}

/**
 * Receipt status after a payment. Shown separately from the payment result: the payment is
 * already saved, whatever happens with the printer.
 */
function ReceiptPrintStatus({ done, print, onPrint, isOwner }) {
  if (!done.printing?.printerSet) {
    return (
      <div className="receipt-status muted-text small">
        <Icon name="printer" size={16} /> No receipt printer is set up{isOwner ? ' — choose one in Settings → Receipt printer.' : '. Ask the owner to set one up.'}
      </div>
    )
  }
  if (print.state === 'printing') return <div className="receipt-status"><Icon name="printer" size={16} /> Printing receipt…</div>
  if (print.state === 'sent') {
    return (
      <div className="receipt-status">
        <Icon name="printer" size={16} /> Receipt sent to {print.printer}.
        <button className="btn btn-sm" onClick={onPrint}>Print again</button>
      </div>
    )
  }
  if (print.state === 'failed') {
    return (
      <div className="alert alert-warning receipt-failed" role="alert">
        <div><strong>Payment recorded.</strong> {print.message}</div>
        <button className="btn btn-sm" onClick={onPrint}><Icon name="printer" size={14} /> Print again</button>
      </div>
    )
  }
  return (
    <div className="receipt-status">
      <button className="btn" onClick={onPrint}><Icon name="printer" size={16} /> Print receipt</button>
    </div>
  )
}
