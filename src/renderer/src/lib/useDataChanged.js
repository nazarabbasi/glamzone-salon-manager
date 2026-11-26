import { useEffect, useRef } from 'react'

/**
 * Run `callback` shortly after records of the given kinds change anywhere in Glamzone (the main
 * process's data-changed signal: domain names only, never records). Debounced; while the window is
 * hidden the refresh waits until it is visible again. No polling.
 */
export function useDataChanged(domains, callback, { delay = 250 } = {}) {
  const cb = useRef(callback)
  cb.current = callback
  const key = domains.join('|')
  useEffect(() => {
    const wanted = new Set([...key.split('|'), 'all'])
    let timer = null
    let pending = false
    const run = () => {
      timer = null
      if (document.hidden) return void (pending = true)
      pending = false
      cb.current?.()
    }
    const off = window.api.events?.onDataChanged?.((note) => {
      if (!note.domains.some((d) => wanted.has(d))) return
      clearTimeout(timer)
      timer = setTimeout(run, delay)
    })
    const onVisible = () => !document.hidden && pending && run()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off?.()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [key, delay])
}
