/**
 * The start-up splash (markup in index.html). The logo is set here so it comes from the bundled
 * artwork; the splash fades out as soon as the app knows which screen to show — after at least
 * MIN_MS since start, so it never just flickers. It never waits for anything else.
 */
import logo from '@brand/01_Glamzone_Full_Logo_Black_Transparent.png'

const MIN_MS = 650
let done = false

export function initSplash() {
  const img = document.getElementById('splash-logo')
  if (!img) return
  img.onload = () => img.classList.add('loaded')
  img.src = logo
}

export function dismissSplash() {
  if (done) return
  done = true
  const el = document.getElementById('splash')
  if (!el) return
  const wait = Math.max(0, MIN_MS - performance.now())
  setTimeout(() => {
    el.classList.add('splash-out')
    setTimeout(() => el.remove(), 380)
  }, wait)
}
