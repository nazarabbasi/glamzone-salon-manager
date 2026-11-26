/**
 * Electron main process entry point.
 *
 * Responsibilities:
 *  - enforce a single running instance (two instances must never write the same DB file)
 *  - create the application window with a locked-down security configuration
 *  - register IPC handlers (the ONLY way the UI can reach data)
 */
import { app, BrowserWindow, shell, session, dialog } from 'electron'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { registerIpcHandlers, getFingerprintService } from './ipc'
import { createReception } from './reception'
import { isAppUrl } from './security/appUrl'
import { initDatabase, shutdownDatabase, getDb, getDatabaseFile } from './db'
import { recordAppStart } from './services/activity'
import { audit } from './services/audit'
import { recoverInterruptedRestore } from './backup/manager'
import { resetCodeFromArgs } from './security/resetLink'
import { setBrandAssets } from './services/branding'
// The original Glamzone artwork (resources/branding). `?asset` copies the file into the build and
// gives its path at run time. Raster files — see resources/branding/README_Logo_Usage.txt.
import appIconFile from '../../resources/branding/06_Glamzone_Windows_App_Icon.ico?asset'
import receiptLogoFile from '../../resources/branding/08_Glamzone_Receipt_Logo_576px_72mm.png?asset'
import documentLogoFile from '../../resources/branding/01_Glamzone_Full_Logo_Black_Transparent.png?asset'

const isDev = !app.isPackaged

// Keep development data completely separate from the real salon data.
// Must run before anything reads userData (including the single-instance lock).
//
// Development data lives in the development workspace, beside the project folder — never in
// %APPDATA% — e.g. with the project in E:\Glamzone\Project:
//   E:\Glamzone\DevelopmentData   database, CNIC key file, mail settings, Chromium caches
//   E:\Glamzone\Backups           development backups
// GLAMZONE_DEV_ROOT can name another workspace folder. The installed (packaged) app ignores all of
// this and keeps using %APPDATA%\Glamzone Salon Manager.
if (isDev) {
  // GLAMZONE_USER_DATA lets automated end-to-end tests use a throwaway folder.
  const override = process.env.GLAMZONE_USER_DATA
  const workspace = process.env.GLAMZONE_DEV_ROOT || resolve(app.getAppPath(), '..')
  app.setPath('userData', override || join(workspace, 'DevelopmentData'))
  if (!override) process.env.GLAMZONE_DEV_BACKUP_DIR = join(workspace, 'Backups')
}

// --- Password-reset links (glamzone://reset?code=XXXXX-XXXXX) ----------------
// The reset email contains such a link. Opening it starts Glamzone (or hands the link to the running
// Glamzone through the single-instance lock). The link only fills in the code on the "Forgot
// password" screen; the person still sets the new password there. Anything else is ignored.
let pendingResetCode = null
function takeResetLinkFrom(argv) {
  const code = resetCodeFromArgs(argv)
  if (!code) return false
  pendingResetCode = code
  // Tell the window (if any) to pick it up; at a cold start it asks when it loads.
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('glamzone:reset-link')
  return true
}

// --- Single instance -------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Register glamzone:// for this Windows user. Development: Electron with this project folder.
  // Not during automated tests that use a throwaway data folder.
  if (!(isDev && process.env.GLAMZONE_USER_DATA)) {
    try {
      if (isDev) app.setAsDefaultProtocolClient('glamzone', process.execPath, [app.getAppPath()])
      else app.setAsDefaultProtocolClient('glamzone')
    } catch (err) {
      console.error('[links] could not register glamzone:// links', err)
    }
  }
  takeResetLinkFrom(process.argv)
  app.on('second-instance', (_event, argv) => {
    takeResetLinkFrom(argv)
    // Also brings Glamzone back from the tray (reception mode).
    if (reception) return reception.show()
    const [win] = BrowserWindow.getAllWindows()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })
  app.whenReady().then(onReady)
}

/** @type {BrowserWindow | null} */
let mainWindow = null
/** Reception mode (attendance): tray, start with Windows, keep awake. See reception.js. */
let reception = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#f8f5f1', // warm ivory: the splash screen colour, so nothing flashes white
    title: 'Glamzone Salon Manager',
    icon: appIconFile,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Security baseline: the UI is treated as untrusted.
      contextIsolation: true, // preload and page run in separate JS worlds
      nodeIntegration: false, // no require()/fs/child_process in the UI
      sandbox: true, // OS-level sandbox for the renderer process
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true
    }
  })

  reception?.attachWindow(mainWindow) // maximized + close-to-tray when attendance is on
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => (mainWindow = null))

  // The app never navigates away from its own UI or opens new windows.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault()
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Allow only explicit https links to open in the system browser; everything else is denied.
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })

  const loadUi = () => {
    if (isDev && process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
    else mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // If the page stops unexpectedly (out of memory, a graphics-driver fault), never leave a blank
  // window: the page is signed out (ipc/index.js) and loaded again at the sign-in screen. Saved data
  // is in the database and unaffected. After more than 3 failures within a minute it stops retrying.
  const crashTimes = []
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[window] the page stopped unexpectedly:', details.reason, details.exitCode)
    if (details.reason === 'clean-exit' || !mainWindow || mainWindow.isDestroyed()) return
    const now = Date.now()
    crashTimes.push(now)
    while (crashTimes.length && now - crashTimes[0] > 60_000) crashTimes.shift()
    if (crashTimes.length > 3) {
      dialog.showErrorBox(
        'Glamzone stopped unexpectedly',
        'The Glamzone window stopped working several times in a row. Your saved data is safe.\n\nPlease close Glamzone and open it again. If this keeps happening, restart the computer.'
      )
      return
    }
    loadUi()
  })

  loadUi()
}

