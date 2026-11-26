/**
 * The real fingerprint matcher helper (resources/biometrics: SourceAFIS 3.18.1 in the bundled Java
 * runtime), driven through the same client the app uses. Synthetic ridge-like images only — no real
 * fingerprints are used or stored by the automated tests. Accuracy on real fingers is validated on the
 * DigitalPersona 4500 (G1/G2, docs/fingerprint-attendance.md).
 *
 * Needs `npm run biometrics:setup` once; without it these tests are skipped with a clear message.
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createMatcherClient, findMatcher, ENGINE, CAPTURE_DPI } from '../src/main/biometrics/matcherClient.js'

const DIR = join(process.cwd(), 'resources', 'biometrics')
const installed = Boolean(findMatcher(DIR))

/** A synthetic 500×550 "fingerprint-like" image: curved ridges with a few breaks (gives minutiae). */
function synthetic(seed) {
  const w = 500, h = 550, px = Buffer.alloc(w * h, 255)
  const cx = 250 + (seed % 7) * 9, cy = 300 - (seed % 5) * 11
  for (let y = 40; y < 510; y++) {
    for (let x = 60; x < 440; x++) {
      const r = Math.hypot(x - cx, (y - cy) * 1.25) + 6 * Math.sin((x + seed * 13) / 37) + 4 * Math.cos((y - seed * 7) / 29)
      let v = Math.sin(r / 2.0) // ~12.6 px period ≈ 0.46 mm at 700 ppi
      if (((Math.floor(x / 41) + Math.floor(y / 53) + seed) % 9) === 0 && Math.abs(Math.sin(r / 4.0)) < 0.25) v = -v // ridge breaks
      px[y * w + x] = v > 0 ? 40 : 215
    }
  }
  return { w, h, px }
}

describe('real SourceAFIS matcher helper', { skip: installed ? false : 'matcher not prepared — run: npm run biometrics:setup' }, () => {
  let m
  before(async () => {
    m = createMatcherClient({ dir: DIR, logger: { error() {} } })
    await m.warmUp()
  })
  after(() => m?.stop())

  test('the bundled helper is the pinned engine at 700 ppi', () => {
    const f = findMatcher(DIR)
    assert.equal(f.manifest.engine, ENGINE)
    assert.equal(f.manifest.dpi, 700)
    assert.equal(CAPTURE_DPI, 700)
    assert.equal(ENGINE, 'sourceafis-3.18.1-java')
  })

  test('extract → template; identical images match far better than different ones; 1:N is ranked', async () => {
    const a = synthetic(1), b = synthetic(4)
    const ta = (await m.extract(a.px, a.w, a.h)).template
    const ta2 = (await m.extract(a.px, a.w, a.h)).template
    const tb = (await m.extract(b.px, b.w, b.h)).template
    assert.ok(ta.length > 50)
    const same = await m.match(ta, ta2)
    const diff = await m.match(ta, tb)
    assert.ok(same > diff, `same ${same} should exceed different ${diff}`)
    m.setGallery([{ key: 'a#0', template: ta }, { key: 'b#0', template: tb }])
    const { scores } = await m.identify(ta2)
    assert.deepEqual(scores.map((s) => s.key).sort(), ['a#0', 'b#0'])
    assert.ok(scores[0].score >= scores[1].score)
    assert.equal(scores[0].key, 'a#0')
  })

  test('bad input is refused and the helper keeps working', async () => {
    await assert.rejects(m.extract(Buffer.alloc(10), 5, 2), /bad image size/)
    await assert.rejects(m.extract(Buffer.alloc(100 * 100), 100, 100, 50), /bad dpi/)
    await assert.rejects(m.extract(Buffer.alloc(99), 100, 100), /pixel count/)
    await assert.rejects(m.match(Buffer.from('not a template'), Buffer.from('x')), /template|Exception/i)
    const ok = synthetic(2)
    assert.ok((await m.extract(ok.px, ok.w, ok.h)).template.length > 0)
  })

  test('speed: extraction and 1:N against 120 templates stay well under a second once warm', async () => {
    const imgs = [3, 5, 6].map(synthetic)
    const templates = []
    for (const i of imgs) templates.push((await m.extract(i.px, i.w, i.h)).template)
    const gallery = []
    for (let i = 0; i < 120; i++) gallery.push({ key: `${i}#0`, template: templates[i % 3] })
    m.setGallery(gallery)
    const t0 = performance.now()
    const probe = (await m.extract(imgs[0].px, imgs[0].w, imgs[0].h)).template
    const { scores } = await m.identify(probe)
    const ms = performance.now() - t0
    assert.equal(scores.length, 120)
    assert.ok(ms < 1000, `took ${Math.round(ms)} ms`)
  })
})

test('without the matcher installed, the client says so clearly (no crash)', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'glamzone-nomatcher-'))
  try {
    const m = createMatcherClient({ dir: empty, logger: { error() {} } })
    assert.equal(m.available(), false)
    await assert.rejects(m.warmUp(), /not installed/)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})
