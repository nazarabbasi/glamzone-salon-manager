/**
 * Global barcode scan pop-up — on every screen, including the sign-in screen.
 *
 * Scan a product (when the owner has switched the barcode scanner on in Settings) and a pop-up
 * shows the product's name, barcode and current stock, with only the actions that fit its type:
 *   Container  Move to In Use · Mark as Empty      (whole numbers)
 *   Pieces     Mark as Used                        (whole numbers)
 *   Measured   Record Quantity Used                (decimals allowed)
 * Nothing changes until the action is confirmed; Cancel / Escape closes without any change.
 * Confirmed actions go through the normal stock:use route — the backend checks the signed-in
 * user's permission and records the action in stock history and the Activity Log.
 *
 * Signed out (sign-in screen): the product is identified, but changing stock needs a sign-in.
 * "Sign in to continue" closes the pop-up and puts the cursor in the sign-in form; once someone
 * with inventory access signs in, the same product opens again with its actions.
 *
 * Screens that use scans themselves (Receive stock, New sale, stock-action pickers, the product
 * barcode field, the Settings scanner test) keep receiving them — see lib/barcode.js.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import Icon from './Icon'
import { INVENTORY_CHANGED_EVENT, SCANNER_SETTING_EVENT, setGlobalScanHandler } from '../lib/barcode'
import { formatQty, qtyUnit, TRACKING_LABELS, unitPlural } from '../lib/qty'

/** Actions offered for each product type. */
const ACTIONS = {
  container: [
    { key: 'open', label: 'Move to In Use', verb: 'Moved to In Use', qtyLabel: 'How many to open', from: 'availableMilli' },
    { key: 'empty', label: 'Mark as Empty', verb: 'Marked as empty', qtyLabel: 'How many are empty', from: 'inUseMilli' }
  ],
  pieces: [{ key: 'used', label: 'Mark as Used', verb: 'Marked as used', qtyLabel: 'How many were used', from: 'stockMilli' }],
  measured: [{ key: 'used', label: 'Record Quantity Used', verb: 'Recorded as used', qtyLabel: 'Quantity used', from: 'stockMilli' }]
}

/** Validate a quantity typed for this product. Returns an error message or null. */
export function quantityProblem(text, product, action) {
  const q = String(text ?? '').trim()
  if (!q) return 'Enter a quantity.'
  const measured = product.trackingType === 'measured'
  if (measured ? !/^\d+(\.\d{1,3})?$/.test(q) : !/^\d+$/.test(q)) {
    return measured ? 'Enter a number, e.g. 25 or 12.5.' : `Enter a whole number of ${unitPlural(product.unit)}.`
  }
  const milli = Math.round(Number(q) * 1000)
  if (milli <= 0) return 'The quantity must be more than zero.'
  const max = product[action.from]
  if (milli > max) {
    const where = action.key === 'open' ? 'available' : action.key === 'empty' ? 'in use' : 'in stock'
    return max === 0 ? `None ${action.key === 'empty' ? 'is' : 'are'} ${where}.` : `Only ${qtyUnit(max, product)} ${where}.`
  }
  return null
}

