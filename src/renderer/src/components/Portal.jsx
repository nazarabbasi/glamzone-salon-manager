/**
 * Renders floating UI (dialogs, the account menu, the drill-down drawer) directly under <body>, outside the
 * app layout.
 *
 * Why: layout containers create their own stacking contexts and containing blocks — the top bar uses
 * backdrop-filter, the page area uses isolation, animated page elements use transforms — and anything
 * floating inside them is drawn, positioned and hit-tested within that container, so it can end up
 * underneath page content or be clipped to the container's box. Under <body>, a floating element's
 * z-index and position are relative to the whole window.
 * React events still bubble to the component that rendered it, exactly as before.
 */
import { createPortal } from 'react-dom'

export default function Portal({ children }) {
  return createPortal(children, document.body)
}
