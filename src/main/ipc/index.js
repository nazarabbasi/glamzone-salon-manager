/**
 * Electron glue: connects ipcMain to the (Electron-free) router.
 *
 * Security checks here:
 *  - the request must come from our own UI (not an injected/foreign frame)
 *  - the session is keyed by the sending window's id, assigned by Electron (cannot be forged)
 *  - a window's session is destroyed when that window is destroyed
 */
import { app, ipcMain, dialog, webContents, BrowserWindow, safeStorage, nativeImage } from 'electron'
import { writeFile, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createRouter } from './router.js'
import { changedDomains } from './dataEvents.js'
import { registerAllRoutes } from './routes/index.js'
import { createSessionStore } from '../security/sessions.js'
import { isAppUrl } from '../security/appUrl.js'
import { existsSync } from 'node:fs'
import { getDb, getDatabaseStatus, getDatabaseFile, getBackupDir, getRestoreWorkDir, getDataDir, openAppDatabaseFile, closeDatabase, replaceDb } from '../db/index.js'
import { createCnicKeyring } from '../security/cnic.js'
import { idleTimeoutMs } from '../services/settings.js'
import { createBackupManager } from '../backup/manager.js'
import { MIGRATIONS } from '../db/migrations/index.js'
import { verifyPassword } from '../security/password.js'
import { createFingerprintStore } from '../security/fingerprintStore.js'
import { createMatcherClient } from '../biometrics/matcherClient.js'
import { createFingerprintService } from '../services/fingerprints.js'
import nodemailer from 'nodemailer'
import { createMailSettingsStore } from '../security/mailSettings.js'
import { createMailer } from '../services/mailer.js'
import { createEmailAuth } from '../services/emailAuth.js'
import { receiptPageMicrons, receiptLayoutWidthPx } from '../services/receipts.js'

/** @type {ReturnType<typeof createFingerprintService> | null} */
let fingerprints = null
/** The fingerprint service (for start-up warm-up and shutdown in main/index.js). */
export const getFingerprintService = () => fingerprints

// ---------------------------------------------------------------- receipt printing
// Page geometry: see services/receipts.js (PRINT_PAGE). The page sent to the printer is exactly the
// printable width (72 mm on the SP-90A / POS-80-Series) and exactly as tall as the receipt.
const PREVIEW_PAPER_MM = 80 // on-screen preview window: the receipt on an 80 mm "roll"

/**
 * A window that only shows one receipt: no preload (no app access), no navigation, no pop-ups.
 * For printing it is laid out at exactly the printable width so the measured height matches the
 * printed page line for line; the on-screen preview is a little wider (the paper around it).
 */
async function receiptWindow(html, widthMm, { show = false, title = 'Receipt' } = {}) {
  const contentWidth = show ? receiptLayoutWidthPx(PREVIEW_PAPER_MM) + 60 : receiptLayoutWidthPx(widthMm)
  const win = new BrowserWindow({
    show,
    title,
    useContentSize: true, // width = page content width, without window borders
    width: contentWidth,
    height: show ? 820 : 600,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    parent: show ? BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.getParentWindow()) : undefined,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, zoomFactor: 1 }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('page-title-updated', (e) => e.preventDefault()) // keep our window title
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  return win
}

/** Printers installed in Windows (any connection: USB, network, Bluetooth, serial — via their drivers). */
async function installedPrinters() {
  const host = BrowserWindow.getAllWindows()[0]
  if (!host) return []
  const list = await host.webContents.getPrintersAsync()
  return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, description: p.description || '' }))
}

/** Height of the whole receipt in CSS px (fonts loaded), measured from the body itself — never the window. */
// Fonts and the logo image are ready first (the logo also has a fixed CSS size, so layout never depends on it).
const MEASURE_JS = `Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode().catch(() => null))]).then(() => Math.ceil(document.body.getBoundingClientRect().height))`

/**
 * Print a receipt silently on the chosen printer. The page is exactly the printable width
 * (`widthMm`, 72 mm) and exactly as tall as the receipt (measured), with no margins and no
 * scaling — so the whole receipt prints on one page, the driver cuts once after it, and there is
 * no blank paper beyond the driver's feed-to-cutter distance.
 * Resolves when Windows has accepted the job; rejects with a readable reason otherwise.
 */