export default function ScanPopupHost() {
  const { user, pendingRecoveryKey, handleAuthError } = useAuth()
  const [enabled, setEnabled] = useState(false)
  const [scan, setScan] = useState(null) // { code, status: 'loading'|'found'|'missing'|'error', result?, message? }
  const [pendingCode, setPendingCode] = useState(null) // identified while signed out; reopened after sign-in
  const scanRef = useRef(null)
  scanRef.current = scan
  const busyRef = useRef(false)
  const ready = !!user && !user.mustChangePassword && !pendingRecoveryKey

  // Is the scanner switched on? (Public: also known on the sign-in screen.)
  const refreshStatus = useCallback(() => {
    window.api.scan
      .status({})
      .then((s) => setEnabled(s.enabled === true))
      .catch(() => setEnabled(false))
  }, [])
  useEffect(() => {
    refreshStatus()
  }, [refreshStatus, user?.id])
  useEffect(() => {
    window.addEventListener(SCANNER_SETTING_EVENT, refreshStatus)
    return () => window.removeEventListener(SCANNER_SETTING_EVENT, refreshStatus)
  }, [refreshStatus])

  const nextId = useRef(0)
  /** Look a code up. A new scan opens a fresh pop-up; refresh only updates the stock shown. */
  const identify = useCallback(async (code, { refresh = false } = {}) => {
    const id = refresh ? scanRef.current?.id : ++nextId.current
    if (!refresh) setScan({ id, code, status: 'loading' })
    try {
      const r = await window.api.scan.identify({ code })
      // A newer scan replaced this one while we were waiting.
      if (!scanRef.current || scanRef.current.id !== id) return
      setScan((s) => ({ ...s, status: r.found ? 'found' : 'missing', result: r }))
    } catch (err) {
      if (!scanRef.current || scanRef.current.id !== id) return
      if (!refresh) setScan((s) => ({ ...s, status: 'error', message: err.message }))
    }
  }, [])

  // A scan anywhere in the app (unless the current screen claimed the scanner).
  const onScan = useCallback(
    (raw) => {
      const code = raw.trim()
      if (!code) return
      const cur = scanRef.current
      // While an action is being saved, ignore further scans.
      if (busyRef.current) return
      // The same barcode again while its pop-up is open: one scan = one pop-up, never a second action.
      // (After an action was completed, scanning it again starts a new, separate action.)
      if (cur && cur.code === code && !cur.completed) {
        setScan((s) => (s ? { ...s, repeat: (s.repeat ?? 0) + 1 } : s))
        return
      }
      identify(code)
    },
    [identify]
  )

  useEffect(() => {
    if (!enabled) return undefined
    return setGlobalScanHandler(onScan)
  }, [enabled, onScan])

  // After a sign-in that started from the pop-up, reopen the product so the action can be done.
  useEffect(() => {
    if (ready && pendingCode) {
      const code = pendingCode
      setPendingCode(null)
      identify(code)
    }
    if (!user && scanRef.current?.completed) setScan(null)
  }, [ready, pendingCode, identify, user])

  const close = useCallback(() => {
    if (!busyRef.current) setScan(null)
  }, [])

  const signInFirst = () => {
    setPendingCode(scan.code)
    setScan(null)
    setTimeout(() => document.getElementById('username')?.focus(), 0)
  }

  if (!scan) return null
  return (
    <ScanDialog
      key={scan.id}
      scan={scan}
      onClose={close}
      onSignIn={signInFirst}
      onDone={() => setScan((s) => (s ? { ...s, completed: true } : s))}
      onRefresh={(code) => identify(code, { refresh: true })}
      busyRef={busyRef}
      handleAuthError={handleAuthError}
    />
  )
}

