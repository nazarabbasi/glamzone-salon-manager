/**
 * Visit history table. Financial columns render only when the backend actually
 * sent financial data (Super Admin); for Admin those fields do not exist at all.
 */
import { Link } from 'react-router-dom'
import { formatDate, formatTime } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { PAYMENT_LABEL } from '../../lib/status'



export default function VisitTable({ rows, onOpen, showCustomer = true, emptyText = 'No visits found.', loading }) {
  const withMoney = rows?.some((r) => r.bill !== undefined)
  const cols = 4 + (showCustomer ? 1 : 0) + (withMoney ? 1 : 0)
  return (
    <div className="table-wrap">
      <table className="table table-click">
        <thead>
          <tr>
            <th>Date</th>
            {showCustomer && <th>Customer</th>}
            <th>Services</th>
            <th>Staff</th>
            <th>Status</th>
            {withMoney && <th className="num">Bill</th>}
          </tr>
        </thead>
        <tbody>
          {loading && !rows && (
            <tr><td colSpan={cols} className="table-empty">Loading…</td></tr>
          )}
          {rows && rows.length === 0 && (
            <tr><td colSpan={cols} className="table-empty">{emptyText}</td></tr>
          )}
          {rows?.map((v) => {
            const staff = [...new Set(v.services.map((s) => s.staffName).filter(Boolean))]
            return (
              <tr key={v.id} onClick={() => onOpen(v)} className={v.status === 'cancelled' ? 'row-muted' : ''}>
                <td className="nowrap">
                  <div className="cell-strong">{formatDate(v.visitAt)}</div>
                  <div className="cell-sub-muted">{formatTime(v.visitAt)}</div>
                </td>
                {showCustomer && (
                  <td>
                    <Link to={`/customers/${v.customerId}`} onClick={(e) => e.stopPropagation()} className="link">
                      {v.customerName}
                    </Link>
                    {v.customerPhone && <div className="cell-sub-muted">{v.customerPhone}</div>}
                  </td>
                )}
                <td>
                  <div className="chips">
                    {v.services.map((s) => (
                      <span key={s.id} className="chip">{s.serviceName}</span>
                    ))}
                  </div>
                </td>
                <td>{staff.join(', ') || '—'}</td>
                <td>
                  {v.status === 'cancelled' ? (
                    <span className="badge badge-danger">Cancelled</span>
                  ) : (
                    <span className="badge badge-success">Completed</span>
                  )}
                  {v.correctionCount > 0 && <span className="badge badge-neutral badge-gap">Corrected</span>}
                </td>
                {withMoney && (
                  <td className="num nowrap">
                    {v.bill ? (
                      <>
                        <div className="cell-strong">{formatMoney(v.bill.totalMinor)}</div>
                        <div className="cell-sub-muted">{v.bill.isVoid ? 'Void' : PAYMENT_LABEL[v.bill.paymentStatus]}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
