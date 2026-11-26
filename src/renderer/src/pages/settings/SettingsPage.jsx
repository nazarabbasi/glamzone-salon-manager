/**
 * Owner settings (Super Admin only — the backend refuses settings:get/update for Admin), grouped
 * into sections with a navigation list: General, Account recovery, Attendance & reception, Receipt
 * printer, Inventory & barcode scanner, About this computer.
 * Services (shortcut to the service catalogue), Security (sign out after inactivity) and
 * Inventory preferences (barcode scanner). Values are stored in the database, so they survive
 * restarts and updates. Also: Receipt printer (thermal receipts). Phase 7 adds backups here.
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'
import { useLoad } from '../../lib/useLoad'
import { useBarcodeScanner, SCANNER_SETTING_EVENT } from '../../lib/barcode'
import ReceiptPrinterSettings from './ReceiptPrinterSettings'
import AttendanceSettings from './AttendanceSettings'
import AccountRecoverySettings from './AccountRecoverySettings'
import DiscountLimitSettings from './DiscountLimitSettings'

export default function SettingsPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const settings = useLoad(() => window.api.settings.get(), [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [lastScan, setLastScan] = useState(null)
  const enabled = settings.data?.barcodeScannerEnabled === true

  useBarcodeScanner(enabled, (code) => setLastScan(code))

  async function saveIdle(minutes) {
    setBusy(true)
    setError(null)
    try {
      await window.api.settings.update({ idleTimeoutMinutes: minutes })
      toast.success(`Staff will be signed out after ${minutes} minutes without activity.`)
      settings.reload()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggle() {
    setBusy(true)
    setError(null)
    try {
      await window.api.settings.update({ barcodeScannerEnabled: !enabled })
      toast.success(enabled ? 'Barcode scanner turned off.' : 'Barcode scanner turned on.')
      settings.reload()
      window.dispatchEvent(new Event(SCANNER_SETTING_EVENT)) // the global scan pop-up follows the setting
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const SECTIONS = [
    ['general', 'General', 'settings'],
    ['discounts', 'Employee discounts', 'percent'],
    ['recovery', 'Account recovery', 'shield'],
    ['attendance', 'Attendance & reception', 'fingerprint'],
    ['receipts', 'Receipt printer', 'printer'],
    ['inventory', 'Inventory & scanner', 'barcode'],
    ['about', 'About this computer', 'info']
  ]
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Settings</h1>
          <p className="muted">Owner settings. Every change is recorded in the Activity Log.</p>
        </div>
      </div>
      {(settings.error || error) && <div className="alert alert-error">{settings.error || error}</div>}

      <div className="settings-layout">
        <SettingsNav sections={SECTIONS} />
        <div className="settings-content">
          <section className="settings-section" id="settings-general">
            <h2>General</h2>
            <p className="muted">Services catalogue and sign-in security.</p>
            <div className="card">
              <div className="settings-row">
                <div className="grow">
                  <h3><Icon name="scissors" size={16} /> Services and prices</h3>
                  <p>
                    Add, edit or deactivate services and categories, and set standard prices. Staff only ever see active services, without
                    prices. Price changes apply to new visits only — past bills never change.
                  </p>
                </div>
                <button className="btn" onClick={() => navigate('/services')}>Open services</button>
              </div>
              <div className="settings-row">
                <div className="grow">
                  <h3><Icon name="lock" size={16} /> Sign out after inactivity</h3>
                  <p>
                    Anyone signed in is signed out automatically after this long without using the mouse, keyboard or touch screen.
                    A warning appears one minute before. Applies to everyone immediately.
                  </p>
                </div>
                <select
                  className="select"
                  style={{ width: 220 }}
                  aria-label="Sign out after inactivity"
                  value={settings.data?.idleTimeoutMinutes ?? ''}
                  disabled={busy || !settings.data}
                  onChange={(e) => saveIdle(Number(e.target.value))}
                >
                  {!settings.data && <option value="" disabled hidden>Loading…</option>}
                  {[10, 15, 30, 60].map((m) => (
                    <option key={m} value={m}>{m} minutes{m === 30 ? ' (recommended)' : ''}</option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          <section className="settings-section" id="settings-discounts">
            <h2>Employee discounts</h2>
            <p className="muted">How big a discount your employees may give without you.</p>
            <DiscountLimitSettings settings={settings.data} onSaved={settings.reload} />
          </section>

          <section className="settings-section" id="settings-recovery">
            <h2>Account recovery</h2>
            <p className="muted">How the owner gets back in after a forgotten password: by email, or with the recovery key.</p>
            <AccountRecoverySettings />
          </section>

          <section className="settings-section" id="settings-attendance">
            <h2 id="attendance-settings">Attendance &amp; reception</h2>
            <p className="muted">Fingerprint attendance, working-day rules, overtime and reception mode.</p>
            <AttendanceSettings settings={settings.data} onSaved={settings.reload} />
          </section>

          <section className="settings-section" id="settings-receipts">
            <h2>Receipt printer</h2>
            <p className="muted">The thermal printer customer receipts are printed on, and what they show.</p>
            <ReceiptPrinterSettings settings={settings.data} onSaved={settings.reload} />
          </section>

          <section className="settings-section" id="settings-inventory">
            <h2>Inventory &amp; barcode scanner</h2>
            <p className="muted">USB barcode scanner (keyboard mode, any brand).</p>
            <div className="card">
              <div className="settings-row">
                <div className="grow">
                  <h3><Icon name="barcode" size={16} /> Barcode scanner</h3>
                  <p>
                    When on, scanning a product on any screen — including the sign-in screen — opens the product with its stock and the
                    actions for its type. Receive stock and New sale add the scanned product to their list. Searching by name and typing
                    a barcode by hand always work, on or off.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-checked={enabled}
                  aria-label="Enable barcode scanner"
                  disabled={busy || !settings.data}
                  onClick={toggle}
                />
              </div>
              {enabled && (
                <div className="alert alert-info alert-tight" role="status">
                  {lastScan ? <>Scanner test: received <strong className="mono">{lastScan}</strong></> : 'Scanner test: scan any barcode now to check the scanner works.'}
                </div>
              )}
            </div>
          </section>

          <section className="settings-section" id="settings-about">
            <h2>About this computer</h2>
            <p className="muted">Version and database details, for support.</p>
            <SystemInfo />
          </section>
        </div>
      </div>
    </div>
  )
}

/** Section list; clicking scrolls to the section, and the visible section is highlighted. */
function SettingsNav({ sections }) {
  const [active, setActive] = useState(sections[0][0])
  useEffect(() => {
    const root = document.querySelector('.content')
    if (!root) return undefined
    const onScroll = () => {
      let current = sections[0][0]
      for (const [key] of sections) {
        const el = document.getElementById(`settings-${key}`)
        if (el && el.getBoundingClientRect().top - root.getBoundingClientRect().top < 140) current = key
      }
      setActive(current)
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => root.removeEventListener('scroll', onScroll)
  }, [sections])
  return (
    <nav className="settings-nav" aria-label="Settings sections">
      {sections.map(([key, label, icon]) => (
        <a
          key={key}
          href={`#settings-${key}`}
          className={active === key ? 'active' : ''}
          onClick={(e) => {
            e.preventDefault()
            setActive(key)
            document.getElementById(`settings-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }}
        >
          <Icon name={icon} size={16} /> {label}
        </a>
      ))}
    </nav>
  )
}

function SystemInfo() {
  const [info, setInfo] = useState(null)
  useEffect(() => {
    window.api.app.getInfo().then(setInfo).catch(() => {})
  }, [])
  return (
    <div className="card">
      <dl className="kv">
        <dt>Application</dt>
        <dd>{info ? `${info.name} v${info.version}` : '…'}</dd>
        <dt>Platform</dt>
        <dd>{info ? `Electron ${info.electron} · ${info.platform}` : '…'}</dd>
        <dt>Database</dt>
        <dd>{info?.database ? <span className="badge badge-success">Connected · schema v{info.database.schemaVersion}</span> : '…'}</dd>
        <dt>Data file</dt>
        <dd className="path">{info?.database?.file ?? '—'}</dd>
      </dl>
    </div>
  )
}
