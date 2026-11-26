import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'

/**
 * Load data from window.api with loading/error state and session-expiry handling.
 * `deps` re-run the loader (e.g. filters). Stale responses are ignored.
 */
export function useLoad(loader, deps = []) {
  const { handleAuthError } = useAuth()
  const [state, setState] = useState({ data: null, error: null, loading: true })
  const seq = useRef(0)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(loader, deps)

  const reload = useCallback(async () => {
    const mine = ++seq.current
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const data = await run()
      if (mine === seq.current) setState({ data, error: null, loading: false })
    } catch (err) {
      if (mine !== seq.current) return
      if (!handleAuthError(err)) setState((s) => ({ ...s, error: err.message, loading: false }))
    }
  }, [run, handleAuthError])

  useEffect(() => {
    reload()
  }, [reload])

  return { ...state, reload, setData: (d) => setState((s) => ({ ...s, data: d })) }
}

/** Debounce a changing value. */
export function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}
