/**
 * Services catalogue. Super Admin: add/edit/deactivate services, set prices, manage categories,
 * and choose which employees perform each service (the same assignments as on the employee
 * profiles — changing either side changes both).
 * Admin: read-only list of active services (no prices in it).
 * Both: the "Price list" tab — current prices, read-only, searchable (catalog:priceList).
 */
import { useMemo, useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatMoney, minorToInput } from '../../lib/money'
import PriceList from './PriceList'

export default function ServicesPage() {
  const { can } = useAuth()
  const manage = can('services.manage')
  const manageStaff = manage && can('staff.manage')
  const [showInactive, setShowInactive] = useState(false)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [editing, setEditing] = useState(null) // null | {} (new) | service
  const [managingCats, setManagingCats] = useState(false)
  // The owner lands on the service menu they manage; the front desk on the price list.
  const [tab, setTab] = useState(manage ? 'services' : 'prices')

  const services = useLoad(() => window.api.catalog.listServices({ includeInactive: manage && showInactive }), [manage, showInactive])
  const categories = useLoad(() => window.api.catalog.listCategories({ includeInactive: manage }), [manage])
  const staff = useLoad(() => (manageStaff ? window.api.staff.list({ includeInactive: true }) : Promise.resolve(null)), [manageStaff])
  const activeStaffFor = (serviceId) => (staff.data ?? []).filter((e) => e.isActive && e.serviceIds.includes(serviceId))

  const rows = useMemo(
    () =>
      (services.data ?? []).filter(
        (s) =>
          (!category || s.categoryId === Number(category)) &&
          (!query || s.name.toLowerCase().includes(query.toLowerCase()))
      ),
    [services.data, category, query]
  )
  const withPrices = services.data?.some((s) => s.priceMinor !== undefined)
  const cols = 4 + (withPrices ? 1 : 0) + (manage ? 1 : 0) + (manageStaff ? 1 : 0)

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Services</h1>
          <p className="muted">
            {tab === 'prices' ? 'Current price of every service — to answer customers quickly.' : manage ? 'Your service menu, prices and categories.' : 'Services available to select when registering visits.'}
          </p>
        </div>
        {manage && tab === 'services' && (
          <div className="row-gap">
            <button className="btn" onClick={() => setManagingCats(true)}>Service categories</button>
            <button className="btn btn-primary" onClick={() => setEditing({})} disabled={!categories.data?.some((c) => c.isActive)}>
              <Icon name="plus" /> Add service
            </button>
          </div>
        )}
      </div>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'prices'} className={`tab${tab === 'prices' ? ' active' : ''}`} onClick={() => setTab('prices')}>
          Price list
        </button>
        <button role="tab" aria-selected={tab === 'services'} className={`tab${tab === 'services' ? ' active' : ''}`} onClick={() => setTab('services')}>
          {manage ? 'Manage services' : 'All services'}
        </button>
      </div>

      {tab === 'prices' ? (
        <PriceList />
      ) : (
      <>
      {manage && categories.data?.length === 0 && (
        <div className="alert alert-info">Start by creating a category (for example “Hair” or “Skin”), then add services to it.</div>
      )}

      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Search services…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (inactive)'}</option>)}
        </select>
        {manage && (
          <label className="checkbox inline">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            <span>Show inactive</span>
          </label>
        )}
      </div>

      {services.error && <div className="alert alert-error">{services.error}</div>}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Service</th>
              <th>Category</th>
              <th>Duration</th>
              {withPrices && <th className="num">Price</th>}
              {manageStaff && <th>Employees</th>}
              <th>Status</th>
              {manage && <th className="col-actions" />}
            </tr>
          </thead>
          <tbody>
            {!services.data && <tr><td colSpan={cols} className="table-empty">Loading…</td></tr>}
            {services.data && rows.length === 0 && <tr><td colSpan={cols} className="table-empty">No services found.</td></tr>}
            {rows.map((s) => (
              <tr key={s.id} className={s.isActive ? '' : 'row-muted'}>
                <td>
                  <div className="cell-strong">{s.name}</div>
                  {s.description && <div className="cell-sub-muted">{s.description}</div>}
                </td>
                <td>{s.categoryName}</td>
                <td>{s.durationMinutes ? `${s.durationMinutes} min` : '—'}</td>
                {withPrices && <td className="num">{formatMoney(s.priceMinor)}</td>}
                {manageStaff && (
                  <td>
                    {(() => {
                      const who = activeStaffFor(s.id)
                      if (!staff.data) return null
                      if (who.length === 0) return <span className="badge badge-warning">None assigned</span>
                      return <span title={who.map((e) => e.fullName).join(', ')}>{who.length} <span className="cell-sub-muted">{who.slice(0, 3).map((e) => e.fullName).join(', ')}{who.length > 3 ? '…' : ''}</span></span>
                    })()}
                  </td>
                )}
                <td>{s.isActive ? <span className="badge badge-success">Active</span> : <span className="badge badge-neutral">Inactive</span>}</td>
                {manage && (
                  <td className="col-actions">
                    <button className="btn btn-sm" onClick={() => setEditing(s)}>Edit</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>
      )}

      {editing && (
        <ServiceFormModal
          service={editing.id ? editing : null}
          categories={categories.data ?? []}
          staff={manageStaff ? staff.data ?? [] : null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            services.reload()
            categories.reload()
            staff.reload()
          }}
        />
      )}
      {managingCats && (
        <CategoriesModal
          categories={categories.data ?? []}
          onClose={() => setManagingCats(false)}
          onChanged={() => {
            categories.reload()
            services.reload()
          }}
        />
      )}
    </div>
  )
}

function ServiceFormModal({ service, categories, staff, onClose, onSaved }) {
  const toast = useToast()
  const editing = !!service
  const [form, setForm] = useState({
    name: service?.name ?? '',
    categoryId: service?.categoryId ? String(service.categoryId) : String(categories.find((c) => c.isActive)?.id ?? ''),
    price: service ? minorToInput(service.priceMinor) : '',
    durationMinutes: service?.durationMinutes ? String(service.durationMinutes) : '',
    description: service?.description ?? '',
    isActive: service?.isActive ?? true
  })
  // Employees who perform this service (null: this user cannot assign employees).
  const [staffIds, setStaffIds] = useState(() => (staff ? new Set(staff.filter((e) => service && e.serviceIds.includes(service.id)).map((e) => e.id)) : null))
  const staffChoices = staff ? staff.filter((e) => e.isActive || staffIds?.has(e.id)) : []
  const toggleStaff = (id) =>
    setStaffIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const data = {
      name: form.name,
      categoryId: Number(form.categoryId),
      price: form.price,
      durationMinutes: form.durationMinutes ? Number(form.durationMinutes) : null,
      description: form.description
    }
    if (staffIds) data.staffIds = [...staffIds]
    try {
      if (editing) await window.api.catalog.updateService({ id: service.id, isActive: form.isActive, ...data })
      else await window.api.catalog.createService(data)
      toast.success(editing ? 'Service updated.' : `Service “${form.name.trim()}” added.`)
      onSaved()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={editing ? 'Edit service' : 'Add service'} onClose={onClose} busy={busy} width={540}>
      <form onSubmit={submit} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="field">
          <label htmlFor="sv-name">Service name</label>
          <input id="sv-name" className="input" value={form.name} onChange={set('name')} autoFocus />
        </div>
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="sv-cat">Category</label>
            <select id="sv-cat" className="select" value={form.categoryId} onChange={set('categoryId')}>
              {categories.filter((c) => c.isActive || String(c.id) === form.categoryId).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sv-price">Price (Rs)</label>
            <input id="sv-price" className="input" inputMode="decimal" value={form.price} onChange={set('price')} placeholder="1500" />
            {editing && <span className="hint">Changing the price does not affect past visits.</span>}
          </div>
        </div>
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="sv-dur">Duration in minutes (optional)</label>
            <input id="sv-dur" className="input" inputMode="numeric" value={form.durationMinutes} onChange={set('durationMinutes')} />
          </div>
          {editing && (
            <div className="field">
              <label>Status</label>
              <label className="checkbox">
                <input type="checkbox" checked={form.isActive} onChange={set('isActive')} />
                <span>Active (available for new visits)</span>
              </label>
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="sv-desc">Description (optional)</label>
          <textarea id="sv-desc" className="textarea" value={form.description} onChange={set('description')} />
        </div>
        {staffIds && (
          <div className="field">
            <label>Employees who perform this service</label>
            {staffChoices.length === 0 ? (
              <span className="hint">No employees yet. Add them in Staff &amp; Accounts → Employees.</span>
            ) : (
              <div className="service-staff-list" role="group" aria-label="Employees who perform this service">
                {staffChoices.map((e) => (
                  <label key={e.id} className="checkbox">
                    <input type="checkbox" checked={staffIds.has(e.id)} onChange={() => toggleStaff(e.id)} />
                    <span>
                      {e.fullName}
                      {e.jobRole ? <span className="cell-sub-muted"> · {e.jobRole}</span> : null}
                      {!e.isActive ? <span className="cell-sub-muted"> (deactivated)</span> : null}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <span className="hint">
              {staffIds.size === 0
                ? 'Nobody selected: this service cannot be booked until an employee is assigned.'
                : `${staffIds.size} selected. The same assignments appear on each employee’s profile.`}
            </span>
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !form.name.trim() || !form.price || !form.categoryId}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add service'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function CategoriesModal({ categories, onClose, onChanged }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [edit, setEdit] = useState(null) // { id, name }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function run(fn, msg) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      toast.success(msg)
      onChanged()
      return true
    } catch (err) {
      setError(err.message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Service categories" subtitle="Deactivating a category hides all its services from new visits." onClose={onClose} busy={busy} width={520}>
      {error && <div className="alert alert-error">{error}</div>}
      <form
        className="row-gap"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await run(() => window.api.catalog.createCategory({ name }), `Category “${name.trim()}” added.`)) setName('')
        }}
      >
        <input className="input grow" placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <button className="btn btn-primary" disabled={busy || !name.trim()}>Add</button>
      </form>
      <ul className="cat-list">
        {categories.map((c) => (
          <li key={c.id} className={c.isActive ? '' : 'row-muted'}>
            {edit?.id === c.id ? (
              <>
                <input className="input grow" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus />
                <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => (await run(() => window.api.catalog.updateCategory({ id: c.id, name: edit.name, isActive: c.isActive }), 'Category renamed.')) && setEdit(null)}>Save</button>
                <button className="btn btn-sm" onClick={() => setEdit(null)}>Cancel</button>
              </>
            ) : (
              <>
                <span className="grow">
                  <span className="cell-strong">{c.name}</span>
                  <span className="cell-sub-muted"> · {c.activeServices} active service{c.activeServices === 1 ? '' : 's'}</span>
                </span>
                {!c.isActive && <span className="badge badge-neutral">Inactive</span>}
                <button className="btn btn-sm" onClick={() => setEdit({ id: c.id, name: c.name })}>Rename</button>
                <button
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => run(() => window.api.catalog.updateCategory({ id: c.id, name: c.name, isActive: !c.isActive }), c.isActive ? 'Category deactivated.' : 'Category activated.')}
                >
                  {c.isActive ? 'Deactivate' : 'Activate'}
                </button>
              </>
            )}
          </li>
        ))}
        {categories.length === 0 && <li className="muted-text">No categories yet.</li>}
      </ul>
    </Modal>
  )
}
