import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import Icon from '../components/Icon'
import CopyrightFooter from '../components/CopyrightFooter'
import Modal from '../components/Modal'
import Portal from '../components/Portal'
import ChangePasswordForm from '../components/ChangePasswordForm'
import RecoveryKeyPanel from '../components/RecoveryKeyPanel'
import PasswordInput from '../components/PasswordInput'
import { useAuth, useIdleWarning } from '../context/AuthContext'
import { useToast } from '../components/Toast'
import { NAV_SECTIONS, ALL_NAV_ITEMS } from '../navigation'
import { ROLE_LABELS } from '../lib/format'
import { useAttendance, ScannerStatus } from '../context/AttendanceContext'
import { SidebarWordmark, Monogram } from '../components/Brand'

const COLLAPSE_KEY = 'glamzone.sidebarCollapsed'

/**
 * Main application frame: sidebar (filtered by the user's permissions) + top bar + page.
 */
export default function AppLayout() {
  const { pathname } = useLocation()
  const { user, can } = useAuth()
  // Longest matching nav path, so /customers/12 still highlights "Customers".
  const current = [...ALL_NAV_ITEMS]
    .sort((a, b) => b.path.length - a.path.length)
    .find((i) => (i.path === '/' ? pathname === '/' : pathname === i.path || pathname.startsWith(i.path + '/')))

  // Low/out-of-stock count for the sidebar badge; refreshed on navigation and every minute.
  const [lowStock, setLowStock] = useState(0)
  const canSeeInventory = can('inventory.view')
  useEffect(() => {
    if (!canSeeInventory) return undefined
    let alive = true
    const load = () =>
      window.api.inventory
        .summary()
        .then((s) => alive && setLowStock(s.lowCount + s.outCount))
        .catch(() => {})
    load()
    const t = setInterval(load, 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [pathname, canSeeInventory])

  // Collapsible sidebar (remembered on this computer): the wordmark becomes the G monogram.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1')
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1')
      return !c
    })
  // Page transitions: each main section enters with its own motion (styles: .page-enter[data-page]).
  const pageKey = current?.path === '/' ? 'dashboard' : (current?.path ?? pathname).replace(/^\//, '').split('/')[0] || 'page'

  const sections = NAV_SECTIONS.map((s) => ({
    ...s,
    items: s.items.filter((i) => !i.permission || can(i.permission))
  })).filter((s) => s.items.length)

  return (
    <div className={`app-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <Link to="/" className="brand-home" title="Glamzone — Dashboard">
            {collapsed ? <Monogram size={40} /> : <SidebarWordmark />}
          </Link>
        </div>

        <nav className="nav">
          {sections.map((section) => (
            <div key={section.title} className="nav-section">
              <div className="nav-section-title">{section.title}</div>
              {section.items.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  end={item.path === '/'}
                  className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                  title={collapsed ? item.label : undefined}
                >
                  <Icon name={item.icon} />
                  <span className="nav-label">{item.label}</span>
                  {item.badge === 'lowStock' && lowStock > 0 && (
                    <span className="nav-badge" title={`${lowStock} product${lowStock === 1 ? '' : 's'} low or out of stock`}>
                      {lowStock}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="sidebar-footer-text" title="Offline · all data is stored on this PC">
            Offline · stored on this PC
          </span>
          <button
            type="button"
            className="sidebar-toggle"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand the menu' : 'Collapse the menu'}
            title={collapsed ? 'Expand the menu' : 'Collapse the menu'}
          >
            <Icon name={collapsed ? 'panelRight' : 'panelLeft'} size={17} />
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          {/* Breadcrumb (section › page). The page itself carries the big title. */}
          <div className="topbar-title">
            <span>{NAV_SECTIONS.find((sec) => sec.items.includes(current))?.title ?? 'Glamzone'}</span>
            <span className="topbar-crumb-sep" aria-hidden="true">/</span>
            <strong>{current?.label ?? 'Glamzone'}</strong>
          </div>
          <div className="topbar-right">
            <TopbarScanner />
            <div className="topbar-meta">
              {new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
            </div>
            <UserMenu user={user} />
          </div>
        </header>
        <main className="content">
          {can('staff.manage') && <CnicKeyBanner />}
          {can('backup.manage') && <BackupReminder />}
          <div key={pathname} className="page-enter" data-page={pageKey}>
            <Outlet />
          </div>
        </main>
        <CopyrightFooter />
        <IdleWarning />
      </div>
    </div>
  )
}

/** Fingerprint scanner status in the top bar (only when attendance is switched on). */
function TopbarScanner() {
  const { backend } = useAttendance()
  if (!backend?.enabled) return null
  return <ScannerStatus compact />
}

/**
 * Super Admin only: CNIC numbers need the owner's action.
 *  - setup-needed: after the update that added CNIC storage, a new recovery key must be created
 *    (only a hash of the old one exists, so it cannot protect the CNIC key).
 *  - locked: this computer cannot open the CNIC key (e.g. a backup from another computer was
 *    restored); the recovery key unlocks it once.
 */
function CnicKeyBanner() {
  const { cnicKeyState } = useAuth()
  const { pathname } = useLocation()
  const [making, setMaking] = useState(false)
  if (pathname === '/staff' && !making) return null // the Employees tab shows this itself
  if (cnicKeyState === 'setup-needed') {
    return (
      <div className="alert alert-warning alert-row cnic-banner" role="status">
        <span>
          <strong>Action required: create a new recovery key.</strong> Glamzone now stores employee CNIC numbers encrypted, protected by your recovery key. Your
          current key cannot be used for this, so please create and safely store a new one. Until then, new employees cannot be added.
        </span>
        <button className="btn btn-sm btn-primary" onClick={() => setMaking(true)}>
          Create new recovery key
        </button>
        {making && <RegenerateRecoveryKeyModal onClose={() => setMaking(false)} />}
      </div>
    )
  }
  if (cnicKeyState === 'locked') {
    return (
      <div className="alert alert-warning alert-row cnic-banner" role="status">
        <span>
          <strong>CNIC access is locked on this computer.</strong> This happens after restoring a backup made on another computer. Unlock it once with your
          recovery key.
        </span>
        <Link className="btn btn-sm" to="/staff?cnic=unlock">
          Unlock CNIC access
        </Link>
      </div>
    )
  }
  return null
}

/**
 * Super Admin only: a reminder when no good backup was made for 3 days, or the USB drive has
 * had no backup for 7 days. Checked when signing in and every 10 minutes (never counts as activity).
 */
function BackupReminder() {
  const { pathname } = useLocation()
  const [status, setStatus] = useState(null)
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    let live = true
    const load = () =>
      window.api.backups.status().then(
        (s) => live && setStatus(s),
        () => {}
      )
    load()
    const t = setInterval(load, 10 * 60_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [pathname === '/backups'])
  if (!status || dismissed || pathname === '/backups') return null
  const r = status.reminders
  if (!r.noRecentBackup && !r.externalOverdue) return null
  return (
    <div className="alert alert-warning backup-reminder" role="status">
      <Icon name="alertTriangle" size={16} />
      <span>
        {r.noRecentBackup ? 'No backup has been made in the last 3 days.' : 'The USB backup drive has not received a backup for more than 7 days.'}{' '}
        <Link className="link" to="/backups">
          Open Backup &amp; Restore
        </Link>
      </span>
      <button type="button" className="btn btn-sm" onClick={() => setDismissed(true)}>
        Later
      </button>
    </div>
  )
}

/** Last-minute warning before automatic sign-out after inactivity. */
function IdleWarning() {
  const { idleDeadline, checkNow, stayActive } = useIdleWarning()
  const [now, setNow] = useState(() => Date.now())

  // Own clock: re-renders only this banner, once per second, on the second boundary of the
  // real deadline, so it reads 60, 59, 58 … 1 without skipping. No requests are made here.
  useEffect(() => {
    if (!idleDeadline) return undefined
    let timer
    const tick = () => {
      const t = Date.now()
      setNow(t)
      const left = idleDeadline - t
      if (left <= 0) {
        checkNow() // the backend has ended the session; this signs out straight away
        timer = setTimeout(tick, 500)
        return
      }
      timer = setTimeout(tick, (left % 1000 || 1000) + 15)
    }
    tick()
    return () => clearTimeout(timer)
  }, [idleDeadline, checkNow])

  if (!idleDeadline) return null
  const seconds = Math.max(Math.ceil((idleDeadline - now) / 1000), 0)
  if (seconds > 60) return null
  return (
    <div className="idle-warning" role="alertdialog" aria-label="Signing out soon">
      <div>
        <strong className="idle-countdown">
          {seconds > 0 ? (
            <>
              You'll be signed out in {seconds} second{seconds === 1 ? '' : 's'}
            </>
          ) : (
            'Signing out…'
          )}
        </strong>
        <div className="small">No activity for a while. Move the mouse or press a key to stay signed in.</div>
      </div>
      <button className="btn btn-primary" onClick={stayActive}>
        Stay signed in
      </button>
    </div>
  )
}

function UserMenu({ user }) {
  const { logout, can } = useAuth()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [changing, setChanging] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [pos, setPos] = useState(null)
  const chipRef = useRef(null)
  const menuRef = useRef(null)

  // The menu is rendered under <body> (see Portal), positioned from the account button: it is drawn above
  // every page element and nothing on the page can take its clicks. It follows the button when the window
  // is resized or anything scrolls.
  const place = useCallback(() => {
    const r = chipRef.current?.getBoundingClientRect()
    if (r)
      setPos({
        top: Math.round(r.bottom + 8),
        right: Math.round(document.documentElement.clientWidth - r.right)
      })
  }, [])

  useLayoutEffect(() => {
    if (!open) return undefined
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, place])

  const close = useCallback((refocus = false) => {
    setOpen(false)
    if (refocus) chipRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const inside = (t) => chipRef.current?.contains(t) || menuRef.current?.contains(t)
    const onDown = (e) => !inside(e.target) && close()
    const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), close(true))
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])

  // Opening moves focus to the first item (menu-button pattern); arrows, Home and End move between items.
  useEffect(() => {
    if (open && pos) menuRef.current?.querySelector('[role=menuitem]')?.focus()
  }, [open, pos])

  const onMenuKey = (e) => {
    const items = [...(menuRef.current?.querySelectorAll('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement)
    const go = (n) => (e.preventDefault(), items[(n + items.length) % items.length]?.focus())
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(items.length - 1)
    else if (e.key === 'Tab') close()
  }

  const initials = user.displayName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

  return (
    <div className="user-menu">
      <button
        ref={chipRef}
        className="user-chip"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => e.key === 'ArrowDown' && !open && (e.preventDefault(), setOpen(true))}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'account-menu' : undefined}
      >
        <span className="avatar">{initials}</span>
        <span className="user-chip-text">
          <span className="user-chip-name">{user.displayName}</span>
          <span className="user-chip-role">{ROLE_LABELS[user.role]}</span>
        </span>
        <Icon name="chevron" size={16} />
      </button>
      {open && pos && (
        <Portal>
          <div
            id="account-menu"
            className="menu account-menu"
            role="menu"
            aria-label="Account"
            ref={menuRef}
            style={{ top: pos.top, right: pos.right }}
            onKeyDown={onMenuKey}
          >
            <div className="menu-header">
              Signed in as <strong>{user.username}</strong>
            </div>
            <button className="menu-item" role="menuitem" onClick={() => (close(), setChanging(true))}>
              <Icon name="key" /> Change password
            </button>
            {can('account.recovery_key') && (
              <button className="menu-item" role="menuitem" onClick={() => (close(), setRegenerating(true))}>
                <Icon name="shield" /> New recovery key
              </button>
            )}
            <button className="menu-item" role="menuitem" onClick={() => (close(), logout())}>
              <Icon name="logout" /> Sign out
            </button>
          </div>
        </Portal>
      )}
      {changing && (
        <Modal title="Change password" onClose={() => setChanging(false)}>
          <ChangePasswordForm
            onCancel={() => setChanging(false)}
            onDone={() => {
              setChanging(false)
              toast.success('Your password has been changed.')
            }}
          />
        </Modal>
      )}
      {regenerating && <RegenerateRecoveryKeyModal onClose={() => setRegenerating(false)} />}
    </div>
  )
}

/** Owner generates a replacement recovery key (current password required). */
export function RegenerateRecoveryKeyModal({ onClose }) {
  const { acknowledgeRecoveryKey } = useAuth()
  const toast = useToast()
  const [password, setPassword] = useState('')
  const [key, setKey] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await window.api.auth.regenerateRecoveryKey({
        currentPassword: password
      })
      setKey(res.recoveryKey)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="New recovery key"
      subtitle={key ? null : 'Creating a new key immediately invalidates your old one. It also protects the encrypted employee CNIC numbers, so keep it safe.'}
      onClose={key ? () => {} : onClose}
      busy={busy || !!key}
      width={540}
    >
      {key ? (
        <RecoveryKeyPanel
          recoveryKey={key}
          doneLabel="Done"
          onDone={() => {
            acknowledgeRecoveryKey()
            toast.success('Your new recovery key is active.')
            onClose()
          }}
        />
      ) : (
        <form onSubmit={submit} noValidate>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="field">
            <label htmlFor="rk-pw">Your current password</label>
            <PasswordInput id="rk-pw" value={password} onChange={setPassword} autoFocus />
          </div>
          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy || !password}>
              {busy ? 'Generating…' : 'Generate new key'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
