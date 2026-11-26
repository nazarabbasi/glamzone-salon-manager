/**
 * The everyday stock actions, one simple screen each:
 *   /inventory/do/open    Move to In Use        (containers: Available -> In Use)
 *   /inventory/do/empty   Mark as Empty         (containers: In Use -> gone)
 *   /inventory/do/used    Mark as Used          (pieces; "Record quantity used" for measured)
 *   /inventory/do/adjust  Adjust stock          (any product, reason required)
 * Optional ?product=<id> starts with that product chosen.
 *
 * Three steps: find the product (search or scan), enter how many, confirm.
 */
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import ProductPicker from './ProductPicker'
import AdjustStockModal from './AdjustStockModal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatQty, qtyUnit, unitPlural, actionLabel } from '../../lib/qty'

const ACTIONS = {
  open: {
    icon: 'bottle',
    title: 'Move to In Use',
    intro: 'Record bottles you have just opened. They still count as stock until you mark them empty.',
    fits: (p) => p.trackingType === 'container',
    has: (p) => p.availableMilli > 0,
    max: (p) => p.availableMilli,
    whyNot: (p) =>
      p.trackingType !== 'container' ? `${p.name} is counted in ${unitPlural(p.unit)} — use Mark as Used instead.` : `There are no Available ${unitPlural(p.unit)} of ${p.name} to open.`,
    verb: (q, p) => `Move ${qtyUnit(q, p)} to In Use`,
    after: (p, q) => ({ available: p.availableMilli - q, inUse: p.inUseMilli + q, total: p.stockMilli })
  },
  empty: {
    icon: 'trash',
    title: 'Mark as Empty',
    intro: 'Record opened bottles that are completely used up. Only bottles In Use can be marked empty.',
    fits: (p) => p.trackingType === 'container',
    has: (p) => p.inUseMilli > 0,
    max: (p) => p.inUseMilli,
    whyNot: (p) =>
      p.trackingType !== 'container' ? `${p.name} is counted in ${unitPlural(p.unit)} — use Mark as Used instead.` : `No ${unitPlural(p.unit)} of ${p.name} are In Use. Move one to In Use first.`,
    verb: (q, p) => `Mark ${qtyUnit(q, p)} as empty`,
    after: (p, q) => ({ available: p.availableMilli, inUse: p.inUseMilli - q, total: p.stockMilli - q })
  },
  used: {
    icon: 'checkCircle',
    title: 'Mark as Used',
    intro: 'Record items used in the salon, for example gloves, towels or wax.',
    fits: (p) => p.trackingType !== 'container',
    has: (p) => p.stockMilli > 0,
    max: (p) => p.stockMilli,
    whyNot: (p) => (p.trackingType === 'container' ? `${p.name} is used up with Move to In Use and Mark as Empty.` : `${p.name} is out of stock.`),
    verb: (q, p) => (p.trackingType === 'measured' ? `Record ${qtyUnit(q, p)} used` : `Mark ${qtyUnit(q, p)} as used`),
    after: (p, q) => ({ available: p.stockMilli - q, inUse: 0, total: p.stockMilli - q })
  },
  adjust: {
    icon: 'sliders',
    title: 'Adjust stock',
    intro: 'Correct a stock count, or record damaged, expired or lost items. A reason is always required.',
    fits: () => true,
    has: () => true
  }
}

/** Decimal text -> thousandths, or null. Mirrors the server's rules (max 3 decimals). */
function toMilli(text) {
  const m = /^\s*(\d{1,9})(?:\.(\d{0,3}))?\s*$/.exec(text)
  if (!m) return null
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'))
}

