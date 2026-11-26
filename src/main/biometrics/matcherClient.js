/**
 * Client for the fingerprint matcher helper (resources/biometrics, SourceAFIS 3.18.1 in a bundled Java
 * runtime). The helper is a separate process that talks only over stdin/stdout, one JSON per line.
 *
 * - Started on demand, warmed up, restarted automatically if it exits.
 * - Every request has a timeout; a stuck helper is killed and restarted.
 * - The gallery (decrypted templates of enrolled fingers) is re-sent after every restart.
 * - Nothing is written to disk and no fingerprint data is ever logged.
 *
 * No Electron dependency: tests use the same client against the real helper.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export const ENGINE = 'sourceafis-3.18.1-java'
export const CAPTURE_DPI = 700 // HID pipeline output for the DigitalPersona 4500 (docs/fingerprint-attendance.md §2)

/** Locate the helper files. Returns null when the matcher has not been prepared (npm run biometrics:setup). */
export function findMatcher(dir) {
  const java = join(dir, 'runtime', 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  const cls = join(dir, 'build', 'AfisHelper.class')
  const lib = join(dir, 'lib')
  const manifestFile = join(dir, 'manifest.json')
  if (![java, cls, lib, manifestFile].every(existsSync)) return null
  let manifest = null
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch {
    return null
  }
  if (manifest.engine !== ENGINE) return null
  return { java, classpath: `${join(lib, '*')}${delimiter}${join(dir, 'build')}`, manifest }
}

/**
 * @param {{ dir: string, timeoutMs?: number, logger?: Console, spawnImpl?: typeof spawn }} options
 */
export function createMatcherClient({ dir, timeoutMs = 15_000, logger = console, spawnImpl = spawn }) {
  let child = null
  let ready = null // Promise resolved when the helper printed {"ready":true}
  let nextId = 1
  const pending = new Map()
  let gallery = [] // [{ key, template: base64 }]
  let galleryVersion = 0
  let sentGalleryVersion = -1
  let stopped = false
  let lastError = null

  function failAll(err) {
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    pending.clear()
  }

  function start() {
    if (child) return ready
    const found = findMatcher(dir)
    if (!found) {
      lastError = 'The fingerprint matcher is not installed with this copy of Glamzone.'
      return Promise.reject(new Error(lastError))
    }
    sentGalleryVersion = -1
    const proc = spawnImpl(found.java, ['-Xmx256m', '-Xss2m', '-cp', found.classpath, 'AfisHelper'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    child = proc
    let buf = ''
    ready = new Promise((resolve, reject) => {
      const startTimer = setTimeout(() => reject(new Error('The fingerprint matcher did not start in time.')), 30_000)
      proc.stdout.on('data', (d) => {
        buf += d.toString('utf8')
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!line) continue
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (msg.ready) {
            clearTimeout(startTimer)
            lastError = null
            resolve()
            continue
          }
          const p = pending.get(msg.id)
          if (!p) continue
          pending.delete(msg.id)
          clearTimeout(p.timer)
          if (msg.ok) p.resolve(msg)
          else p.reject(new Error(msg.error || 'Matcher error'))
        }
      })
      proc.on('error', (err) => {
        clearTimeout(startTimer)
        lastError = 'The fingerprint matcher could not be started.'
        logger.error('[matcher] could not start:', err.message)
        reject(err)
      })
      proc.on('exit', (code) => {
        clearTimeout(startTimer)
        if (child === proc) {
          child = null
          ready = null
        }
        failAll(new Error('The fingerprint matcher stopped.'))
        if (!stopped) logger.error(`[matcher] helper exited (code ${code})`)
        reject(new Error('The fingerprint matcher stopped.'))
      })
    })
    proc.stderr.on('data', () => {}) // the library prints a harmless logging notice; never contains fingerprint data
    ready.catch(() => {})
    return ready
  }

  async function request(op, body = {}) {
    if (stopped) throw new Error('The fingerprint matcher has been stopped.')
    await start()
    const proc = child
    return new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('The fingerprint matcher did not answer in time.'))
        try {
          proc?.kill() // restarted automatically on the next request
        } catch {
          /* already gone */
        }
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      proc.stdin.write(JSON.stringify({ id, op, ...body }) + '\n')
    })
  }

  async function ensureGallery() {
    if (sentGalleryVersion === galleryVersion && child) return
    const v = galleryVersion
    await request('gallery', { entries: gallery })
    sentGalleryVersion = v
  }

  return {
    available: () => Boolean(findMatcher(dir)),
    lastError: () => lastError,
    running: () => Boolean(child),

    /** Start and warm up the helper (first extraction is slower while Java warms up). */
    async warmUp() {
      await request('ping')
      return true
    },

    /** 8-bit grey pixels (row-major) at CAPTURE_DPI -> template (Buffer). */
    async extract(grey, width, height, dpi = CAPTURE_DPI) {
      const r = await request('extract', { w: width, h: height, dpi, pixels: Buffer.from(grey).toString('base64') })
      return { template: Buffer.from(r.template, 'base64'), ms: r.ms }
    },

    /** Replace the in-memory gallery. entries: [{ key, template: Buffer }] */
    setGallery(entries) {
      gallery = entries.map((e) => ({ key: String(e.key), template: Buffer.from(e.template).toString('base64') }))
      galleryVersion++
    },
    gallerySize: () => gallery.length,

    /** 1:N against the gallery. @returns {Promise<{ scores: {key, score}[], ms: number }>} best first */
    async identify(template) {
      await ensureGallery()
      const r = await request('identify', { probe: Buffer.from(template).toString('base64') })
      return { scores: r.scores, ms: r.ms }
    },

    /** 1:1 score between two templates. */
    async match(a, b) {
      const r = await request('match', { a: Buffer.from(a).toString('base64'), b: Buffer.from(b).toString('base64') })
      return r.score
    },

    stop() {
      stopped = true
      gallery = []
      galleryVersion++
      failAll(new Error('The fingerprint matcher has been stopped.'))
      try {
        child?.stdin.end()
        child?.kill()
      } catch {
        /* already gone */
      }
      child = null
      ready = null
    }
  }
}
