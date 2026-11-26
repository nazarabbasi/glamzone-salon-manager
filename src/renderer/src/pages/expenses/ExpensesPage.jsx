/**
 * Owner: salon operating expenses. Edits need a reason and keep before/after history;
 * deleting needs a reason and keeps the record. Stock purchases are NOT entered here —
 * they come from Receive stock, so they are never counted twice.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { formatDateTime } from '../../lib/format'
import { formatMoney, minorToInput } from '../../lib/money'
import { formatPkDate, pkToday } from '../../lib/periods'
import { PeriodPicker, initialPeriod } from '../finance/common'

const PAGE = 100
const METHOD_LABEL = { cash: 'Cash', card: 'Card', online: 'Online', bank: 'Bank transfer' }

export default function ExpensesPage() {
  const [period, setPeriod] = useState(initialPeriod('thisMonth'))
  const [categoryId, setCategoryId] = useState('')
  const [query, setQuery] = useState('')
  const [showDeleted, setShowDeleted] = useState(false)
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState(null) // {} for new, expense for edit
  const [open, setOpen] = useState(null)
  const [managingCats, setManagingCats] = useState(false)
  const q = useDebounced(query)
  const cats = useLoad(() => window.api.expenses.listCategories({ includeInactive: true }), [])
  const list = useLoad(
    () => window.api.expenses.list({ from: period.from, to: period.to, categoryId: categoryId ? Number(categoryId) : undefined, query: q || undefined, includeDeleted: showDeleted, limit: PAGE, offset: page * PAGE }),
    [period.from, period.to, categoryId, q, showDeleted, page]
  )
  const count = list.data?.count ?? 0
  const reset = (fn) => (v) => (setPage(0), fn(v))

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Expenses</h1>
          <p className="muted">Rent, salaries, utilities and other running costs. Stock purchases are recorded in <Link to="/inventory/receive" className="link">Receive stock</Link>, not here.</p>
        </div>
        <div className="row-gap">
          <button className="btn" onClick={() => setManagingCats(true)}>Categories</button>
          <button className="btn btn-primary" onClick={() => setEditing({})}><Icon name="plus" /> Add expense</button>
        </div>
      </div>
      <div className="filters">
        <div className="input-icon">
          <Icon name="search" size={16} />
          <input className="input" placeholder="Description, paid to, reference…" value={query} onChange={(e) => reset(setQuery)(e.target.value)} />
        </div>
        <PeriodPicker value={period} onChange={reset(setPeriod)} allowAll />
        <select className="select" aria-label="Category" value={categoryId} onChange={(e) => reset(setCategoryId)(e.target.value)}>
          <option value="">All categories</option>
          {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (inactive)'}</option>)}
        </select>
        <label className="checkbox"><input type="checkbox" checked={showDeleted} onChange={(e) => reset(setShowDeleted)(e.target.checked)} /> Show deleted</label>
      </div>
      {list.error && <div className="alert alert-error">{list.error}</div>}
      <div className="result-count">{list.data ? `${count} expense${count === 1 ? '' : 's'} · total ${formatMoney(list.data.amountMinor)}${showDeleted ? ' (deleted excluded from total)' : ''}` : ' '}</div>
      <div className="table-wrap">
        <table className="table table-click">
          <thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Paid to</th><th>Method</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {!list.data && list.loading && <tr><td colSpan={6} className="table-empty">Loading…</td></tr>}
            {list.data?.rows.length === 0 && <tr><td colSpan={6} className="table-empty">No expenses in this period.</td></tr>}
            {list.data?.rows.map((e) => (
              <tr key={e.id} onClick={() => setOpen(e.id)} className={e.isDeleted ? 'row-muted' : ''}>
                <td className="nowrap">{formatPkDate(e.date)}</td>
                <td>{e.categoryName}</td>
                <td>
                  {e.description}
                  {e.isDeleted && <span className="badge badge-danger badge-gap">Deleted</span>}
                  {e.editCount > 0 && <span className="badge badge-neutral badge-gap">Edited</span>}
                </td>
                <td>{e.payee ?? e.staffName ?? '—'}</td>
                <td>{e.paymentMethod ? METHOD_LABEL[e.paymentMethod] : '—'}</td>
                <td className="num">{formatMoney(e.amountMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {count > PAGE && (
        <div className="pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(count / PAGE)}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= count} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}
      {editing && (
        <ExpenseFormModal expense={editing.id ? editing : null} categories={cats.data ?? []} onClose={() => setEditing(null)}
          onSaved={(e) => (setEditing(null), list.reload(), cats.reload(), e && setOpen(e.id))} />
      )}
      {open && !editing && <ExpenseDetailModal id={open} onClose={() => setOpen(null)} onEdit={(e) => setEditing(e)} onChanged={list.reload} />}
      {managingCats && <CategoriesModal onClose={() => (setManagingCats(false), cats.reload())} />}
    </div>
  )
}

function ExpenseFormModal({ expense, categories, onClose, onSaved }) {
  const { handleAuthError } = useAuth()
  const toast = useToast()
  const staff = useLoad(() => window.api.staff.list({ includeInactive: true }), [])
  const [f, setF] = useState({
    categoryId: expense?.categoryId ? String(expense.categoryId) : '',
    amount: expense ? minorToInput(expense.amountMinor) : '',
    date: expense?.date ?? pkToday(),
    description: expense?.description ?? '',
    paymentMethod: expense?.paymentMethod ?? 'cash',
    payee: expense?.payee ?? '',
    reference: expense?.reference ?? '',
    notes: expense?.notes ?? '',
    staffId: expense?.staffId ? String(expense.staffId) : '',
    reason: ''
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }))
  const choices = categories.filter((c) => c.isActive || c.id === expense?.categoryId)
  const salary = /salar|wage/i.test(categories.find((c) => String(c.id) === f.categoryId)?.name ?? '')

  async function save(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const payload = {
      categoryId: Number(f.categoryId) || undefined,
      amount: f.amount,
      date: f.date,
      description: f.description,
      paymentMethod: f.paymentMethod || null,
      payee: f.payee || null,
      reference: f.reference || null,
      notes: f.notes || null,
      staffId: f.staffId ? Number(f.staffId) : null
    }
    try {
      const saved = expense ? await window.api.expenses.update({ id: expense.id, reason: f.reason, ...payload }) : await window.api.expenses.create(payload)
      toast.success(expense ? 'Expense updated.' : 'Expense added.')
      onSaved(expense ? saved : null)
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={expense ? 'Edit expense' : 'Add expense'} onClose={onClose} busy={busy} width={560}>
      <form onSubmit={save} noValidate>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="ex-cat">Category</label>
            <select id="ex-cat" className="select" value={f.categoryId} onChange={set('categoryId')}>
              <option value="">Choose…</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ex-date">Date</label>
            <input id="ex-date" type="date" className="input" max={pkToday()} value={f.date} onChange={set('date')} />
          </div>
          <div className="field">
            <label htmlFor="ex-amount">Amount (Rs)</label>
            <input id="ex-amount" className="input" inputMode="decimal" value={f.amount} onChange={set('amount')} />
          </div>
          <div className="field">
            <label htmlFor="ex-method">Paid by</label>
            <select id="ex-method" className="select" value={f.paymentMethod} onChange={set('paymentMethod')}>
              <option value="">Not recorded</option>
              {Object.entries(METHOD_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="ex-desc">Description</label>
          <input id="ex-desc" className="input" maxLength={500} value={f.description} onChange={set('description')} placeholder="e.g. November shop rent" />
        </div>
        <div className="grid-form-2">
          <div className="field">
            <label htmlFor="ex-payee">Paid to (optional)</label>
            <input id="ex-payee" className="input" maxLength={120} value={f.payee} onChange={set('payee')} />
          </div>
          <div className="field">
            <label htmlFor="ex-ref">Reference / receipt no. (optional)</label>
            <input id="ex-ref" className="input" maxLength={60} value={f.reference} onChange={set('reference')} />
          </div>
        </div>
        {(salary || f.staffId) && (
          <div className="field">
            <label htmlFor="ex-staff">Staff member (for salaries)</label>
            <select id="ex-staff" className="select" value={f.staffId} onChange={set('staffId')}>
              <option value="">None</option>
              {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.fullName}{s.isActive === false ? ' (inactive)' : ''}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="ex-notes">Notes (optional)</label>
          <textarea id="ex-notes" className="textarea" rows={2} maxLength={1000} value={f.notes} onChange={set('notes')} />
        </div>
        {expense && (
          <div className="field">
            <label htmlFor="ex-reason">Reason for this change</label>
            <input id="ex-reason" className="input" maxLength={300} value={f.reason} onChange={set('reason')} placeholder="Required — kept in the expense history" />
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || (expense && !f.reason.trim())}>{busy ? 'Saving…' : expense ? 'Save changes' : 'Add expense'}</button>
        </div>
      </form>
    </Modal>
  )
}

const FIELD_LABELS = { category: 'Category', amountMinor: 'Amount', date: 'Date', description: 'Description', paymentMethod: 'Paid by', payee: 'Paid to', reference: 'Reference', notes: 'Notes', staff: 'Staff' }
const showValue = (k, v) => (v === null || v === undefined || v === '' ? '—' : k === 'amountMinor' ? formatMoney(v) : k === 'paymentMethod' ? METHOD_LABEL[v] : k === 'date' ? formatPkDate(v) : String(v))

function ExpenseDetailModal({ id, onClose, onEdit, onChanged }) {
  const { handleAuthError } = useAuth()
  const toast = useToast()
  const e = useLoad(() => window.api.expenses.get({ id }), [id])
  const [deleting, setDeleting] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const x = e.data

  async function remove() {
    setBusy(true)
    setError(null)
    try {
      await window.api.expenses.delete({ id, reason })
      toast.success('Expense deleted. It stays in the history.')
      setDeleting(false)
      e.reload()
      onChanged()
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={x ? x.description : 'Expense'} subtitle={x ? `${x.categoryName} · ${formatPkDate(x.date)}` : ''} onClose={onClose} busy={busy} width={600}>
      {e.error && <div className="alert alert-error">{e.error}</div>}
      {x && (
        <>
          {x.isDeleted && <div className="alert alert-error">Deleted by {x.deletedBy} on {formatDateTime(x.deletedAt)}: {x.deleteReason}</div>}
          <dl className="kv">
            <dt>Amount</dt><dd className="cell-strong">{formatMoney(x.amountMinor)}</dd>
            <dt>Paid by</dt><dd>{x.paymentMethod ? METHOD_LABEL[x.paymentMethod] : '—'}</dd>
            <dt>Paid to</dt><dd>{x.payee ?? '—'}</dd>
            {x.staffName && (<><dt>Staff</dt><dd>{x.staffName}</dd></>)}
            <dt>Reference</dt><dd>{x.reference ?? '—'}</dd>
            {x.notes && (<><dt>Notes</dt><dd>{x.notes}</dd></>)}
            <dt>Recorded</dt><dd>{formatDateTime(x.createdAt)} by {x.createdBy}</dd>
          </dl>
          <h3 className="section-title small-title">History</h3>
          <ul className="history">
            {x.history.map((h, i) => (
              <li key={i} className="history-item">
                <div className="history-head">
                  <strong>{h.action === 'create' ? 'Created' : h.action === 'edit' ? 'Edited' : 'Deleted'}</strong>
                  <span className="muted-text small">{formatDateTime(h.at)} · {h.by}</span>
                </div>
                {h.reason && <div className="history-reason">“{h.reason}”</div>}
                {h.action === 'edit' && (
                  <ul className="diff-list">
                    {Object.keys(FIELD_LABELS).filter((k) => h.before[k] !== h.after[k]).map((k) => (
                      <li key={k}>{FIELD_LABELS[k]}: <span className="diff-removed">{showValue(k, h.before[k])}</span> → <span className="diff-added">{showValue(k, h.after[k])}</span></li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {deleting ? (
            <div className="cancel-box">
              <div className="field">
                <label htmlFor="del-reason">Reason for deleting</label>
                <input id="del-reason" className="input" maxLength={300} value={reason} onChange={(ev) => setReason(ev.target.value)} autoFocus />
              </div>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="form-actions">
                <button className="btn" onClick={() => setDeleting(false)} disabled={busy}>Keep</button>
                <button className="btn btn-danger-solid" onClick={remove} disabled={busy || !reason.trim()}>{busy ? 'Deleting…' : 'Delete expense'}</button>
              </div>
            </div>
          ) : (
            <div className="form-actions">
              {!x.isDeleted && <button className="btn btn-danger" onClick={() => setDeleting(true)}>Delete…</button>}
              {!x.isDeleted && <button className="btn" onClick={() => onEdit(x)}><Icon name="edit" /> Edit</button>}
              <button className="btn btn-primary" onClick={onClose}>Close</button>
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

function CategoriesModal({ onClose }) {
  const { handleAuthError } = useAuth()
  const toast = useToast()
  const cats = useLoad(() => window.api.expenses.listCategories({ includeInactive: true }), [])
  const [name, setName] = useState('')
  const [editing, setEditing] = useState(null) // { id, name }
  const [error, setError] = useState(null)

  const run = async (fn, msg) => {
    setError(null)
    try {
      await fn()
      toast.success(msg)
      cats.reload()
      return true
    } catch (err) {
      if (!handleAuthError(err)) setError(err.message)
      return false
    }
  }

  return (
    <Modal title="Expense categories" subtitle="Turn off categories you no longer use; past expenses keep them." onClose={onClose} width={520}>
      {error && <div className="alert alert-error">{error}</div>}
      <form className="input-with-action" onSubmit={async (e) => (e.preventDefault(), name.trim() && (await run(() => window.api.expenses.createCategory({ name }), 'Category added.')) && setName(''))}>
        <input className="input" placeholder="New category, e.g. Laundry" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} aria-label="New category name" />
        <button className="btn" disabled={!name.trim()}>Add</button>
      </form>
      <ul className="cat-list">
        {cats.data?.map((c) => (
          <li key={c.id} className={c.isActive ? '' : 'row-muted'}>
            {editing?.id === c.id ? (
              <form className="input-with-action grow" onSubmit={async (e) => (e.preventDefault(), (await run(() => window.api.expenses.updateCategory({ id: c.id, name: editing.name, isActive: c.isActive }), 'Category renamed.')) && setEditing(null))}>
                <input className="input" value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus aria-label="Category name" />
                <button className="btn btn-sm">Save</button>
                <button type="button" className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <span className="grow">{c.name} <span className="muted-text small">{c.expenseCount} expense{c.expenseCount === 1 ? '' : 's'}</span></span>
                <button className="link-button" onClick={() => setEditing({ id: c.id, name: c.name })}>Rename</button>
                <button className="link-button" onClick={() => run(() => window.api.expenses.updateCategory({ id: c.id, name: c.name, isActive: !c.isActive }), c.isActive ? 'Category turned off.' : 'Category turned on.')}>
                  {c.isActive ? 'Turn off' : 'Turn on'}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="form-actions"><button className="btn btn-primary" onClick={onClose}>Done</button></div>
    </Modal>
  )
}
