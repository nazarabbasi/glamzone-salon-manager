/**
 * USB barcode scanner support (HID keyboard-wedge mode), for the whole application.
 *
 * A scanner "types" the code very quickly and presses Enter. ONE listener (installed while anything
 * needs it) watches for such bursts anywhere in the app: characters arriving a few milliseconds
 * apart, at least MIN_LENGTH long, ending with Enter. A person typing cannot do that, so normal
 * typing is never mistaken for a scan.
 *
 * Who receives a scan:
 *   1. a screen that claimed the scanner with useBarcodeScanner() — e.g. Receive stock, New sale and
 *      the stock-action pickers add the scanned product to their list; Settings shows a test read.
 *      The most recently mounted claim wins.
 *   2. otherwise the global scan pop-up (setGlobalScanHandler, see components/ScanPopup.jsx), on
 *      every other screen — including the sign-in screen.
 *
 * If a scan lands in a field (a search box, a quantity, the password box…), that field is restored
 * to what it held before the scan, so a barcode never becomes typed text. Fields marked with
 * data-scan-input (the product barcode field) receive scans as normal typing instead.
 *
 * One scan = one delivery: the terminating Enter is swallowed, and any extra Enter / Tab the
 * scanner sends straight after it (some models send CR+LF or a suffix key) is swallowed too, so it
 * can never press a button in the pop-up that just opened.
 *
 * Works with any brand — nothing here depends on the scanner model. Manual search and manual
 * barcode entry (type it, press Enter) work whether or not the scanner is enabled.
 */
import { useEffect, useRef } from 'react'

const MAX_GAP_MS = 45
const MIN_LENGTH = 4
const TRAILING_KEYS_MS = 150 // swallow a scanner's extra Enter/Tab right after a scan

/** Set an input's value the way React expects (so controlled inputs update). */
function restoreValue(el, value) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

// ---------------------------------------------------------------- central listener

/** Screens that claimed the scanner (most recent last). Each: { handler: { current: fn } } */
const claims = []
let globalHandler = null
let listeners = 0
let state = { buf: '', last: 0, target: null, startValue: null, swallowUntil: 0 }

function deliver(code) {
  const claim = claims[claims.length - 1]
  if (claim) claim.handler.current(code)
  else if (globalHandler) globalHandler(code)
}

function onKeyDown(e) {
  const now = performance.now()
  // Extra terminator keys sent by the scanner right after a scan (nothing collected since): never
  // let them reach the page. An Enter that ends a NEW scan is never swallowed.
  if (now < state.swallowUntil && (e.key === 'Enter' || e.key === 'Tab') && !state.buf) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return
  const el = e.target
  if (el instanceof Element && el.closest('[data-scan-input]')) return // this field wants the raw scan
  const gap = now - state.last
  if (e.key === 'Enter') {
    const isScan = state.buf.length >= MIN_LENGTH && gap <= MAX_GAP_MS * 3
    const { buf: code, target: field, startValue: before } = state
    state = { buf: '', last: 0, target: null, startValue: null, swallowUntil: state.swallowUntil }
    if (!isScan) return
    e.preventDefault() // also stops the Enter from submitting a form (e.g. the sign-in form)
    e.stopPropagation()
    state.swallowUntil = now + TRAILING_KEYS_MS
    if (field && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && before !== null && field.value !== before) {
      restoreValue(field, before)
    }
    deliver(code)
    return
  }
  if (e.key.length !== 1) return
  if (!state.buf || gap > MAX_GAP_MS) {
    state.buf = ''
    state.target = el
    state.startValue = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : null
  }
  state.buf += e.key
  state.last = now
}

function addListener() {
  if (listeners++ === 0) window.addEventListener('keydown', onKeyDown, true)
}
function removeListener() {
  if (--listeners === 0) {
    window.removeEventListener('keydown', onKeyDown, true)
    state = { buf: '', last: 0, target: null, startValue: null, swallowUntil: 0 }
  }
}

/**
 * A screen takes the scanner while `enabled`: scans go to `onScan` instead of the global pop-up.
 * (Same signature as before, so existing screens are unchanged.)
 */
export function useBarcodeScanner(enabled, onScan) {
  const handler = useRef(onScan)
  handler.current = onScan

  useEffect(() => {
    if (!enabled) return undefined
    const claim = { handler }
    claims.push(claim)
    addListener()
    return () => {
      const i = claims.indexOf(claim)
      if (i >= 0) claims.splice(i, 1)
      removeListener()
    }
  }, [enabled])
}

/**
 * The global scan pop-up's handler (used only by ScanPopup). Pass null to stop listening.
 * @returns cleanup function
 */
export function setGlobalScanHandler(fn) {
  globalHandler = fn
  addListener()
  return () => {
    if (globalHandler === fn) globalHandler = null
    removeListener()
  }
}

/** True while a screen has claimed the scanner (for tests / diagnostics). */
export const scannerClaimed = () => claims.length > 0

/** Tell screens that show stock quantities to reload (after a change made from the scan pop-up). */
export const INVENTORY_CHANGED_EVENT = 'glamzone:inventory-changed'
export const SCANNER_SETTING_EVENT = 'glamzone:scanner-setting-changed'

export function useInventoryChanged(callback) {
  const cb = useRef(callback)
  cb.current = callback
  useEffect(() => {
    const on = () => cb.current()
    window.addEventListener(INVENTORY_CHANGED_EVENT, on)
    return () => window.removeEventListener(INVENTORY_CHANGED_EVENT, on)
  }, [])
}
