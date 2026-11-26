/**
 * Register a customer visit.
 *  1. Find the customer (or add a new one — with duplicate warnings)
 *  2. Pick one or more services; each line gets its own staff member
 *  3. Optionally add retail products the customer bought (search or scan, quantity)
 *  4. Optional notes, then save. Date/time is set by the system.
 * No prices are shown here: the backend applies them when it creates the bills. Products go on
 * their own retail bill, linked to the visit, and both are collected together at checkout.
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import CustomerForm from '../customers/CustomerForm'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatDate } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { CustomerPicker, ServicePicker, initials } from './pickers'
import ProductPicker from '../inventory/ProductPicker'
import { ReturningCustomerPanel } from '../customers/VisitHistory'
import { formatQty, unitPlural } from '../../lib/qty'

let lineSeq = 1

export default function NewVisitPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const { can, handleAuthError } = useAuth()
  const [params] = useSearchParams()

  const [customer, setCustomer] = useState(null)
  // Previous visits of the chosen customer, shown under it (reception sees what they had before).
  const history = useLoad(() => (customer ? window.api.customers.history({ id: customer.id }) : Promise.resolve(null)), [customer?.id])
  const [addingCustomer, setAddingCustomer] = useState(false)
  const [lines, setLines] = useState([]) // { key, serviceId, serviceName, categoryName, staffId }
  const [defaultStaff, setDefaultStaff] = useState('')
  const [products, setProducts] = useState([]) // { product, quantity: string }
  const [notes, setNotes] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(null)

  const staff = useLoad(() => window.api.staff.list({}), [])
  const services = useLoad(() => window.api.catalog.listServices({}), [])
  const sell = can('inventory.sell')
  const retail = useLoad(() => (sell ? window.api.inventory.listProducts({ status: 'active', retailOnly: true }) : Promise.resolve([])), [sell])
  // Only Available (sealed) stock can be sold.
  const sellable = (retail.data ?? []).filter((p) => p.availableMilli > 0)

  // Pre-select a customer when arriving from a customer profile.
  useEffect(() => {
    const id = Number(params.get('customer'))
    if (id) window.api.customers.get({ id }).then(setCustomer).catch(() => {})
  }, [params])

  // Each employee can only be chosen for the services the owner assigned to them (checked again by the backend).
  const performers = (serviceId) => (staff.data ?? []).filter((m) => m.serviceIds.includes(serviceId))
  const performs = (staffId, serviceId) => !!staffId && performers(serviceId).some((m) => String(m.id) === String(staffId))
  const [skippedDefault, setSkippedDefault] = useState(0)

  function addService(s) {
    const staffId = performs(defaultStaff, s.id) ? defaultStaff : ''
    setLines((ls) => [...ls, { key: lineSeq++, serviceId: s.id, serviceName: s.name, categoryName: s.categoryName, staffId }])
  }
  const setLineStaff = (key, staffId) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, staffId } : l)))
  const removeLine = (key) => setLines((ls) => ls.filter((l) => l.key !== key))
  const applyDefaultToAll = () => {
    setSkippedDefault(lines.filter((l) => !performs(defaultStaff, l.serviceId)).length)
    setLines((ls) => ls.map((l) => (performs(defaultStaff, l.serviceId) ? { ...l, staffId: defaultStaff } : l)))
  }

  const addProduct = (p) => setProducts((ps) => [...ps, { product: p, quantity: '1' }])
  const setQty = (id, quantity) => setProducts((ps) => ps.map((x) => (x.product.id === id ? { ...x, quantity } : x)))
  const stepQty = (id, d) =>
    setProducts((ps) => ps.map((x) => (x.product.id === id ? { ...x, quantity: String(Math.max(1, Math.round(Number(x.quantity) || 0) + d)) } : x)))
  const removeProduct = (id) => setProducts((ps) => ps.filter((x) => x.product.id !== id))
  const qtyMilli = (x) => Math.round(Number(x.quantity) * 1000)
  const badQty = (x) => !(Number(x.quantity) > 0) || (x.product.trackingType !== 'measured' && !Number.isInteger(Number(x.quantity)))
  const overStock = (x) => qtyMilli(x) > x.product.availableMilli
  const productProblem = products.some((x) => badQty(x) || overStock(x))

  const missingStaff = lines.some((l) => !l.staffId)
  const canSave = customer && lines.length > 0 && !missingStaff && !productProblem && !busy

  async function save() {
    setError(null)
    setBusy(true)
    try {
      const visit = await window.api.visits.create({
        customerId: customer.id,
        notes: notes.trim() || undefined,
        services: lines.map((l) => ({ serviceId: l.serviceId, staffId: Number(l.staffId) })),
        ...(products.length ? { products: products.map((x) => ({ productId: x.product.id, quantity: x.quantity.trim() })) } : {})
      })
      toast.success(`Visit recorded for ${visit.customerName}.`)
      setSaved(visit)
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setSaved(null)
    setCustomer(null)
    setLines([])
    setProducts([])
    retail.reload()
    setNotes('')
    setError(null)
  }

  if (saved) {
    return (
      <div className="page page-narrow">
        <div className="card success-card">
          <div className="success-icon"><Icon name="check" size={28} /></div>
          <h2>Visit saved</h2>
          <p className="muted">
            {saved.customerName} · {saved.services.length} service{saved.services.length === 1 ? '' : 's'}
            {saved.productSale ? ` · ${saved.productSale.items.length} product${saved.productSale.items.length === 1 ? '' : 's'}` : ''}
            {saved.bill ? ` · ${saved.bill.billNo}` : ''}
          </p>
          {saved.checkout && (
            <div className="checkout-amount" aria-label="Amount to collect">
              <div className="checkout-label">Amount to collect</div>
              <div className="checkout-value">{formatMoney(saved.checkout.amountDueMinor)}</div>
            </div>
          )}
          <ul className="plain-list">
            {saved.services.map((s) => (
              <li key={s.id}>{s.serviceName} — <span className="muted-text">{s.staffName}</span></li>
            ))}
            {saved.productSale?.items.map((i) => (
              <li key={`p${i.productId}`}>{i.productName} × {formatQty(i.quantityMilli)} <span className="muted-text">(product)</span></li>
            ))}
          </ul>
          <div className="form-actions center">
            <button className="btn" onClick={() => navigate(`/customers/${saved.customerId}`)}>View customer</button>
            <button className="btn" onClick={reset}>Register another visit</button>
            {can('payments.record') && (
              <button className="btn btn-primary" onClick={() => navigate(`/checkout?customer=${saved.customerId}&visit=${saved.id}`)}>
                <Icon name="cash" /> Collect payment
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <Link to="/visits" className="back-link"><Icon name="arrowLeft" size={16} /> Visits</Link>
          <h1>New visit</h1>
          <p className="muted">Date and time are recorded automatically when you save.</p>
        </div>
      </div>

      <div className="visit-grid">
        <div className="visit-main">
          {/* ---------------- Step 1: customer */}
          <section className="card">
            <div className="step-title"><span className="step-num">1</span> Customer</div>
            {customer ? (
              <>
              <div className="selected-customer">
                <div className="avatar avatar-lg">{initials(customer.fullName)}</div>
                <div className="grow">
                  <div className="cell-strong">{customer.fullName}</div>
                  <div className="cell-sub-muted">
                    {customer.phone || 'No phone'} · {customer.visitCount} previous visit{customer.visitCount === 1 ? '' : 's'}
                    {customer.lastVisitAt ? ` · last ${formatDate(customer.lastVisitAt)}` : ''}
                  </div>
                </div>
                <button className="btn btn-sm" onClick={() => setCustomer(null)}>Change</button>
              </div>
              <ReturningCustomerPanel customerId={customer.id} history={history.data} />
              </>
            ) : addingCustomer ? (
              <CustomerForm
                compact
                submitLabel="Add customer"
                onCancel={() => setAddingCustomer(false)}
                onSaved={(c) => {
                  setCustomer(c)
                  setAddingCustomer(false)
                  toast.success(`Customer ${c.fullName} added.`)
                }}
                onUseExisting={async (m) => {
                  setCustomer(await window.api.customers.get({ id: m.id }))
                  setAddingCustomer(false)
                }}
              />
            ) : (
              <CustomerPicker onPick={setCustomer} onAddNew={() => setAddingCustomer(true)} />
            )}
          </section>

          {/* ---------------- Step 2: services */}
          <section className="card">
            <div className="step-title"><span className="step-num">2</span> Services</div>
            <p className="hint section-hint">Click a service to add it. Add as many as the customer received — each gets its own staff member.</p>
            <ServicePicker services={services.data ?? []} loading={services.loading} onAdd={addService} />
          </section>

          {/* ---------------- Step 3: products bought (optional) */}
          {sell && (
            <section className="card">
              <div className="step-title"><span className="step-num">3</span> Products purchased <span className="muted-text small">(optional)</span></div>
              <p className="hint section-hint">Retail products the customer is buying today. Only sealed (Available) stock is listed.</p>
              <ProductPicker
                products={sellable}
                excludeIds={products.map((x) => x.product.id)}
                onPick={addProduct}
                emptyText="No retail products in stock."
                unavailable={(p) => (!p.isRetail ? `${p.name} is not sold to customers.` : `${p.name} has no Available stock to sell.`)}
              />
            </section>
          )}
        </div>

        {/* ---------------- Summary */}
        <aside className="card visit-summary">
          <div className="step-title"><span className="step-num">{sell ? 4 : 3}</span> Review &amp; save</div>

          <div className="field">
            <label htmlFor="default-staff">Default staff member</label>
            <div className="row-gap">
              <select id="default-staff" className="select" value={defaultStaff} onChange={(e) => setDefaultStaff(e.target.value)}>
                <option value="">Choose…</option>
                {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.fullName}{s.jobRole ? ` — ${s.jobRole}` : ''}</option>)}
              </select>
              <button className="btn btn-sm" disabled={!defaultStaff || !lines.length} onClick={applyDefaultToAll} title="Assign to every service below">
                Apply to all
              </button>
            </div>
            {staff.data?.length === 0 && <span className="hint">No active employees yet — the owner can add them under Staff &amp; Accounts.</span>}
            {skippedDefault > 0 && (
              <span className="hint">
                {skippedDefault} service{skippedDefault === 1 ? ' was' : 's were'} left unchanged: this staff member does not perform {skippedDefault === 1 ? 'it' : 'them'}.
              </span>
            )}
          </div>

          <div className="summary-section-title">Services</div>
          {lines.length === 0 ? (
            <div className="summary-empty">No services added yet.</div>
          ) : (
            <ul className="line-list">
              {lines.map((l) => (
                <li key={l.key} className="line-item">
                  <div className="line-head">
                    <div>
                      <div className="cell-strong">{l.serviceName}</div>
                      <div className="cell-sub-muted">{l.categoryName}</div>
                    </div>
                    <button className="icon-btn" onClick={() => removeLine(l.key)} aria-label={`Remove ${l.serviceName}`}>
                      <Icon name="x" size={16} />
                    </button>
                  </div>
                  <select
                    className={`select select-sm${l.staffId ? '' : ' select-missing'}`}
                    value={l.staffId}
                    onChange={(e) => setLineStaff(l.key, e.target.value)}
                    aria-label={`Staff for ${l.serviceName}`}
                  >
                    <option value="">{staff.data && performers(l.serviceId).length === 0 ? 'No employee assigned to this service' : 'Who performed this?'}</option>
                    {performers(l.serviceId).map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                  </select>
                  {staff.data && performers(l.serviceId).length === 0 && (
                    <div className="hint hint-warning">No active employee performs this service. The owner can assign one under Staff &amp; Accounts.</div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {lines.length > 0 && (
            <button type="button" className="btn btn-sm btn-ghost-add" onClick={() => document.getElementById('service-search')?.focus()}>
              <Icon name="plus" size={14} /> Add another service
            </button>
          )}

          {sell && (
            <>
              <div className="summary-section-title">Products purchased</div>
              {products.length === 0 ? (
                <div className="summary-empty">No products — that's fine if the customer isn't buying any.</div>
              ) : (
                <ul className="line-list">
                  {products.map((x) => {
                    const whole = x.product.trackingType !== 'measured'
                    const problem = badQty(x) ? (whole ? 'Whole numbers only.' : 'Enter a quantity.') : overStock(x) ? `Only ${formatQty(x.product.availableMilli)} available.` : null
                    return (
                      <li key={x.product.id} className="line-item">
                        <div className="line-head">
                          <div>
                            <div className="cell-strong">{x.product.name}</div>
                            <div className={`cell-sub-muted${problem ? ' text-danger' : ''}`}>{problem ?? `${formatQty(x.product.availableMilli)} available`}</div>
                          </div>
                          <button className="icon-btn" onClick={() => removeProduct(x.product.id)} aria-label={`Remove ${x.product.name}`}>
                            <Icon name="x" size={16} />
                          </button>
                        </div>
                        <div className="qty-stepper">
                          {whole && <button type="button" className="btn btn-sm" onClick={() => stepQty(x.product.id, -1)} disabled={Number(x.quantity) <= 1} aria-label={`One less ${x.product.name}`}>−</button>}
                          <input
                            className={`input select-sm qty-input${problem ? ' select-missing' : ''}`}
                            inputMode={whole ? 'numeric' : 'decimal'}
                            aria-label={`Quantity of ${x.product.name}`}
                            value={x.quantity}
                            onChange={(e) => setQty(x.product.id, e.target.value)}
                          />
                          {whole && <button type="button" className="btn btn-sm" onClick={() => stepQty(x.product.id, 1)} aria-label={`One more ${x.product.name}`}>+</button>}
                          <span className="muted-text small">{whole && x.quantity !== '1' ? unitPlural(x.product.unit) : x.product.unit}</span>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          )}

          <div className="field">
            <label htmlFor="visit-notes">Notes (optional)</label>
            <textarea id="visit-notes" className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
          </div>

          {error && <div className="alert alert-error">{error}</div>}
          {!customer && <div className="hint">Select a customer to continue.</div>}
          {customer && missingStaff && <div className="hint">Choose a staff member for every service.</div>}
          {productProblem && <div className="hint text-danger">Check the product quantities.</div>}
          <button className="btn btn-primary btn-block" disabled={!canSave} onClick={save}>
            {busy
              ? 'Saving…'
              : `Save visit${lines.length ? ` (${lines.length} service${lines.length === 1 ? '' : 's'}${products.length ? `, ${products.length} product${products.length === 1 ? '' : 's'}` : ''})` : ''}`}
          </button>
        </aside>
      </div>
    </div>
  )
}
