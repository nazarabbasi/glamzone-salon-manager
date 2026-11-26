/**
 * Regression test (final testing, Nov 2026): the account menu was drawn underneath page content.
 *
 * Root cause: the top bar uses backdrop-filter, which makes it its own stacking context (and the containing
 * block of position: fixed children); the page area (.content) is isolated and comes later in the page, so
 * the whole page was painted over the menu and took its clicks. The same applied to the dialogs opened from
 * the menu, and the Visualise drill-down drawer was positioned against the scrolling widget area instead of
 * the window.
 *
 * Fix: floating UI is rendered under <body> through components/Portal.jsx, and the top bar has an explicit
 * layer. This test pins the structure the fix depends on; the real clicking behaviour (hit-testing every
 * menu item on every page, both roles, after scrolling and resizing, at 100/125/150 % scaling) is checked on
 * the built app by the end-to-end harness (E:\Glamzone\Temp\final-e2e\menu-layering.mjs, vis-float.mjs and
 * the floating-UI audit in e2e-screens.mjs).
 *
 * New full-window overlays must either use <Portal> or be rendered at the app root (outside the layout);
 * this test fails when an overlay appears anywhere else.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8')
const css = read('styles/global.css')

/** All CSS rules for a selector, joined (later rules override earlier ones). */
function rules(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...css.matchAll(new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'gm'))].map((m) => m[1]).join(';')
}
const zIndex = (selector) => {
  const all = [...rules(selector).matchAll(/z-index:\s*(-?\d+)/g)]
  return all.length ? Number(all.at(-1)[1]) : null
}

test('Portal renders into document.body', () => {
  const src = read('components/Portal.jsx')
  assert.match(src, /createPortal\(children, document\.body\)/)
})

test('dialogs, the account menu and the drill-down drawer are rendered through <Portal>', () => {
  for (const [file, what] of [
    ['components/Modal.jsx', 'modal-backdrop'],
    ['pages/visualise/DrillDrawer.jsx', 'drawer-backdrop'],
    ['layout/AppLayout.jsx', 'role="menu"']
  ]) {
    const src = read(file)
    assert.match(src, /import Portal from '[./]+(components\/)?Portal'/, `${file} imports Portal`)
    const open = src.indexOf('<Portal>')
    const at = src.indexOf(what)
    const close = src.indexOf('</Portal>', open)
    assert.ok(open >= 0 && open < at && at < close, `${file}: ${what} is inside <Portal>`)
  }
})

test('account menu: fixed position from the button, follows resize/scroll, closes on outside click and Escape, keyboard navigation', () => {
  const src = read('layout/AppLayout.jsx')
  const menu = src.slice(src.indexOf('function UserMenu'), src.indexOf('export function RegenerateRecoveryKeyModal'))
  assert.match(menu, /getBoundingClientRect\(\)/, 'placed from the account button')
  assert.match(menu, /addEventListener\('resize', place\)/, 'repositions on resize')
  assert.match(menu, /addEventListener\('scroll', place, true\)/, 'repositions on any scroll')
  assert.match(menu, /addEventListener\('mousedown'/, 'outside click closes')
  assert.match(menu, /menuRef\.current\?\.contains/, 'clicks inside the (portalled) menu do not count as outside')
  assert.match(menu, /e\.key === 'Escape'/, 'Escape closes')
  for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab']) assert.ok(menu.includes(`'${k}'`), `${k} handled`)
  assert.match(menu, /aria-haspopup="menu"/)
  assert.match(menu, /aria-expanded=\{open\}/)
  for (const label of ['Change password', 'New recovery key', 'Sign out']) assert.ok(menu.includes(label), `${label} item present`)
  // Permissions unchanged: the recovery-key item is still gated by its permission.
  assert.match(menu, /can\('account\.recovery_key'\) && \(/)
})

test('layer order: page < top bar < account menu < dialogs < toasts < attendance < scanner pop-up', () => {
  const topbar = rules('.topbar')
  assert.match(topbar, /position:\s*relative/, 'top bar is positioned')
  const order = [
    ['.topbar', zIndex('.topbar')],
    ['.menu.account-menu', zIndex('.menu.account-menu')],
    ['.modal-backdrop', zIndex('.modal-backdrop')],
    ['.toast-stack', zIndex('.toast-stack')],
    ['.attendance-overlay', zIndex('.attendance-overlay')],
    ['.scan-backdrop', zIndex('.scan-backdrop')]
  ]
  for (const [sel, z] of order) assert.equal(typeof z, 'number', `${sel} has a z-index`)
  for (let i = 1; i < order.length; i++) assert.ok(order[i][1] > order[i - 1][1], `${order[i][0]} (${order[i][1]}) above ${order[i - 1][0]} (${order[i - 1][1]})`)
  assert.match(rules('.menu.account-menu'), /position:\s*fixed/, 'account menu is fixed (placed against the window)')
  assert.ok(zIndex('.drawer-backdrop') > zIndex('.menu.account-menu'), 'drill-down drawer covers the account menu')
})

test('every full-window overlay is portalled or rendered at the app root', () => {
  // Rendered at the app root, outside the layout (see App.jsx): no layout container can trap them.
  const ROOT = {
    'components/ScanPopup.jsx': 'ScanPopupHost is rendered next to <Gate /> in App.jsx',
    'components/Toast.jsx': 'ToastProvider wraps the whole app',
    'context/AttendanceContext.jsx': 'AttendanceProvider wraps the whole app',
    'layout/AppLayout.jsx': 'IdleWarning sits in .main, which creates no stacking context'
  }
  const app = read('App.jsx')
  assert.match(app, /<Gate \/>\s*(\{\/\*[^]*?\*\/\}\s*)?<ScanPopupHost \/>/, 'ScanPopupHost is at the root, beside Gate')
  assert.doesNotMatch(rules('.main'), /(z-index|transform|filter|isolation|contain|will-change)/, '.main creates no stacking context')

  const files = []
  const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.jsx') && files.push(join(d, f))))
  walk(SRC)
  const overlay = /className=\{?[`"'][^`"']*\b(modal-backdrop|drawer-backdrop|attendance-overlay|toast-stack|idle-warning)\b/
  const offenders = []
  for (const f of files) {
    const rel = relative(SRC, f).replace(/\\/g, '/')
    const src = readFileSync(f, 'utf8')
    if (!overlay.test(src)) continue
    if (/<Portal>/.test(src) || ROOT[rel]) continue
    offenders.push(rel)
  }
  assert.deepEqual(offenders, [], 'overlays rendered inside the layout without <Portal>')
})
