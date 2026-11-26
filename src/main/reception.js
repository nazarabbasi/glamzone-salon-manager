/**
 * Reception mode (docs/fingerprint-attendance.md §7). Everything here applies only while fingerprint
 * attendance is switched on — with attendance off Glamzone behaves exactly as before.
 *
 *  - Opens maximized on the sign-in screen (with the attendance panel).
 *  - Start with Windows (setting): registered for the signed-in Windows user. Windows sign-in stays
 *    manual — Glamzone never configures automatic Windows login.
 *  - Close button keeps Glamzone in the tray (setting); Quit from the tray menu. Scanning pauses while
 *    hidden (HID only scans for the window in front).
 *  - Never forces itself in front of other windows: when it has been in the background for a few
 *    minutes the taskbar button flashes instead.
 *  - Keeps the screen and computer awake (or only the computer, once display-off has been validated).
 */
import { app, Menu, Tray, nativeImage, powerSaveBlocker } from 'electron'
import { getSetting, OWNER_SETTINGS } from './services/settings'
import trayIcon16 from '../../resources/branding/05_Glamzone_App_Icon_16.png?asset'
import trayIcon32 from '../../resources/branding/05_Glamzone_App_Icon_32.png?asset'

const FLASH_AFTER_MS = 3 * 60_000
const setting = (db, key) => getSetting(db, key, OWNER_SETTINGS[key].default)

/** Tray icon: the Glamzone G app icon (resources/branding, 16 + 32 px for normal and high-DPI trays). */
function trayIcon() {
  const img = nativeImage.createFromPath(trayIcon16)
  try {
    img.addRepresentation({ scaleFactor: 2, buffer: nativeImage.createFromPath(trayIcon32).toPNG() })
  } catch {
    /* the 16 px icon alone is fine */
  }
  return img
}

/**
 * @param {{ getDb: () => import('better-sqlite3').Database, isDev: boolean, logger?: Console }} deps
 */
export function createReception({ getDb, isDev, logger = console }) {
  let win = null
  let tray = null
  let blocker = { id: null, type: null }
  let quitting = false
  let flashTimer = null
  let toldAboutTray = false
  let cfg = { enabled: false, closeToTray: true, startWithWindows: false, allowDisplayOff: false }

  const read = () => {
    try {
      const db = getDb()
      return {
        enabled: setting(db, 'attendance_enabled') === true,
        closeToTray: setting(db, 'reception_close_to_tray') === true,
        startWithWindows: setting(db, 'reception_start_with_windows') === true,
        allowDisplayOff: setting(db, 'reception_allow_display_off') === true
      }
    } catch {
      return cfg
    }
  }

  function applyPower() {
    const want = cfg.enabled ? (cfg.allowDisplayOff ? 'prevent-app-suspension' : 'prevent-display-sleep') : null
    if (blocker.type === want) return
    if (blocker.id !== null && powerSaveBlocker.isStarted(blocker.id)) powerSaveBlocker.stop(blocker.id)
    blocker = want ? { id: powerSaveBlocker.start(want), type: want } : { id: null, type: null }
  }

  function loginItemOptions() {
    // Development: start Electron with this project; installed app: start Glamzone itself.
    return isDev ? { path: process.execPath, args: [app.getAppPath(), '--reception'] } : { path: process.execPath, args: ['--reception'] }
  }
  function applyStartup() {
    try {
      const opts = loginItemOptions()
      const current = app.getLoginItemSettings(opts).openAtLogin
      if (current !== cfg.startWithWindows) app.setLoginItemSettings({ ...opts, openAtLogin: cfg.startWithWindows })
    } catch (err) {
      logger.error('[reception] could not update start-with-Windows', err.message)
    }
  }

  function showWindow() {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  function applyTray() {
    const want = cfg.enabled && cfg.closeToTray
    if (want && !tray) {
      tray = new Tray(trayIcon())
      tray.setToolTip('Glamzone Salon Manager — attendance')
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: 'Open Glamzone', click: showWindow },
          { type: 'separator' },
          {
            label: 'Quit Glamzone',
            click: () => {
              quitting = true
              app.quit()
            }
          }
        ])
      )
      tray.on('click', showWindow)
    } else if (!want && tray) {
      tray.destroy()
      tray = null
    }
  }

  return {
    /** Re-read the settings and apply them (start-up and after every Settings change). */
    apply() {
      const before = cfg
      cfg = read()
      applyPower()
      applyStartup()
      applyTray()
      if (win && !win.isDestroyed() && cfg.enabled && !before.enabled && !win.isMaximized()) win.maximize()
      return { ...cfg, keepAwake: blocker.type, tray: Boolean(tray) }
    },

    /** Called once for the main window. */
    attachWindow(w) {
      win = w
      w.once('ready-to-show', () => {
        if (cfg.enabled || process.argv.includes('--reception')) w.maximize()
      })
      w.on('close', (e) => {
        if (quitting || !tray) return
        e.preventDefault()
        w.hide()
        if (!toldAboutTray) {
          toldAboutTray = true
          try {
            tray.displayBalloon({
              title: 'Glamzone is still running',
              content: 'Attendance scanning is paused while Glamzone is hidden. Click the Glamzone icon here to open it, or right-click it to quit.'
            })
          } catch {
            /* balloons are optional */
          }
        }
      })
      // Never steal focus: if Glamzone stays in the background, flash its taskbar button instead.
      w.on('blur', () => {
        clearTimeout(flashTimer)
        if (!cfg.enabled) return
        flashTimer = setTimeout(() => {
          if (!w.isDestroyed() && !w.isFocused() && w.isVisible()) w.flashFrame(true)
        }, FLASH_AFTER_MS)
      })
      w.on('focus', () => {
        clearTimeout(flashTimer)
        if (!w.isDestroyed()) w.flashFrame(false)
      })
      // Windows shutting down or signing out: never hold it up by hiding to the tray.
      w.on('query-session-end', () => {
        quitting = true
      })
      w.on('session-end', () => {
        quitting = true
      })
      w.on('closed', () => {
        clearTimeout(flashTimer)
        win = null
      })
    },

    /** Bring the window back (second launch, tray click). */
    show: showWindow,

    /** A real quit is in progress (tray Quit, Windows shutdown, update): let the window close. */
    markQuitting() {
      quitting = true
    },

    /** For diagnostics/tests. */
    state: () => ({ ...cfg, keepAwake: blocker.type, tray: Boolean(tray), quitting })
  }
}
