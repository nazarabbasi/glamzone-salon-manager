/**
 * Accessible modal dialog. Closes on Escape or backdrop click (unless `busy`).
 * Motion: the dialog rises and fades in; closing with Escape or the backdrop plays a short exit first.
 * (A dialog closed by its own buttons simply unmounts — the parent owns that state.)
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import Portal from './Portal'

const EXIT_MS = 150

export default function Modal({ title, subtitle, onClose, busy = false, children, footer, width = 480 }) {
  const ref = useRef(null)
  const [leaving, setLeaving] = useState(false)
  const close = useCallback(() => {
    if (busy || leaving) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return onClose()
    setLeaving(true)
    setTimeout(onClose, EXIT_MS)
  }, [busy, leaving, onClose])

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && close()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])

  useEffect(() => {
    ref.current?.querySelector('input, select, textarea, button')?.focus()
  }, [])

  // Rendered under <body> (see Portal) so no layout container can draw page content over it or clip it.
  return (
    <Portal>
      <div className={`modal-backdrop${leaving ? ' is-leaving' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ width }} ref={ref}>
          <div className="modal-header">
            <h2>{title}</h2>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-footer">{footer}</div>}
        </div>
      </div>
    </Portal>
  )
}