export default function StockActionPage() {
  const { action } = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { can, handleAuthError } = useAuth()
  const spec = ACTIONS[action]
  const productId = Number(params.get('product')) || null

  const products = useLoad(() => window.api.inventory.listProducts({ status: 'active' }), [])
  const product = useLoad(() => (productId ? window.api.inventory.getProduct({ id: productId }) : Promise.resolve(null)), [productId])
  const meta = useLoad(() => window.api.inventory.meta(), [])
  const [done, setDone] = useState(null)

  const allowed = action === 'adjust' ? can('inventory.adjust') : can('inventory.use')
  if (!spec || !allowed) {
    return (
      <div className="page">
        <Link to="/inventory" className="back-link"><Icon name="arrowLeft" size={16} /> Inventory</Link>
        <div className="alert alert-error">This action is not available.</div>
      </div>
    )
  }

  const choose = (p) => (setDone(null), setParams(p ? { product: String(p.id) } : {}, { replace: true }))
  const p = product.data
  const eligible = (products.data ?? []).filter((x) => spec.fits(x) && spec.has(x))

  return (
    <div className="page page-narrow">
      <Link to="/inventory" className="back-link"><Icon name="arrowLeft" size={16} /> Inventory</Link>
      <div className="page-header">
        <div className="action-title">
          <div className="stat-ico stat-ico-lg"><Icon name={spec.icon} size={24} /></div>
          <div>
            <h1>{p && action === 'used' ? actionLabel('used', p) : spec.title}</h1>
            <p className="muted">{spec.intro}</p>
          </div>
        </div>
      </div>

      {done ? (
        <Done done={done} onAgain={() => choose(null)} onSame={() => (setDone(null), product.reload(), products.reload())} onExit={() => navigate('/inventory')} />
      ) : !p ? (
        <section className="card">
          <div className="step-title"><span className="step-num">1</span> Find the product</div>
          {product.error && <div className="alert alert-error">{product.error}</div>}
          <ProductPicker
            products={eligible}
            onPick={choose}
            unavailable={(x) => spec.whyNot?.(x) ?? `${x.name} can't be used here.`}
            emptyText={action === 'empty' ? 'Nothing is In Use right now.' : action === 'open' ? 'No container products with Available stock.' : 'No products in stock.'}
          />
        </section>
      ) : action === 'adjust' ? (
        <>
          <ChosenProduct p={p} onChange={() => choose(null)} />
          <AdjustStockModal
            product={p}
            reasonCodes={meta.data?.reasonCodes ?? []}
            onClose={() => choose(null)}
            onSaved={(r) => setDone({ product: p, result: r, label: 'Stock adjusted' })}
          />
        </>
      ) : (
        <QuantityStep
          key={p.id}
          p={p}
          spec={spec}
          action={action}
          onChange={() => choose(null)}
          onDone={(r) => setDone({ product: p, result: r, label: actionLabel(action, p) })}
          onAuthError={handleAuthError}
        />
      )}
    </div>
  )
}

function ChosenProduct({ p, onChange }) {
  return (
    <section className="card chosen-product">
      <div className="grow">
        <div className="cell-strong big-name">{p.name}</div>
        <div className="cell-sub-muted">{p.categoryName}{p.barcode ? ` · ${p.barcode}` : ''}</div>
      </div>
      <StateFigures p={p} />
      <button className="btn btn-sm" onClick={onChange}>Change</button>
    </section>
  )
}

/** Available / In Use / Total for containers; one figure otherwise. */
export function StateFigures({ p, next }) {
  const fig = (label, now, then) => (
    <div className="state-fig">
      <div className="state-label">{label}</div>
      <div className="state-value">
        {formatQty(now)}
        {then !== undefined && then !== now && <> → <strong>{formatQty(then)}</strong></>}
      </div>
    </div>
  )
  if (p.trackingType === 'container') {
    return (
      <div className="state-figs">
        {fig('Available', p.availableMilli, next?.available)}
        {fig('In Use', p.inUseMilli, next?.inUse)}
        {fig('Total usable', p.stockMilli, next?.total)}
      </div>
    )
  }
  return <div className="state-figs">{fig(`In stock (${p.unit})`, p.stockMilli, next?.total)}</div>
}

