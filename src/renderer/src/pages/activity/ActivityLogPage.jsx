/**
 * Activity Log (Super Admin only): the permanent history of everything done in Glamzone.
 * Read-only by design — records can be filtered, opened, exported and verified, never changed.
 * The backend refuses every Activity Log request from an Admin.
 */
import { useState } from 'react'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import { useToast } from '../../components/Toast'
import { useAuth } from '../../context/AuthContext'
import { useLoad, useDebounced } from '../../lib/useLoad'
import { DATE_PRESETS, customRange, formatDate, formatTime } from '../../lib/dates'

const PAGE = 50
const GROUP_BADGE = {
  security: 'badge-warning',
  payments: 'badge-success',
  sales: 'badge-success',
  accounts: 'badge-accent',
  settings: 'badge-accent',
  reports: 'badge-accent',
  backups: 'badge-accent'
}
const FAILURE = /failed|refused|denied|locked|blocked|void|delete|cancel/

export default function ActivityLogPage() {
  const toast = useToast()
  const { handleAuthError } = useAuth()
  const [preset, setPreset] = useState('week')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [userId, setUserId] = useState('')
  const [group, setGroup] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [openId, setOpenId] = useState(null)
  const [verifying, setVerifying] = useState(false)
  const [verify, setVerify] = useState(null)
  const [exporting, setExporting] = useState(false)
  const q = useDebounced(search.trim(), 300)

  const range = preset === 'custom' ? customRange(fromDate, toDate) : DATE_PRESETS[preset].range()
  const filters = { ...range, userId: userId || undefined, group: group || undefined, search: q || undefined }
  const meta = useLoad(() => window.api.activity.meta(), [])
  const list = useLoad(() => window.api.activity.list({ ...filters, limit: PAGE, offset: page * PAGE }), [preset, fromDate, toDate, userId, group, q, page])
  const count = list.data?.count ?? 0
  const reset = (fn) => (e) => (setPage(0), fn(e.target.value))

  async function runVerify() {
    setVerifying(true)
    try {
      setVerify(await window.api.activity.verify())
      list.reload()
    } catch (err) {
      if (!handleAuthError(err)) toast.error(err.message)
    } finally {
      setVerifying(false)
    }
  }

  async function exportCsv() {
    setExporting(true)
    try {
      const res = await window.api.activity.exportCsv(filters)
      if (res.saved) {
        toast.success(`Saved ${res.fileName} (${res.records} record${res.records === 1 ? '' : 's'}).`)
        list.reload()
      }
    } catch (err) {
      if (!handleAuthError(err)) toast.error(err.message)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Activity Log</h1>
          <p className="muted">Everything done in Glamzone, by whom and when. Records are permanent and cannot be edited or deleted.</p>
        </div>
        <div className="row-gap">
          <button className="btn" onClick={runVerify} disabled={verifying}>
            <Icon name="shield" size={16} /> {verifying ? 'Verifying…' : 'Verify activity log'}
          </button>
          <button className="btn" onClick={exportCsv} disabled={exporting || !count} title="Save the records shown below as CSV (opens in Excel)">
            <Icon name="download" size={16} /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </div>
      </div>

      {verify && <VerifyResult result={verify} onClose={() => setVerify(null)} onOpen={setOpenId} />}

      <div className="filters">
        <select className="select" value={preset} onChange={reset(setPreset)} aria-label="Date range">
          {Object.entries(DATE_PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
          <option value="custom">Custom dates…</option>
        </select>
        {preset === 'custom' && (
          <>
            <input type="date" className="input" value={fromDate} onChange={reset(setFromDate)} aria-label="From date" />
            <span className="muted-text">to</span>
            <input type="date" className="input" value={toDate} onChange={reset(setToDate)} aria-label="To date" />
          </>
        )}
        <select className="select" value={userId} onChange={reset(setUserId)} aria-label="User">
          <option value="">Everyone</option>
          {meta.data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}{u.active ? '' : ' (deactivated)'}</option>)}
          <option value="none">No signed-in user</option>
        </select>
        <select className="select" value={group} onChange={reset(setGroup)} aria-label="Category">
          <option value="">All categories</option>
          {meta.data?.groups.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
        </select>
        <div className="input-icon grow activity-search">
          <Icon name="search" size={16} />
          <input className="input" value={search} onChange={reset(setSearch)} placeholder="Search name, receipt or bill number, username…" aria-label="Search activity" maxLength={100} />
        </div>
      </div>

      {list.error && <div className="alert alert-error">{list.error}</div>}
      <div className="result-count">{list.data ? `${count.toLocaleString()} record${count === 1 ? '' : 's'}` : ' '}</div>
      <div className="table-wrap">
        <table className="table activity-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>User</th>
              <th>Activity</th>
              <th>Item</th>
              <th>Category</th>
            </tr>
          </thead>
          <tbody>
            {!list.data && list.loading && <tr><td colSpan={5} className="table-empty">Loading…</td></tr>}
            {list.data?.rows.length === 0 && <tr><td colSpan={5} className="table-empty">No activity matches these filters.</td></tr>}
            {list.data?.rows.map((r) => (
              <tr key={r.id} className="row-click" tabIndex={0} onClick={() => setOpenId(r.id)} onKeyDown={(e) => e.key === 'Enter' && setOpenId(r.id)}>
                <td className="nowrap">
                  <div className="cell-strong">{formatDate(r.at)}</div>
                  <div className="cell-sub-muted">{formatTime(r.at)}</div>
                </td>
                <td>
                  {r.userName ? <div className="cell-strong">{r.userName}</div> : <div className="muted-text">No signed-in user</div>}
                  {r.role && <div className="cell-sub-muted">{r.role === 'super_admin' ? 'Super Admin' : 'Admin'}</div>}
                </td>
                <td>
                  <div className={FAILURE.test(r.action) ? 'cell-strong text-danger' : 'cell-strong'}>{r.title}</div>
                  {r.summary && <div className="cell-sub-muted activity-summary">{r.summary}</div>}
                </td>
                <td>{r.reference ?? <span className="muted-text">—</span>}</td>
                <td><span className={`badge ${GROUP_BADGE[r.group] ?? 'badge-neutral'}`}>{r.groupLabel}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {count > PAGE && (
        <div className="pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Newer</button>
          <span>Page {page + 1} of {Math.ceil(count / PAGE)}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= count} onClick={() => setPage((p) => p + 1)}>Older</button>
        </div>
      )}

      {openId && <ActivityDetail id={openId} onClose={() => setOpenId(null)} />}
    </div>
  )
}

function VerifyResult({ result, onClose, onOpen }) {
  const when = `${formatDate(result.verifiedAt)} ${formatTime(result.verifiedAt)}`
  return (
    <div className={`alert ${result.ok ? 'alert-success' : 'alert-error'} verify-result`} role="status">
      <div className="verify-head">
        <strong>
          {result.ok
            ? `Activity log verified: ${result.checkedRecords.toLocaleString()} records checked, no problems found.`
            : `Activity log verification found ${result.issueCount} problem${result.issueCount === 1 ? '' : 's'}.`}
        </strong>
        <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
      </div>
      {!result.ok && (
        <ul className="verify-issues">
          {result.issues.map((i, n) => {
            // "Record #45 was changed…" -> the record number becomes a link to open it.
            const lead = `Record #${i.id} `
            return (
              <li key={n}>
                {i.id && i.message.startsWith(lead) ? (
                  <>
                    <button type="button" className="link-button" onClick={() => onOpen(i.id)}>Record #{i.id}</button> {i.message.slice(lead.length)}
                  </>
                ) : (
                  <>
                    {i.message}
                    {i.id ? <> <button type="button" className="link-button" onClick={() => onOpen(i.id)}>Open record #{i.id}</button></> : null}
                  </>
                )}
              </li>
            )
          })}
          {result.issueCount > result.issues.length && <li>…and {result.issueCount - result.issues.length} more.</li>}
        </ul>
      )}
      <p className="small verify-note">
        Checked {when}. Each record is linked to the one before it by a fingerprint, so records changed, removed, inserted or moved
        outside Glamzone are detected. This is tamper <em>evidence</em>, not absolute protection: someone with direct access to the
        database file who knows how could rebuild the whole chain. Keep backups on a separate drive to compare against.
      </p>
    </div>
  )
}

function ActivityDetail({ id, onClose }) {
  const rec = useLoad(() => window.api.activity.get({ id }), [id])
  const r = rec.data
  return (
    <Modal title={r ? r.title : 'Activity record'} subtitle={r ? `Record #${r.id} · ${formatDate(r.at)} ${formatTime(r.at)}` : null} onClose={onClose} width={620}
      footer={<button className="btn" onClick={onClose}>Close</button>}>
      {rec.error && <div className="alert alert-error">{rec.error}</div>}
      {!r && !rec.error && <p className="muted-text">Loading…</p>}
      {r && (
        <>
          <dl className="kv">
            <dt>User</dt>
            <dd>{r.userName ? `${r.userName}${r.username && r.username !== r.userName ? ` (${r.username})` : ''}` : 'No signed-in user'}</dd>
            <dt>Category</dt>
            <dd>{r.groupLabel}</dd>
            {r.reference && (<><dt>Item</dt><dd>{r.reference}</dd></>)}
            {r.summary && (<><dt>Summary</dt><dd>{r.summary}</dd></>)}
            <dt>Recorded action</dt>
            <dd className="path">{r.action}</dd>
          </dl>
          {r.fields.length > 0 && (
            <>
              <div className="subsection-title">Details</div>
              <dl className="kv activity-fields">
                {r.fields.map((f, i) => (
                  <div key={i} className="kv-row">
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          <p className="small muted-text" style={{ marginTop: 16 }}>Activity records are permanent. They cannot be edited or deleted.</p>
        </>
      )}
    </Modal>
  )
}
