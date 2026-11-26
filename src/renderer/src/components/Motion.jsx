/**
 * Small motion helpers — no animation library. Everything animates transform / opacity / SVG strokes
 * only, and switches off when Windows "Show animations" is off (prefers-reduced-motion).
 *
 *   <AnimatedNumber value={n} format={fn} />  counts up from the previous value (ease-out, ~700 ms)
 *   <SuccessMark />                           a circle and tick that draw themselves (payment recorded)
 *   <Skeleton lines={3} /> / <SkeletonBlock />  calm shimmer placeholders while data loads
 */
import { useEffect, useRef, useState } from 'react'

export const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const easeOut = (t) => 1 - Math.pow(1 - t, 3)

/** Count from the last shown value to `value`. Non-numbers are shown as they are. */
export function useCountUp(value, { duration = 700 } = {}) {
  const [shown, setShown] = useState(typeof value === 'number' ? (prefersReducedMotion() ? value : 0) : value)
  const from = useRef(typeof value === 'number' && !prefersReducedMotion() ? 0 : value)
  useEffect(() => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      setShown(value)
      from.current = value
      return undefined
    }
    const start = typeof from.current === 'number' ? from.current : 0
    if (prefersReducedMotion() || start === value) {
      setShown(value)
      from.current = value
      return undefined
    }
    let raf = 0
    const t0 = performance.now()
    const tick = (now) => {
      const t = Math.min(1, (now - t0) / duration)
      const v = start + (value - start) * easeOut(t)
      setShown(t === 1 ? value : Math.round(v))
      if (t < 1) raf = requestAnimationFrame(tick)
      else from.current = value
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      from.current = value
    }
  }, [value, duration])
  return shown
}

export function AnimatedNumber({ value, format = (v) => v, duration }) {
  const v = useCountUp(value, { duration })
  if (value === null || value === undefined) return format(value)
  return <span className="num-anim">{typeof v === 'number' ? format(v) : v}</span>
}

/** Payment recorded / saved: the ring draws, then the tick. */
export function SuccessMark({ size = 64 }) {
  return (
    <svg className="success-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <circle className="success-mark-ring" cx="32" cy="32" r="28" />
      <path className="success-mark-tick" d="M20 33l8 8 16-17" />
    </svg>
  )
}

export function Skeleton({ lines = 3, className = '' }) {
  return (
    <div className={`skeleton-lines ${className}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton" style={{ width: `${92 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  )
}

export function SkeletonBlock({ height = 120, className = '' }) {
  return <div className={`skeleton skeleton-block ${className}`} style={{ height }} aria-hidden="true" />
}