function ScanDialog({ scan, onClose, onSignIn, onDone, onRefresh, busyRef, handleAuthError }) {
  const ref = useRef(null)
  const [action, setAction] = useState(null)
  const [qty, setQty] = useState('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(null)
  const product = scan.result?.product
  const actions = product ? ACTIONS[product.trackingType] ?? [] : []

  // Focus the dialog itself (never a button, so a stray Enter cannot press anything).
  useEffect(() => {
    ref.current?.focus()
  }, [])

  // Escape closes this pop-up only (not a dialog of the screen underneath).
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (!busyRef.current) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, busyRef])

  const chosen = actions.find((a) => a.key === action) ?? null
  const problem = chosen && product ? quantityProblem(qty, product, chosen) : null

  async function confirm() {
    if (!chosen || problem || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const r = await window.api.stock.use({ productId: product.id, action: chosen.key, quantity: qty.trim() })
      const amount = qtyUnit(r.quantityMilli, product)
      setSuccess(`${chosen.verb}: ${amount} of ${product.name}.`)
      setAction(null)
      onDone()
      window.dispatchEvent(new Event(INVENTORY_CHANGED_EVENT))
      onRefresh(scan.code) // show the new stock straight away
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop scan-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal scan-modal" role="dialog" aria-modal="true" aria-label="Scanned product" tabIndex={-1} ref={ref} style={{ width: 460 }}>
        <div className="modal-header">
          <h2><Icon name="barcode" size={18} /> Scanned product</h2>
          <p className="muted mono">Barcode {scan.code}</p>
        </div>
        <div className="modal-body">
          {scan.status === 'loading' && !product && <p className="muted">Looking up {scan.code}…</p>}
          {scan.status === 'error' && <div className="alert alert-error" role="alert">{scan.message}</div>}
          {scan.status === 'missing' && (
            <div className="alert alert-warning" role="alert">
              <strong>This barcode is not registered.</strong> No product has the code “{scan.code}”.
              {scan.result?.signedIn ? ' The owner can add it to a product on the Inventory page.' : ''}
            </div>
          )}

          {product && (
            <>
              <div className="scan-product">
                <div className="scan-product-name">{product.name}</div>
                <div className="cell-sub-muted">
                  {product.categoryName} · {TRACKING_LABELS[product.trackingType]}
                  {product.barcode ? <> · Barcode <span className="mono">{product.barcode}</span></> : null}
                  {product.sku ? <> · SKU <span className="mono">{product.sku}</span></> : null}
                </div>
              </div>
              <dl className="scan-stock" aria-label="Current stock">
                {product.trackingType === 'container' ? (
                  <>
                    <div><dt>Available (sealed)</dt><dd>{qtyUnit(product.availableMilli, product)}</dd></div>
                    <div><dt>In use (opened)</dt><dd>{qtyUnit(product.inUseMilli, product)}</dd></div>
                    <div><dt>Total</dt><dd>{qtyUnit(product.stockMilli, product)}</dd></div>
                  </>
                ) : (
                  <div><dt>In stock</dt><dd>{qtyUnit(product.stockMilli, product)}</dd></div>
                )}
              </dl>
              {product.status === 'low' && <div className="hint text-warning">Low stock (minimum {formatQty(product.minStockMilli)}).</div>}
              {scan.repeat > 0 && <div className="hint">Scanned again — this product is already open. Nothing was changed.</div>}
              {success && <div className="alert alert-success" role="status">{success}</div>}

              {!product.isActive ? (
                <div className="alert alert-info">This product is inactive. Its stock cannot be changed here.</div>
              ) : !scan.result.signedIn ? (
                <div className="alert alert-info scan-signin">
                  <div><strong>Sign in to change stock.</strong> The product can be identified without signing in, but a staff member must sign in to record anything.</div>
                  <button className="btn btn-primary btn-sm" onClick={onSignIn}>Sign in to continue</button>
                </div>
              ) : !scan.result.canUse ? (
                <div className="alert alert-info">Your account cannot change inventory.</div>
              ) : (
                <>
                  <div className="scan-actions" role="group" aria-label="Inventory action">
                    {actions.map((a) => (
                      <button
                        key={a.key}
                        type="button"
                        className={`btn${action === a.key ? ' btn-primary' : ''}`}
                        disabled={busy || product[a.from] <= 0}
                        title={product[a.from] <= 0 ? 'Nothing to take this from' : undefined}
                        onClick={() => (setAction(a.key), setQty('1'), setError(null), setSuccess(null))}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                  {chosen && (
                    <div className="field scan-qty">
                      <label htmlFor="scan-qty">
                        {chosen.qtyLabel} ({product.trackingType === 'measured' ? product.unit : unitPlural(product.unit)})
                      </label>
                      <input
                        id="scan-qty"
                        className={`input input-num${problem ? ' select-missing' : ''}`}
                        inputMode={product.trackingType === 'measured' ? 'decimal' : 'numeric'}
                        value={qty}
                        autoFocus
                        onChange={(e) => setQty(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), confirm())}
                      />
                      {problem && qty.trim() !== '' && <span className="hint text-danger">{problem}</span>}
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {error && <div className="alert alert-error" role="alert">{error}</div>}
        </div>
        <div className="modal-footer form-actions">
          <button className="btn" onClick={onClose} disabled={busy}>{success || !chosen ? 'Close' : 'Cancel'}</button>
          {product && scan.result.signedIn && (
            <a className="btn" href={`#/inventory/${product.id}`} onClick={() => !busy && onClose()}>Open product</a>
          )}
          {chosen && (
            <button className="btn btn-primary" onClick={confirm} disabled={busy || !!problem}>
              {busy ? 'Saving…' : `Confirm — ${chosen.label}`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
