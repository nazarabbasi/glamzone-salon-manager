/**
 * Create / edit a product definition (Super Admin). Quantities are never edited here.
 * Tracking type decides how staff record use:
 *   Container  Available / In Use / Empty (bottles, tubes, jars) — whole numbers
 *   Pieces     one count (gloves, towels) — whole numbers
 *   Measured   decimals allowed (ml, g) — advanced
 */
import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'
import { minorToInput } from '../../lib/money'
import { formatQty } from '../../lib/qty'

const TYPES = [
  { value: 'container', title: 'Container', text: 'Bottles, tubes, jars. Staff move them to In Use when opened and mark them Empty when finished.' },
  { value: 'pieces', title: 'Pieces', text: 'Gloves, towels, disposables. Staff mark how many were used.' },
  { value: 'measured', title: 'Measured (advanced)', text: 'Exact amounts with decimals, e.g. wax in grams or developer in ml.' }
]

export default function ProductFormModal({ product, categories, units, onClose, onSaved }) {
  const toast = useToast()
  const editing = !!product
  const [form, setForm] = useState({
    name: product?.name ?? '',
    categoryId: String(product?.categoryId ?? categories.find((c) => c.isActive)?.id ?? ''),
    trackingType: product?.trackingType ?? 'pieces',
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? '',
    unit: product?.unit ?? 'piece',
    minStock: product ? formatQty(product.minStockMilli).replace(/,/g, '') : '',
    isRetail: product?.isRetail ?? false,
    retailPrice: product?.retailPriceMinor != null ? minorToInput(product.retailPriceMinor) : '',
    defaultCost: product?.defaultCostMinor != null ? minorToInput(product.defaultCostMinor) : '',
    isActive: product?.isActive ?? true
  })
  const [touched, setTouched] = useState(editing) // stop suggesting once the owner chooses
  const [suggested, setSuggested] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  const whole = form.trackingType !== 'measured'
  const unitOptions = units[form.trackingType] ?? []

  async function suggestFor(categoryId) {
    if (touched || !categoryId) return
    try {
      const s = await window.api.inventory.suggestTracking({ categoryId: Number(categoryId) })
      setForm((f) => ({ ...f, trackingType: s.trackingType, unit: s.unit }))
      setSuggested(s)
    } catch {
      /* a suggestion is optional */
    }
  }
  useEffect(() => {
    if (!editing) suggestFor(form.categoryId)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, for the default category

  function chooseType(t) {
    setTouched(true)
    setSuggested(null)
    setForm((f) => ({ ...f, trackingType: t, unit: (units[t] ?? []).includes(f.unit) ? f.unit : (units[t]?.[0] ?? f.unit) }))
  }

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const data = {
      name: form.name,
      categoryId: Number(form.categoryId),
      trackingType: form.trackingType,
      sku: form.sku,
      barcode: form.barcode,
      unit: form.unit,
      minStock: form.minStock,
      isRetail: form.isRetail,
      retailPrice: form.isRetail ? form.retailPrice : undefined,
      defaultCost: form.defaultCost
    }
    try {
      const saved = editing
        ? await window.api.inventory.updateProduct({ id: product.id, isActive: form.isActive, ...data })
        : await window.api.inventory.createProduct(data)
      toast.success(editing ? 'Product updated.' : `Product “${saved.name}” added. Receive stock to set its quantity.`)
      onSaved(saved)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  const typeLocked = editing && product.trackingType === 'container' && product.inUseMilli > 0

  return (
    <Modal title={editing ? 'Edit product' : 'New product'} subtitle={editing ? null : 'New products start with zero stock. Add quantities by receiving stock.'} onClose={onClose} busy={busy} width={620}>
      <form onSubmit={submit} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="pf-name">Product name</label>
            <input id="pf-name" className="input" value={form.name} onChange={set('name')} autoFocus />
          </div>
          <div className="field">
            <label htmlFor="pf-cat">Category</label>
            <select
              id="pf-cat"
              className="select"
              value={form.categoryId}
              onChange={(e) => (set('categoryId')(e), suggestFor(e.target.value))}
            >
              {categories.filter((c) => c.isActive || String(c.id) === form.categoryId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        </div>

        <div className="field">
          <label>How is it tracked?</label>
          <div className="choice-cards">
            {TYPES.map((t) => (
              <button
                type="button"
                key={t.value}
                className={`choice-card${form.trackingType === t.value ? ' active' : ''}`}
                onClick={() => chooseType(t.value)}
                disabled={typeLocked && t.value !== 'container'}
                aria-pressed={form.trackingType === t.value}
              >
                <strong>{t.title}</strong>
                <span>{t.text}</span>
              </button>
            ))}
          </div>
          {suggested && !touched && <span className="hint">Suggested for this category — change it if needed.</span>}
          {typeLocked && <span className="hint">Some of this product is In Use. Mark it empty before changing the tracking type.</span>}
        </div>

        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="pf-unit">{form.trackingType === 'container' ? 'Container (unit)' : 'Unit'}</label>
            <input id="pf-unit" className="input" list="unit-options" value={form.unit} onChange={(e) => (setTouched(true), set('unit')(e))} />
            <datalist id="unit-options">{unitOptions.map((u) => <option key={u} value={u} />)}</datalist>
          </div>
          <div className="field">
            <label htmlFor="pf-min">Low-stock alert at (optional)</label>
            <input id="pf-min" className="input" inputMode={whole ? 'numeric' : 'decimal'} value={form.minStock} onChange={set('minStock')} placeholder="e.g. 3" />
            <span className="hint">Alert when total usable stock{form.trackingType === 'container' ? ' (Available + In Use)' : ''} falls to this level.{whole ? ' Whole number.' : ''}</span>
          </div>
        </div>

        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="pf-barcode"><Icon name="barcode" size={14} /> Barcode (optional)</label>
            <input
              id="pf-barcode"
              className="input mono"
              data-scan-input
              value={form.barcode}
              onChange={set('barcode')}
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
              placeholder="Click here, then scan"
              autoComplete="off"
            />
            <span className="hint">Click the box and scan the packaging, or type the number. Identical bottles share one barcode.</span>
          </div>
          <div className="field">
            <label htmlFor="pf-sku">Internal SKU (optional)</label>
            <input id="pf-sku" className="input" value={form.sku} onChange={set('sku')} />
            <span className="hint">Your own code, for products without a barcode.</span>
          </div>
        </div>

        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="pf-cost">Unit cost, Rs (optional)</label>
            <input id="pf-cost" className="input" inputMode="decimal" value={form.defaultCost} onChange={set('defaultCost')} />
            <span className="hint">Updated automatically from receipts. Used for the estimated value, and for stock added by adjustment when none is on hand. Profit uses weighted average cost.</span>
          </div>
          <div className="field">
            <label>Sold to customers</label>
            <label className="checkbox" style={{ margin: '8px 0 0' }}>
              <input type="checkbox" checked={form.isRetail} onChange={set('isRetail')} />
              <span>Available for retail sale{form.trackingType === 'container' ? ' (sealed stock only)' : ''}</span>
            </label>
          </div>
        </div>
        {form.isRetail && (
          <div className="field">
            <label htmlFor="pf-price">Sale price per {form.unit || 'unit'}, Rs</label>
            <input id="pf-price" className="input" inputMode="decimal" value={form.retailPrice} onChange={set('retailPrice')} />
          </div>
        )}
        {editing && (
          <label className="checkbox">
            <input type="checkbox" checked={form.isActive} onChange={set('isActive')} />
            <span>Active (can be received and sold)</span>
          </label>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !form.name.trim() || !form.unit.trim() || !form.categoryId}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add product'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
