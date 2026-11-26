/**
 * Customer profile: contact details, a summary that makes the last visit obvious, notes, and the
 * complete visit history (newest first) — every visit opens in place with its full details.
 * New visit (primary) and Collect payment are one click away. Super Admin: amounts, receipts, delete.
 */
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import CustomerForm from './CustomerForm'
import VisitDetailModal from '../visits/VisitDetailModal'
import VisitHistory, { servicesLine } from './VisitHistory'
import { initials } from '../visits/pickers'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad } from '../../lib/useLoad'
import { formatDate, formatTime } from '../../lib/dates'
import { formatMoney } from '../../lib/money'

export default function CustomerDetailPage() {
  const { id } = useParams()
  const customerId = Number(id)
  const navigate = useNavigate()
  const toast = useToast()
  const { can, handleAuthError } = useAuth()
  const owner = can('finance.view')
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [openVisit, setOpenVisit] = useState(null)

  const customer = useLoad(() => window.api.customers.get({ id: customerId }), [customerId])
  const history = useLoad(() => window.api.customers.history({ id: customerId }), [customerId])
  const reloadAll = () => (customer.reload(), history.reload())

  if (customer.error) {
    return (
      <div className="page">
        <Link to="/customers" className="back-link"><Icon name="arrowLeft" size={16} /> Customers</Link>
        <div className="alert alert-error">{customer.error}</div>
      </div>
    )
  }
  const c = customer.data
  if (!c) return <div className="page"><p className="muted">Loading…</p></div>
  const s = history.data?.summary

  return (
    <div className="page">
      <Link to="/customers" className="back-link"><Icon name="arrowLeft" size={16} /> Customers</Link>

      <div className="profile-header card">
        <div className="avatar avatar-xl">{initials(c.fullName)}</div>
        <div className="grow">
          <h1>{c.fullName}</h1>
          <div className="profile-meta">
            {c.phone && <span><Icon name="phone" size={14} /> {c.phone}</span>}
            {c.email && <span><Icon name="mail" size={14} /> {c.email}</span>}
            {c.address && <span><Icon name="info" size={14} /> {c.address}</span>}
            <span className="muted-text">Customer since {formatDate(c.createdAt)}</span>
          </div>
        </div>
        <div className="row-gap">
          {can('customers.edit') && <button className="btn" onClick={() => setEditing(true)}><Icon name="edit" /> Edit</button>}
          {can('payments.record') && (
            <button className="btn" onClick={() => navigate(`/checkout?customer=${c.id}`)}><Icon name="cash" /> Collect payment</button>
          )}
          {can('visits.create') && (
            <button className="btn btn-primary" onClick={() => navigate(`/visits/new?customer=${c.id}`)}>
              <Icon name="plus" /> New visit
            </button>
          )}
        </div>
      </div>

      <div className="vh-summary">
        <div className="card vh-last">
          <div className="vh-last-title">Last visit</div>
          {s?.lastVisit ? (
            <>
              <div className="vh-last-when">{formatDate(s.lastVisit.at)} <span className="muted-text small">{formatTime(s.lastVisit.at)}</span></div>
              <div className="small">{servicesLine(s.lastVisit)}</div>
            </>
          ) : (
            <div className="vh-last-when">{history.loading ? '…' : 'No visits yet'}</div>
          )}
        </div>
        <div className="stat">
          <div className="stat-label">Visits</div>
          <div className="stat-value">{s?.visitCount ?? '–'}</div>
          <div className="stat-foot">{s?.firstVisitAt ? `since ${formatDate(s.firstVisitAt)}` : ' '}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Usual stylist</div>
          <div className="stat-value stat-value-sm">{s?.usualStaff ?? '—'}</div>
          <div className="stat-foot">{s?.favouriteServices?.length ? `Often: ${s.favouriteServices.map((f) => f.name).join(', ')}` : ' '}</div>
        </div>
        {owner && s ? (
          <div className={`stat${s.outstandingMinor > 0 ? ' stat-danger' : ''}`}>
            <div className="stat-label">Total billed</div>
            <div className="stat-value stat-value-sm">{formatMoney(s.totalBilledMinor)}</div>
            <div className="stat-foot">{s.outstandingMinor > 0 ? `Outstanding ${formatMoney(s.outstandingMinor)}` : 'Nothing outstanding'}</div>
          </div>
        ) : (
          <div className={`stat${s?.openCount ? ' stat-warn' : ''}`}>
            <div className="stat-label">Bills not fully paid</div>
            <div className="stat-value">{s ? s.openCount : '–'}</div>
            <div className="stat-foot">{s?.openCount ? 'Collect payment to settle' : 'All paid'}</div>
          </div>
        )}
      </div>

      {c.notes && (
        <div className="note-box">
          <div className="note-label">Customer notes</div>
          {c.notes}
        </div>
      )}

      <div className="section-head">
        <h2 className="section-title">Visit history</h2>
        {can('customers.delete') && <button className="btn btn-sm btn-danger" onClick={() => setDeleting(true)}>Delete customer</button>}
      </div>
      {history.error && <div className="alert alert-error">{history.error}</div>}
      {history.data ? (
        <VisitHistory
          key={customerId}
          history={history.data}
          owner={owner}
          onOpenVisit={async (visitId) => setOpenVisit(await window.api.visits.get({ id: visitId }).catch((e) => (toast.error(e.message), null)))}
        />
      ) : (
        <p className="muted">Loading history…</p>
      )}

      {editing && (
        <Modal title="Edit customer" onClose={() => setEditing(false)} width={600}>
          <CustomerForm
            customer={c}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              toast.success('Customer updated.')
              setEditing(false)
              reloadAll()
            }}
            onUseExisting={(m) => {
              setEditing(false)
              navigate(`/customers/${m.id}`)
            }}
          />
        </Modal>
      )}

      {deleting && (
        <DeleteCustomerModal
          customer={c}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            toast.success(`${c.fullName} was deleted. Their visit history is kept for records.`)
            navigate('/customers')
          }}
          onError={(err) => !handleAuthError(err) && toast.error(err.message)}
        />
      )}

      {openVisit && <VisitDetailModal visit={openVisit} onClose={() => setOpenVisit(null)} onChanged={reloadAll} />}
    </div>
  )
}

function DeleteCustomerModal({ customer, onClose, onDeleted, onError }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  async function confirm() {
    setBusy(true)
    try {
      await window.api.customers.delete({ id: customer.id, reason })
      onDeleted()
    } catch (err) {
      onError(err)
      setBusy(false)
    }
  }
  return (
    <Modal title={`Delete ${customer.fullName}?`} onClose={onClose} busy={busy} width={460}>
      <p className="modal-message">
        The customer will be removed from lists and searches. Their {customer.visitCount} visit
        {customer.visitCount === 1 ? '' : 's'} and bills are kept for your records and reports.
      </p>
      <div className="field" style={{ marginTop: 16 }}>
        <label htmlFor="del-reason">Reason</label>
        <input id="del-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Duplicate record" autoFocus />
      </div>
      <div className="form-actions">
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-danger-solid" onClick={confirm} disabled={busy || !reason.trim()}>
          {busy ? 'Deleting…' : 'Delete customer'}
        </button>
      </div>
    </Modal>
  )
}
