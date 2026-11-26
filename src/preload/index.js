/**
 * Preload script: the ONLY bridge between the UI and the main process.
 *
 * The UI gets `window.api`, an object of named functions. It cannot send arbitrary
 * IPC messages and has no access to ipcRenderer, Node.js or the database. Exposing a
 * function here does NOT grant permission — every call is checked by the main-process
 * router against the signed-in user's role.
 */
import { contextBridge, ipcRenderer } from 'electron'

/**
 * Invoke a main-process route and unwrap the response envelope.
 * On failure the promise rejects with a plain `{ code, message, details }` object.
 *
 * Why not an Error instance: contextBridge copies only `message` of an Error into the
 * page and drops custom properties like `.code`, which the UI needs (e.g. to detect an
 * expired session). Plain objects are copied intact.
 */
async function call(channel, payload) {
  const res = await ipcRenderer.invoke(channel, payload)
  if (res?.ok) return res.data
  throw {
    code: res?.error?.code ?? 'INTERNAL',
    message: res?.error?.message ?? 'Request failed.',
    details: res?.error?.details ?? null
  }
}

/** Build { name: (payload) => call('prefix:name', payload) } for a list of route names. */
const group = (prefix, names) => Object.fromEntries(names.map((n) => [n, (payload) => call(`${prefix}:${n}`, payload)]))

const api = {
  app: group('app', ['getInfo']),
  auth: group('auth', [
    'getSetupState',
    'setupOwner',
    'login',
    'logout',
    'me',
    'changePassword',
    'recoverOwner',
    'regenerateRecoveryKey',
    'activity',
    'sessionStatus',
    'mailStatus',
    'setupMailAccount',
    'setupStart',
    'requestPasswordReset',
    'resetPassword',
    'takeResetLink',
    'recoveryEmail',
    'startEmailChange',
    'confirmEmailChange',
    'changeMailAccount',
    'sendTestEmail',
    'saveRecoveryKeyFile',
    'saveRecoveryKeyPdf',
    'printRecoveryKey'
  ]),
  /** A glamzone://reset link was opened: the callback should call auth.takeResetLink(). No data is passed. */
  links: {
    onResetLink(callback) {
      const listener = () => callback()
      ipcRenderer.on('glamzone:reset-link', listener)
      return () => ipcRenderer.removeListener('glamzone:reset-link', listener)
    }
  },
  /**
   * Live updates: `callback({ domains: string[], at })` after any change to records (payments, visits,
   * stock, attendance, …). Domain names only — no data. Returns an unsubscribe function.
   */
  events: {
    onDataChanged(callback) {
      const listener = (_e, note) => callback({ domains: Array.isArray(note?.domains) ? [...note.domains] : [], at: String(note?.at ?? '') })
      ipcRenderer.on('glamzone:data-changed', listener)
      return () => ipcRenderer.removeListener('glamzone:data-changed', listener)
    }
  },
  analytics: group('analytics', ['overview', 'overviewQuiet', 'records', 'options']),
  users: group('users', ['list', 'create', 'update', 'setActive', 'resetPassword', 'unlock', 'staffOptions']),
  staff: group('staff', ['list', 'get', 'create', 'update', 'setActive', 'revealCnic', 'correctCnic', 'cnicStatus', 'unlockCnic', 'unlockCnicFromBackup']),
  jobRoles: group('jobRoles', ['list', 'create', 'update']),
  attendance: group('attendance', [
    'status',
    'punch',
    'readerEvent',
    'today',
    'meta',
    'daily',
    'monthly',
    'history',
    'correct',
    'schedules',
    'addSchedule',
    'exportDaily',
    'exportMonthly'
  ]),
  fingerprints: group('fingerprints', ['overview', 'recordConsent', 'withdrawConsent', 'enrolStart', 'enrolSample', 'enrolCancel', 'remove', 'removeLeftovers']),
  customers: group('customers', ['search', 'get', 'history', 'checkDuplicates', 'create', 'update', 'delete']),
  catalog: group('catalog', [
    'listCategories',
    'createCategory',
    'updateCategory',
    'listServices',
    'priceList',
    'createService',
    'updateService'
  ]),
  visits: group('visits', ['create', 'list', 'get', 'cancel', 'correct']),
  dashboard: group('dashboard', ['summary', 'myDay']),
  inventory: group('inventory', [
    'meta',
    'listCategories',
    'createCategory',
    'updateCategory',
    'listProducts',
    'getProduct',
    'summary',
    'createProduct',
    'updateProduct',
    'deleteProduct',
    'lookupCode',
    'suggestTracking'
  ]),
  // Global barcode scanner: identify a scanned product on any screen (also before sign-in).
  scan: group('scan', ['status', 'identify']),
  stock: group('stock', ['receive', 'adjust', 'use', 'movements', 'movementUsers', 'supplierSuggestions', 'listReceipts', 'setReceiptCosts']),
  sales: group('sales', ['create', 'list', 'get', 'void']),
  settings: group('settings', ['get', 'update']),
  receipts: group('receipts', ['print', 'preview', 'printers', 'testPrint', 'testPreview']),
  activity: group('activity', ['meta', 'list', 'get', 'verify', 'exportCsv']),
  backups: group('backups', ['status', 'list', 'backupNow', 'verify', 'setAuto', 'chooseExternal', 'clearExternal', 'prepareRestore', 'confirmRestore']),
  checkout: group('checkout', ['openBills', 'outstanding', 'quote', 'collect']),
  payments: group('payments', ['list', 'get', 'void', 'correct']),
  bills: group('bills', ['get']),
  discounts: group('discounts', ['allowance', 'apply']),
  expenses: group('expenses', ['listCategories', 'createCategory', 'updateCategory', 'list', 'get', 'create', 'update', 'delete']),
  finance: group('finance', ['outstanding', 'dashboard']),
  reports: group('reports', ['financial', 'exportCsv'])
}

contextBridge.exposeInMainWorld('api', api)