function QuantityStep({ p, spec, action, onChange, onDone, onAuthError }) {
  const toast = useToast()
  const whole = p.trackingType !== 'measured'
  const [text, setText] = useState(whole ? '1' : '')
  const [note, setNote] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const qty = toMilli(text)
  const max = spec.max(p)
  const wholeOk = !whole || (qty !== null && qty % 1000 === 0)
  const valid = qty !== null && qty > 0 && qty <= max && wholeOk
  const step = (d) => setText(String(Math.min(Math.max(Math.round((qty ?? 0) / 1000) + d, 1), Math.floor(max / 1000))))

  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      const r = await window.api.stock.use({ productId: p.id, action, quantity: text.trim(), note: note.trim() || undefined })
      toast.success(`${p.name}: ${actionLabel(action, p).toLowerCase()} — ${qtyUnit(r.quantityMilli, p)}.`)
      onDone(r)
    } catch (err) {
      if (!onAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  return (
    <>
      <ChosenProduct p={p} onChange={onChange} />
      <section className="card">
        <div className="step-title"><span className="step-num">2</span> How many?</div>
        {whole ? (
          <div className="stepper">
            <button type="button" className="btn stepper-btn" onClick={() => step(-1)} disabled={busy || (qty ?? 0) <= 1000} aria-label="One less">−</button>
            <input className="input stepper-input" inputMode="numeric" aria-label="Quantity" value={text} onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ''))} autoFocus onFocus={(e) => e.target.select()} />
            <button type="button" className="btn stepper-btn" onClick={() => step(1)} disabled={busy || (qty ?? 0) >= max} aria-label="One more">+</button>
            <span className="stepper-unit">{qty === 1000 ? p.unit : unitPlural(p.unit)}</span>
          </div>
        ) : (
          <div className="stepper">
            <input className="input stepper-input stepper-input-wide" inputMode="decimal" aria-label="Quantity" placeholder="e.g. 12.5" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
            <span className="stepper-unit">{p.unit}</span>
          </div>
        )}
        <div className={`hint${qty !== null && qty > max ? ' text-danger' : ''}`}>
          {qty !== null && qty > max ? 'More than there is. ' : ''}
          Up to {qtyUnit(max, p)}{action === 'open' ? ' available' : action === 'empty' ? ' in use' : ''}.
          {!wholeOk && ' Whole numbers only.'}
        </div>
        <details className="more-details">
          <summary>Add a note (optional)</summary>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} aria-label="Note" placeholder="e.g. Station 2" />
        </details>
      </section>
      <section className="card">
        <div className="step-title"><span className="step-num">3</span> Check and confirm</div>
        <StateFigures p={p} next={valid ? spec.after(p, qty) : undefined} />
        {error && <div className="alert alert-error">{error}</div>}
        <button className="btn btn-primary btn-block btn-lg btn-spaced" disabled={!valid || busy} onClick={confirm}>
          <Icon name={spec.icon} /> {busy ? 'Saving…' : valid ? spec.verb(qty, p) : 'Enter a quantity'}
        </button>
      </section>
    </>
  )
}

function Done({ done, onAgain, onSame, onExit }) {
  const { product: p, result: r, label } = done
  const after = { ...p, availableMilli: r.availableAfterMilli, inUseMilli: r.inUseAfterMilli, stockMilli: r.afterMilli }
  return (
    <section className="card done-card" role="status">
      <div className="done-icon"><Icon name="checkCircle" size={36} /></div>
      <h2>{label} — saved</h2>
      <p className="muted">{p.name} now has:</p>
      <StateFigures p={after} />
      <div className="row-gap done-actions">
        <button className="btn btn-primary" onClick={onAgain}>Another product</button>
        <button className="btn" onClick={onSame}>Again for {p.name}</button>
        <button className="btn" onClick={onExit}>Back to Inventory</button>
      </div>
    </section>
  )
}
