/**
 * Simulated fingerprint reader + matcher for automated tests (owner-approved "simulated-reader
 * testing"). It replaces only the two things that need hardware: the HID reader's PNG and SourceAFIS.
 * Everything else — router, permissions, database rules, encrypted template store, attendance rules —
 * is the real code.
 *
 *   simSample('nazar-ri')                 a scan of finger "nazar-ri" (what the renderer would send)
 *   simSample('nazar-ri', { variant: 3 }) the same finger placed badly (lower agreement)
 *
 * Scores mimic SourceAFIS's scale: same finger ≈ 150 (minus 40 per variant step between the two
 * scans), different fingers ≈ 4–9 (never near the threshold).
 * Real SourceAFIS behaviour is covered separately by tests/matcherHelper.test.mjs and on the real reader.
 */
const W = 500
const H = 550

export function simSample(finger, { variant = 0 } = {}) {
  return Buffer.from(JSON.stringify({ sim: 1, finger, variant })).toString('base64')
}

/** Stand-in for Electron's nativeImage PNG decoding: a 500×550 grey image carrying the scan identity. */
export function simDecodePng(buf) {
  const text = buf.toString('utf8')
  let o
  try {
    o = JSON.parse(text)
  } catch {
    return { width: 0, height: 0, grey: Buffer.alloc(0) } // not a readable image
  }
  if (o?.sim !== 1) return { width: 0, height: 0, grey: Buffer.alloc(0) }
  const grey = Buffer.alloc(W * H)
  grey.write(JSON.stringify(o), 0, 'utf8')
  return { width: W, height: H, grey }
}

const parse = (t) => {
  const s = Buffer.from(t).toString('utf8').replace(/\0+$/, '')
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

export function scoreOf(a, b) {
  if (!a || !b) return 0
  if (a.finger === b.finger) return Math.max(0, 150 - 40 * Math.abs((a.variant ?? 0) - (b.variant ?? 0)))
  // Deterministic low impostor score 4–9.
  let h = 0
  for (const ch of `${a.finger}|${b.finger}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return 4 + (h % 6)
}

export function createSimMatcher({ installed = true } = {}) {
  let gallery = []
  const calls = { extract: 0, identify: 0, match: 0 }
  return {
    calls,
    available: () => installed,
    setInstalled: (v) => (installed = v),
    lastError: () => null,
    running: () => installed,
    async warmUp() {
      return true
    },
    async extract(grey, width, height, dpi) {
      calls.extract++
      if (dpi !== 700) throw new Error(`simulated matcher expects 700 dpi, got ${dpi}`)
      const end = Buffer.from(grey).indexOf(0)
      const template = Buffer.from(Buffer.from(grey).subarray(0, end < 0 ? 200 : end)) // copy before the caller zeroes the image
      return { template, ms: 1 }
    },
    setGallery(entries) {
      gallery = entries.map((e) => ({ key: e.key, parsed: parse(e.template) }))
    },
    gallerySize: () => gallery.length,
    async identify(template) {
      calls.identify++
      const p = parse(template)
      const scores = gallery.map((g) => ({ key: g.key, score: scoreOf(p, g.parsed) })).sort((a, b) => b.score - a.score)
      return { scores, ms: 1 }
    },
    async match(a, b) {
      calls.match++
      return scoreOf(parse(a), parse(b))
    },
    stop() {
      gallery = []
    }
  }
}