async function printReceiptHtml({ html, printerName, copies = 1, widthMm = 72 }) {
  const testPdfDir = !app.isPackaged ? process.env.GLAMZONE_TEST_PRINT_PDF_DIR : null
  if (!testPdfDir) {
    const printers = await installedPrinters()
    if (!printers.some((p) => p.name === printerName)) {
      throw new Error(`the printer "${printerName}" is not installed on this computer. Choose a printer in Settings → Receipt printer.`)
    }
  }
  const win = await receiptWindow(html, widthMm)
  try {
    const contentHeightPx = await win.webContents.executeJavaScript(MEASURE_JS)
    const page = receiptPageMicrons({ contentHeightPx, widthMm })
    if (testPdfDir) {
      // Automated tests only: the same page size and margins, written to a PDF instead of a printer.
      const pdf = await win.webContents.printToPDF({
        pageSize: { width: page.width / 25400, height: page.height / 25400 }, // inches
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        printBackground: false,
        preferCSSPageSize: false
      })
      await mkdir(testPdfDir, { recursive: true })
      const base = join(testPdfDir, `receipt-${Date.now()}-${printerName.replace(/[^\w-]+/g, '_')}`)
      await writeFile(`${base}.pdf`, pdf)
      await writeFile(`${base}.html`, html) // so tests can read exactly what was printed
      await writeFile(`${base}.json`, JSON.stringify({ widthMicrons: page.width, heightMicrons: page.height, contentHeightPx }))
      return
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the printer did not respond in time.')), 60_000)
      win.webContents.print(
        {
          silent: true,
          deviceName: printerName,
          copies,
          printBackground: false,
          margins: { marginType: 'none' },
          scaleFactor: 100, // never "fit to page": 1 CSS mm = 1 mm on paper
          landscape: false,
          pageSize: page // microns: { width: 72000, height: <receipt height> }
        },
        (ok, reason) => {
          clearTimeout(timer)
          if (ok) resolve()
          else reject(new Error(reason === 'cancelled' ? 'printing was cancelled.' : `Windows reported: ${reason || 'printing failed'}.`))
        }
      )
    })
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

/** Show a receipt on screen exactly as it will print. */
async function previewReceiptHtml({ html, title, widthMm = 72 }) {
  const win = await receiptWindow(html, widthMm, { show: true, title })
  win.focus()
}

/** @param {{ onSettingsChanged?: () => void, takeResetLink?: () => string | null }} [hooks] */
export function registerIpcHandlers({ onSettingsChanged, takeResetLink } = {}) {
  // The idle timeout is the owner's setting, read from the database on every check.
  // GLAMZONE_TEST_MINUTE_MS shortens a "minute" for automated end-to-end tests only; it is
  // ignored in the installed (packaged) app, exactly like GLAMZONE_USER_DATA.
  const testMinute = !app.isPackaged ? Number(process.env.GLAMZONE_TEST_MINUTE_MS) : 0
  const scale = testMinute > 0 ? testMinute / 60_000 : 1
  const sessions = createSessionStore({ getIdleTimeoutMs: () => idleTimeoutMs(getDb()) * scale })

  // CNIC encryption key: protected on this computer by Windows (DPAPI via Electron safeStorage),
  // and sealed with the owner's recovery key inside the database (see security/cnic.js).
  const cnicKeys = createCnicKeyring({
    keyFile: join(getDataDir(), 'cnic-keys.json'),
    protector: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (buf) => safeStorage.encryptString(buf.toString('utf8')),
      decrypt: (buf) => Buffer.from(safeStorage.decryptString(buf), 'utf8')
    }
  })

  // Fingerprint attendance (docs/fingerprint-attendance.md): encrypted template store outside the
  // database (never in backups), the bundled SourceAFIS matcher helper, and PNG decoding in memory.
  const windowsProtector = {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (buf) => safeStorage.encryptString(buf.toString('base64')),
    decrypt: (buf) => Buffer.from(safeStorage.decryptString(buf), 'base64')
  }
  fingerprints = createFingerprintService({
    store: createFingerprintStore({ file: join(getDataDir(), 'fingerprint-templates.json'), protector: windowsProtector }),
    matcher: createMatcherClient({ dir: app.isPackaged ? join(process.resourcesPath, 'biometrics') : join(app.getAppPath(), 'resources', 'biometrics') }),
    decodePng: (png) => {
      const img = nativeImage.createFromBuffer(png)
      const { width, height } = img.getSize()
      const bgra = img.toBitmap()
      const grey = Buffer.alloc(width * height)
      for (let i = 0, j = 0; i < grey.length; i++, j += 4) grey[i] = bgra[j + 1] // the image is grey: R = G = B
      bgra.fill(0)
      return { width, height, grey }
    }
  })

  // Account emails (setup verification, password reset): the owner's Gmail account, sent over SMTP
  // from here. Its App Password is protected by Windows in <userData>/data/mail-settings.json —
  // outside the database and backups, never in the UI, source code or installer.
  // GLAMZONE_TEST_SMTP (development only, ignored in the installed app): "host:port" of a local test
  // SMTP server for automated end-to-end tests.
  const testSmtp = !app.isPackaged ? process.env.GLAMZONE_TEST_SMTP : null
  const mailSettings = createMailSettingsStore({
    file: join(getDataDir(), 'mail-settings.json'),
    protector: windowsProtector,
    ...(testSmtp ? { server: { host: testSmtp.split(':')[0], port: Number(testSmtp.split(':')[1]), secure: false, ignoreTLS: true } } : {})
  })
  const emailAuth = createEmailAuth({
    settings: mailSettings,
    mailer: createMailer({ settings: mailSettings, createTransport: (opts) => nodemailer.createTransport(opts) })
  })

  // Backup & Restore. The router is referenced lazily (it is created just below).
  const backups = createBackupManager({
    getDb,
    dbFile: getDatabaseFile(),
    localDir: getBackupDir(),
    workDir: getRestoreWorkDir(),
    appVersion: app.getVersion(),
    maxSchemaVersion: MIGRATIONS.length,
    openDatabase: openAppDatabaseFile,
    closeDatabase,
    onDatabaseReplaced: (next) => {
      replaceDb(next)
      router.setDatabase(next)
      fingerprints.onDatabaseReplaced(next) // enrolments come from the restored database; templates stay on this computer
    },
    sessions,
    setMaintenance: (msg) => router.setMaintenance(msg),
    verifyPassword,
    listDrives
  })

  const router = createRouter({
    db: getDb(),
    sessions,
    env: {
      getAppInfo: () => ({
        name: app.getName(),
        version: app.getVersion(),
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
        platform: `${process.platform} ${process.arch}`,
        database: getDatabaseStatus()
      }),
      printHtml: printReceiptHtml,
      previewHtml: previewReceiptHtml,
      listPrinters: installedPrinters,
      /** Ask the user where to save a text file (Windows save dialog), then write it locally. */
      saveTextFile: async ({ senderId, defaultName, content, title = 'Save report' }) => {
        // GLAMZONE_TEST_SAVE_DIR (development only, ignored in the installed app) saves without
        // the dialog so automated end-to-end tests can check the real file.
        const testSaveDir = !app.isPackaged ? process.env.GLAMZONE_TEST_SAVE_DIR : null
        const win = BrowserWindow.fromWebContents(webContents.fromId(senderId))
        const { canceled, filePath } = testSaveDir
          ? { canceled: false, filePath: join(testSaveDir, defaultName) }
          : await dialog.showSaveDialog(win, {
              title,
              defaultPath: join(app.getPath('documents'), defaultName),
              filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }]
            })
        if (canceled || !filePath) return { saved: false }
        // UTF-8 with BOM so Excel shows Urdu/special characters correctly.
        await writeFile(filePath, String.fromCharCode(0xfeff) + content, 'utf8')
        return { saved: true, fileName: basename(filePath) }
      },
      /** The owner's recovery key as a .txt file, where the owner chooses (Windows save dialog). */
      saveRecoveryKeyFile: async ({ senderId, defaultName, content }) => {
        const testSaveDir = !app.isPackaged ? process.env.GLAMZONE_TEST_SAVE_DIR : null
        const win = BrowserWindow.fromWebContents(webContents.fromId(senderId))
        const { canceled, filePath } = testSaveDir
          ? { canceled: false, filePath: join(testSaveDir, defaultName) }
          : await dialog.showSaveDialog(win, {
              title: 'Save recovery key — choose a USB drive if you can',
              defaultPath: join(app.getPath('documents'), defaultName),
              filters: [{ name: 'Text file', extensions: ['txt'] }]
            })
        if (canceled || !filePath) return { saved: false }
        await writeFile(filePath, content, 'utf8')
        return { saved: true, fileName: basename(filePath), folder: filePath.slice(0, -basename(filePath).length) }
      },
      /** The recovery-key document as an A4 PDF, saved where the owner chooses (Windows save dialog). */
      saveRecoveryKeyPdf: async ({ senderId, defaultName, html }) => {
        const testSaveDir = !app.isPackaged ? process.env.GLAMZONE_TEST_SAVE_DIR : null
        const parent = BrowserWindow.fromWebContents(webContents.fromId(senderId))
        const { canceled, filePath } = testSaveDir
          ? { canceled: false, filePath: join(testSaveDir, defaultName) }
          : await dialog.showSaveDialog(parent, {
              title: 'Save recovery key as PDF — choose a USB drive if you can',
              defaultPath: join(app.getPath('documents'), defaultName),
              filters: [{ name: 'PDF document', extensions: ['pdf'] }]
            })
        if (canceled || !filePath) return { saved: false }
        const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
        try {
          win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
          await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
          const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true })
          await writeFile(filePath, pdf)
        } finally {
          if (!win.isDestroyed()) win.destroy()
        }
        return { saved: true, fileName: basename(filePath), folder: filePath.slice(0, -basename(filePath).length) }
      },
      /**
       * Show a print-friendly document and open the Windows print dialog (the user chooses the printer).
       * Development tests (GLAMZONE_TEST_PRINT_PDF_DIR) write a PDF instead of opening the dialog.
       */
      printDocument: async ({ html, title }) => {
        const testPdfDir = !app.isPackaged ? process.env.GLAMZONE_TEST_PRINT_PDF_DIR : null
        const win = new BrowserWindow({
          show: !testPdfDir, title, width: 860, height: 1000, autoHideMenuBar: true, backgroundColor: '#ffffff',
          parent: BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.getParentWindow()),
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
        })
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        win.webContents.on('will-navigate', (e) => e.preventDefault())
        win.on('page-title-updated', (e) => e.preventDefault())
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        if (testPdfDir) {
          await mkdir(testPdfDir, { recursive: true })
          await writeFile(join(testPdfDir, `document-${Date.now()}.pdf`), await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true }))
          win.destroy()
          return { printed: true }
        }
        return new Promise((resolve) => {
          win.webContents.print({ silent: false, printBackground: true }, (ok) => {
            // The window stays open so the owner can print again or read it; they close it themselves.
            resolve({ printed: !!ok })
          })
        })
      },
      emailAuth,
      takeResetLink: () => takeResetLink?.() ?? null,
      backups,
      cnicKeys,
      fingerprints,
      /** Settings changed: re-apply reception mode (tray, start with Windows, keep awake). */
      onSettingsChanged: () => onSettingsChanged?.(),
      /** Windows folder dialog (backup drive). GLAMZONE_TEST_PICK_FOLDER: development tests only. */
      chooseFolder: async ({ senderId, title }) => {
        const test = !app.isPackaged ? process.env.GLAMZONE_TEST_PICK_FOLDER : null
        if (test) return test
        const win = BrowserWindow.fromWebContents(webContents.fromId(senderId))
        const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] })
        return r.canceled ? null : r.filePaths[0] ?? null
      },
      /** Windows file dialog (backup to restore). GLAMZONE_TEST_PICK_FILE: development tests only. */
      chooseBackupFile: async ({ senderId, title }) => {
        const test = !app.isPackaged ? process.env.GLAMZONE_TEST_PICK_FILE : null
        if (test) return test
        const win = BrowserWindow.fromWebContents(webContents.fromId(senderId))
        const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name: 'Glamzone backup', extensions: ['db'] }] })
        return r.canceled ? null : r.filePaths[0] ?? null
      }
    }
  })
  registerAllRoutes(router)

  for (const channel of router.channels()) {
    ipcMain.handle(channel, (event, payload) => {
      if (!isAppUrl(event.senderFrame?.url)) {
        return { ok: false, error: { code: 'FORBIDDEN', message: 'Request rejected: unknown sender.' } }
      }
      return router.dispatch(event.sender.id, channel, payload).then((res) => {
        // Live updates: tell every window which kinds of data just changed (names only, no records).
        const domains = res?.ok ? changedDomains(channel) : []
        if (domains.length) {
          const note = { domains, at: new Date().toISOString() }
          for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('glamzone:data-changed', note)
        }
        return res
      })
    })
  }

  app.on('web-contents-created', (_e, contents) => {
    const id = contents.id
    contents.once('destroyed', () => sessions.destroy(id))
    // A page that stopped unexpectedly is signed out; it is reloaded at the sign-in screen.
    contents.on('render-process-gone', () => sessions.destroy(id))
  })
  return { backups }
}

/** Drive roots that exist right now (C: to Z:), to find the backup drive after a letter change. */
function listDrives() {
  const roots = []
  for (let c = 67; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`
    try {
      if (existsSync(root)) roots.push(root)
    } catch {
      /* drive not ready */
    }
  }
  return roots
}