/** Load the receipt and document logos once, as data: URIs (no file access from print windows). */
function loadBrandAssets() {
  const dataUri = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`
  try {
    setBrandAssets({ receiptLogo: dataUri(receiptLogoFile), documentLogo: dataUri(documentLogoFile) })
  } catch (err) {
    // Never block start-up: receipts and PDFs fall back to the text header.
    console.error('[branding] could not load the logo files', err)
  }
}

async function onReady() {
  if (process.platform === 'win32') app.setAppUserModelId('com.glamzone.salonmanager') // taskbar icon + grouping
  loadBrandAssets()
  // Deny every browser permission request (camera, mic, geolocation, notifications...),
  // except writing text to the clipboard (used by "Copy recovery key"). Reading the
  // clipboard stays blocked.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(permission === 'clipboard-sanitized-write')
  )

  // If Glamzone stopped in the middle of restoring a backup, put the previous database back
  // before opening anything (see backup/manager.js).
  let interruptedRestore = 'none'
  try {
    interruptedRestore = recoverInterruptedRestore(getDatabaseFile())
  } catch (err) {
    console.error('[backup] could not check for an interrupted restore', err)
  }

  // The database must be ready before any window can make requests.
  let dbStatus
  try {
    dbStatus = await initDatabase()
  } catch (err) {
    console.error('[db] startup failed', err)
    dialog.showErrorBox(
      'Glamzone could not open its database',
      `${err.message}\n\nNo data has been changed. Please contact support and keep the data folder:\n${app.getPath('userData')}`
    )
    app.exit(1)
    return
  }
  if (interruptedRestore === 'returned-previous') {
    try {
      audit(getDb(), null, 'backup.restore_failed', { details: { reason: 'Glamzone stopped during a restore. The data from before the restore was put back.' } })
    } catch {
      /* not critical */
    }
  }

  reception = createReception({ getDb, isDev })
  const ipc = registerIpcHandlers({
    onSettingsChanged: () => reception?.apply(),
    takeResetLink: () => {
      const code = pendingResetCode
      pendingResetCode = null
      return code
    }
  })
  backups = ipc.backups
  try {
    reception.apply()
  } catch (err) {
    console.error('[reception] could not apply settings', err)
  }

  // Backups first (before this start writes anything): register the pre-upgrade copy made before
  // database migrations, and make a pre-update backup on the first start after an app update.
  let lastAppVersion = null
  try {
    const row = getDb().prepare("SELECT value FROM settings WHERE key = 'last_app_version'").get()
    lastAppVersion = row ? JSON.parse(row.value) : null
  } catch {
    lastAppVersion = null
  }
  try {
    await backups.startup({ preUpgradeFile: dbStatus.preUpgradeBackup, lastAppVersion })
  } catch (err) {
    console.error('[backup] start-up backups failed', err)
  }
  try {
    recordAppStart(getDb(), app.getVersion()) // Activity Log: start-up and version changes
  } catch (err) {
    console.error('[activity] could not record start-up', err)
  }

  createWindow()
  // Fingerprint matcher: start and warm up in the background when attendance is on, so the first
  // scan of the day is quick. Failures only affect attendance, never sign-in or anything else.
  mainWindow?.once('ready-to-show', () =>
    setTimeout(() => {
      try {
        getFingerprintService()?.warmUp(getDb())
      } catch (err) {
        console.error('[fingerprints] warm-up failed', err)
      }
    }, 2500)
  )
  // First start of the day: a daily backup, in the background once the window is up.
  mainWindow?.once('ready-to-show', () => setTimeout(() => backups?.dailyIfDue(), 1500))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}

app.on('window-all-closed', () => {
  app.quit()
})

// Normal closing: make the closing backup first, and only then quit (owner decision B2).
/** @type {ReturnType<typeof import('./backup/manager').createBackupManager> | null} */
let backups = null
let closing = 'idle' // 'idle' | 'backing-up' | 'done'
app.on('before-quit', (event) => {
  reception?.markQuitting() // a real quit: the window may close instead of hiding to the tray
  if (!backups || closing === 'done') return
  event.preventDefault()
  if (closing === 'backing-up') return
  closing = 'backing-up'
  const note = showClosingNote()
  const limit = new Promise((resolve) => setTimeout(resolve, 5 * 60_000)) // never hang forever
  Promise.race([backups.onShutdown(), limit])
    .catch((err) => console.error('[backup] closing backup failed', err))
    .finally(() => {
      closing = 'done'
      try {
        note?.destroy()
      } catch {
        /* already gone */
      }
      app.quit()
    })
})

/** A small window telling the user why Glamzone is still open for a moment. */
function showClosingNote() {
  try {
    const note = new BrowserWindow({
      width: 380,
      height: 120,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      title: 'Glamzone — saving backup',
      icon: appIconFile,
      backgroundColor: '#ffffff',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    })
    const html = '<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#2b2330;border:1px solid #e7e4df"><div style="text-align:center"><b>Saving a backup before closing…</b><br><span style="color:#8f8880;font-size:12.5px">Glamzone will close by itself in a moment.</span></div></body>'
    note.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    note.webContents.on('will-navigate', (e) => e.preventDefault())
    return note
  } catch {
    return null
  }
}

// Flush and close the database cleanly on exit.
app.on('will-quit', () => {
  try {
    getFingerprintService()?.stop() // stop the matcher helper (templates leave memory with it)
  } catch {
    /* already stopped */
  }
  shutdownDatabase()
})
