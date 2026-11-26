/**
 * Fingerprint enrolment and identification (docs/fingerprint-attendance.md).
 *
 * Ties together: the encrypted template store (security/fingerprintStore.js), the SourceAFIS matcher
 * helper (biometrics/matcherClient.js) and the database. No Electron dependency — the PNG decoder,
 * store and matcher are injected, so tests run the same code with a simulated reader.
 *
 * Privacy rules enforced here:
 *  - Fingerprint images are decoded in memory, turned into a template and discarded. Never stored.
 *  - Templates leave this module only towards the encrypted store and the matcher helper.
 *  - Nothing returned to the UI contains template or image data.
 *  - Normal punches are not written to the Activity Log; unrecognised attempts are, rate-limited.
 */
import { AppError, notFound, validationError, conflict } from '../lib/errors.js'
import { audit } from './audit.js'
import { FINGERS, attendanceConfig, recordPunch, localTime, daySummary } from './attendance.js'
import { ENGINE, CAPTURE_DPI } from '../biometrics/matcherClient.js'
import { MIN_MATCH_THRESHOLD } from './settings.js'

export const CONSENT_VERSION = 1
export const CONSENT_TEXT =
  'I agree that Glamzone may store an encrypted template of my fingerprint on this computer to record my attendance. ' +
  'No fingerprint image is kept. I can withdraw my consent at any time; my fingerprint data is then deleted. My attendance history is kept.'

const MAX_SAMPLE_BASE64 = 2_000_000 // a 500×550 PNG is ~160–210 KB
const B64 = /^[A-Za-z0-9+/]+={0,2}$/
const BAD_QUALITY = new Set(['FakeFinger', 'NotAFinger'])
const UNKNOWN_LOG_EVERY_MS = 5 * 60_000

const unavailable = (msg) => new AppError('CONFLICT', msg)

/**
 * @param {{
 *   store: ReturnType<import('../security/fingerprintStore.js').createFingerprintStore>,
 *   matcher: ReturnType<import('../biometrics/matcherClient.js').createMatcherClient>,
 *   decodePng: (png: Buffer) => { width: number, height: number, grey: Buffer },
 *   now?: () => number,
 *   logger?: Console
 * }} deps
 */
export function createFingerprintService({ store, matcher, decodePng, now = Date.now, logger = console }) {
  /** enrolment sessions by window (senderId) */
  const sessions = new Map()
  /** gallery key -> { enrollmentId, staffId } */
  let galleryIndex = new Map()
  let missing = new Set() // enrollment ids whose templates are not on this computer
  let loadedFor = null // the database the gallery was built from
  let unknownLog = { since: null, count: 0, lastLoggedAt: 0 }
  let fakeLogAt = 0

  // ------------------------------------------------------------ helpers

  function sampleToTemplate(sample) {
    if (typeof sample !== 'string' || sample.length > MAX_SAMPLE_BASE64 || !B64.test(sample)) throw validationError('Invalid fingerprint sample.')
    const png = Buffer.from(sample, 'base64')
    let decoded
    try {
      decoded = decodePng(png)
    } finally {
      png.fill(0)
    }
    const { width, height, grey } = decoded
    if (!width || !height || width < 100 || height < 100 || width > 2000 || height > 2000 || grey.length !== width * height) {
      grey?.fill?.(0)
      throw validationError('The fingerprint image could not be read. Please try again.')
    }
    return matcher.extract(grey, width, height, CAPTURE_DPI).finally(() => grey.fill(0))
  }

  function activeEnrollments(db) {
    return db
      .prepare(
        `SELECT e.id, e.staff_id AS staffId, e.finger, e.template_ref AS ref, e.enrolled_at AS enrolledAt, s.full_name AS name, s.is_active AS active
         FROM fingerprint_enrollments e JOIN staff s ON s.id = e.staff_id WHERE e.removed_at IS NULL`
      )
      .all()
  }

  /** Rebuild the matcher's in-memory gallery from the database + encrypted store. */
  function reloadGallery(db) {
    const entries = []
    const index = new Map()
    const miss = new Set()
    for (const e of activeEnrollments(db)) {
      if (e.active !== 1) continue // deactivated employees cannot punch (history kept)
      const templates = store.get(e.ref)
      if (!templates) {
        miss.add(e.id)
        continue
      }
      templates.forEach((t, i) => {
        const key = `${e.id}#${i}`
        entries.push({ key, template: t })
        index.set(key, { enrollmentId: e.id, staffId: e.staffId })
      })
    }
    matcher.setGallery(entries) // the matcher keeps its own copy…
    for (const e of entries) e.template.fill(0) // …so the decrypted buffers can be wiped now
    galleryIndex = index
    missing = miss
    loadedFor = db
    return { fingers: index.size ? new Set([...index.values()].map((v) => v.enrollmentId)).size : 0, missing: miss.size }
  }
  const ensureGallery = (db) => {
    if (loadedFor !== db) reloadGallery(db)
  }

  /** Best score per employee from identify() scores. */
  function bestPerStaff(scores) {
    const best = new Map()
    for (const s of scores) {
      const hit = galleryIndex.get(s.key)
      if (!hit) continue
      const cur = best.get(hit.staffId)
      if (!cur || cur.score < s.score) best.set(hit.staffId, { score: s.score, enrollmentId: hit.enrollmentId })
    }
    return [...best.entries()].map(([staffId, v]) => ({ staffId, ...v })).sort((a, b) => b.score - a.score)
  }

  const staffName = (db, id) => db.prepare('SELECT full_name FROM staff WHERE id = ?').get(id)?.full_name ?? null

  function noteUnknown(db) {
    const t = now()
    if (!unknownLog.since) unknownLog.since = t
    unknownLog.count++
    if (t - unknownLog.lastLoggedAt >= UNKNOWN_LOG_EVERY_MS) {
      try {
        audit(db, null, 'attendance.unknown_fingerprint', { details: { attempts: unknownLog.count, since: localTime(new Date(unknownLog.since).toISOString()) } })
      } catch (err) {
        logger.error('[fingerprints] could not log unknown attempt', err.message)
      }
      unknownLog = { since: null, count: 0, lastLoggedAt: t }
    }
  }

  // ------------------------------------------------------------ status

  function status(db) {
    const cfg = attendanceConfig(db)
    const matcherInstalled = matcher.available()
    const storeAvailable = store.isAvailable()
    let enrolled = 0
    if (matcherInstalled && storeAvailable) {
      try {
        ensureGallery(db)
        enrolled = new Set([...galleryIndex.values()].map((v) => v.staffId)).size
      } catch {
        enrolled = 0
      }
    }
    return {
      enabled: cfg.enabled,
      ready: cfg.enabled && matcherInstalled && storeAvailable,
      matcherInstalled,
      storeAvailable,
      hasEnrolments: enrolled > 0,
      confirmSeconds: cfg.confirmSeconds
    }
  }

  // ------------------------------------------------------------ punches

  /**
   * Identify a scan and record attendance.
   * @returns {Promise<{ result: 'check_in'|'check_out'|'duplicate'|'unknown'|'refused'|'disabled'|'unavailable', name?: string, time?: string, date?: string, overtimeMinutes?: number }>}
   */
  async function punch(db, { sample, quality }) {
    const cfg = attendanceConfig(db)
    if (!cfg.enabled) return { result: 'disabled' }
    if (!matcher.available() || !store.isAvailable()) return { result: 'unavailable' }
    if (typeof quality === 'string' && BAD_QUALITY.has(quality)) {
      if (now() - fakeLogAt > 60_000) {
        fakeLogAt = now()
        try {
          audit(db, null, 'attendance.refused_by_reader', { details: { quality } })
        } catch {
          /* never block */
        }
      }
      return { result: 'refused' }
    }
    ensureGallery(db)
    if (!galleryIndex.size) return { result: 'unknown' }
    const { template } = await sampleToTemplate(sample)
    let ranked
    try {
      ranked = bestPerStaff((await matcher.identify(template)).scores)
    } finally {
      template.fill(0)
    }
    const best = ranked[0]
    const threshold = Math.max(MIN_MATCH_THRESHOLD, cfg.threshold)
    if (!best || best.score < threshold) {
      noteUnknown(db)
      return { result: 'unknown' }
    }
    const staff = db.prepare('SELECT id, full_name, is_active FROM staff WHERE id = ?').get(best.staffId)
    if (!staff || staff.is_active !== 1) {
      noteUnknown(db)
      return { result: 'unknown' }
    }
    const at = new Date(now()).toISOString()
    const r = recordPunch(db, { staffId: staff.id, enrollmentId: best.enrollmentId, score: best.score, at })
    const out = { result: r.kind, name: staff.full_name, time: localTime(r.kind === 'duplicate' ? r.previousAt : at), date: r.workDate }
    // The check-out confirmation also says how much overtime today was (derived, never stored).
    if (r.kind === 'check_out') {
      try {
        out.overtimeMinutes = daySummary(db, staff.id, r.workDate).overtimeMinutes
      } catch {
        /* the punch is recorded; the extra line is optional */
      }
    }
    return out
  }

  // ------------------------------------------------------------ consent

  function activeConsent(db, staffId) {
    return db.prepare('SELECT id, given_at AS givenAt FROM biometric_consents WHERE staff_id = ? AND withdrawn_at IS NULL').get(staffId)
  }

  function recordConsent(db, user, { staffId }) {
    const s = db.prepare('SELECT id, full_name, is_active FROM staff WHERE id = ?').get(staffId)
    if (!s) throw notFound('Employee not found.')
    if (s.is_active !== 1) throw validationError('This employee is deactivated.')
    if (activeConsent(db, s.id)) throw conflict('Consent is already recorded for this employee.')
    return db.transaction(() => {
      const { lastInsertRowid } = db.prepare('INSERT INTO biometric_consents (staff_id, consent_version, recorded_by) VALUES (?, ?, ?)').run(s.id, CONSENT_VERSION, user.id)
      audit(db, user, 'fingerprint.consent_recorded', { entityType: 'staff', entityId: s.id, details: { employee: s.full_name, consentVersion: CONSENT_VERSION } })
      return Number(lastInsertRowid)
    })()
  }

  /** Withdrawing consent deletes the employee's fingerprints (templates + keys). History stays. */
  function withdrawConsent(db, user, { staffId }) {
    const s = db.prepare('SELECT id, full_name FROM staff WHERE id = ?').get(staffId)
    if (!s) throw notFound('Employee not found.')
    const c = activeConsent(db, s.id)
    if (!c) throw validationError('No active consent for this employee.')
    const fingers = db.prepare('SELECT id, finger, template_ref AS ref FROM fingerprint_enrollments WHERE staff_id = ? AND removed_at IS NULL').all(s.id)
    db.transaction(() => {
      const ts = new Date(now()).toISOString()
      for (const f of fingers) db.prepare('UPDATE fingerprint_enrollments SET removed_at = ?, removed_by = ?, remove_reason = ? WHERE id = ?').run(ts, user.id, 'Consent withdrawn', f.id)
      db.prepare('UPDATE biometric_consents SET withdrawn_at = ?, withdrawn_by = ? WHERE id = ?').run(ts, user.id, c.id)
      audit(db, user, 'fingerprint.consent_withdrawn', { entityType: 'staff', entityId: s.id, details: { employee: s.full_name, fingersRemoved: fingers.length } })
    })()
    for (const f of fingers) store.remove(f.ref) // after the database commit: never a template without a record
    reloadGallery(db)
    return { fingersRemoved: fingers.length }
  }

  // ------------------------------------------------------------ overview (Super Admin)

  function overview(db) {
    ensureGallery(db)
    const staff = db.prepare('SELECT id, full_name AS name, is_active AS active FROM staff ORDER BY is_active DESC, full_name COLLATE NOCASE').all()
    const enr = db
      .prepare('SELECT id, staff_id AS staffId, finger, enrolled_at AS enrolledAt, impressions, min_agreement AS minAgreement, test_score AS testScore FROM fingerprint_enrollments WHERE removed_at IS NULL')
      .all()
    const cons = db.prepare('SELECT staff_id AS staffId, given_at AS givenAt FROM biometric_consents WHERE withdrawn_at IS NULL').all()
    const consentBy = new Map(cons.map((c) => [c.staffId, c.givenAt]))
    const leftover = store.isAvailable()
      ? store.refs().filter((r) => !db.prepare('SELECT 1 FROM fingerprint_enrollments WHERE template_ref = ? AND removed_at IS NULL').get(r)).length
      : 0
    return {
      consentText: CONSENT_TEXT,
      fingers: FINGERS,
      leftoverFingers: leftover,
      staff: staff
        .filter((s) => s.active === 1 || enr.some((e) => e.staffId === s.id))
        .map((s) => ({
          id: s.id,
          name: s.name,
          active: s.active === 1,
          consentGivenAt: consentBy.get(s.id) ?? null,
          fingers: enr
            .filter((e) => e.staffId === s.id)
            .map((e) => ({ id: e.id, finger: e.finger, label: FINGERS[e.finger], enrolledAt: e.enrolledAt, quality: { impressions: e.impressions, minAgreement: e.minAgreement, testScore: e.testScore }, needsReenrolment: missing.has(e.id) }))
        }))
    }
  }

  // ------------------------------------------------------------ enrolment

  /** Start a guided enrolment for one finger (in the Super Admin's window). */
  function startEnrollment(db, user, senderId, { staffId, finger }) {
    if (!matcher.available()) throw unavailable('The fingerprint matcher is not installed with this copy of Glamzone.')
    if (!store.isAvailable()) throw unavailable('Windows data protection is not available, so fingerprints cannot be stored safely on this computer.')
    if (!Object.hasOwn(FINGERS, finger)) throw validationError('Choose a finger.')
    const s = db.prepare('SELECT id, full_name, is_active FROM staff WHERE id = ?').get(staffId)
    if (!s) throw notFound('Employee not found.')
    if (s.is_active !== 1) throw validationError('This employee is deactivated.')
    const consent = activeConsent(db, s.id)
    if (!consent) throw validationError('Record the employee’s consent before enrolling a fingerprint.')
    const active = db.prepare('SELECT finger FROM fingerprint_enrollments WHERE staff_id = ? AND removed_at IS NULL').all(s.id)
    if (active.some((a) => a.finger === finger)) throw conflict(`${FINGERS[finger]} is already enrolled for ${s.full_name}. Remove it first to enrol it again.`)
    if (active.length >= 2) throw conflict(`${s.full_name} already has two enrolled fingers.`)
    const cfg = attendanceConfig(db)
    sessions.set(senderId, { staffId: s.id, staffName: s.full_name, finger, consentId: consent.id, need: cfg.enrolImpressions, minAgreement: Math.max(MIN_MATCH_THRESHOLD, cfg.enrolMinAgreement), templates: [], agreements: [], phase: 'impressions', startedAt: now(), userId: user.id })
    return { need: cfg.enrolImpressions, finger: FINGERS[finger], employee: s.full_name }
  }

  function cancelEnrollment(senderId) {
    const s = sessions.get(senderId)
    if (s) s.templates.forEach((t) => t.fill(0))
    sessions.delete(senderId)
    return true
  }

  /**
   * One scan during enrolment. Impressions first (each must agree with the earlier ones), then a
   * confirming test scan; only then is anything stored.
   */
  async function enrollmentSample(db, user, senderId, { sample, quality }) {
    const sess = sessions.get(senderId)
    if (!sess || sess.userId !== user.id) throw validationError('No fingerprint enrolment is in progress. Start again.')
    if (now() - sess.startedAt > 15 * 60_000) {
      cancelEnrollment(senderId)
      throw validationError('The enrolment took too long and was cancelled. Start again.')
    }
    if (typeof quality === 'string' && BAD_QUALITY.has(quality)) return { step: 'retry', message: 'The reader did not accept this as a real finger. Try again.' }
    const cfg = attendanceConfig(db)
    const threshold = Math.max(MIN_MATCH_THRESHOLD, cfg.threshold)
    ensureGallery(db)
    const { template } = await sampleToTemplate(sample)

    if (sess.phase === 'impressions') {
      // Duplicate check: this finger must not already belong to someone else.
      if (galleryIndex.size) {
        const others = bestPerStaff((await matcher.identify(template)).scores).filter((r) => r.staffId !== sess.staffId)
        if (others[0] && others[0].score >= threshold) {
          const owner = staffName(db, others[0].staffId)
          template.fill(0)
          audit(db, user, 'fingerprint.enrol_refused', { entityType: 'staff', entityId: sess.staffId, details: { employee: sess.staffName, finger: FINGERS[sess.finger], reason: `Finger already enrolled for ${owner}` } })
          cancelEnrollment(senderId)
          return { step: 'refused', message: `This finger is already enrolled for ${owner}. Enrolment cancelled.` }
        }
      }
      for (const prev of sess.templates) {
        const score = await matcher.match(prev, template)
        if (score < sess.minAgreement) {
          template.fill(0)
          return { step: 'retry', message: `This placement does not agree well enough with the earlier ones (${Math.round(score)} < ${sess.minAgreement}). Place the same finger flat in the middle and try again.`, done: sess.templates.length, need: sess.need }
        }
        sess.agreements.push(score)
      }
      sess.templates.push(template)
      if (sess.templates.length < sess.need) return { step: 'impression', done: sess.templates.length, need: sess.need }
      sess.phase = 'test'
      return { step: 'test', done: sess.templates.length, need: sess.need, message: 'Now one test scan: place the same finger once more.' }
    }

    // Test scan: must match the new impressions at the identification threshold.
    let testScore = 0
    try {
      for (const t of sess.templates) testScore = Math.max(testScore, await matcher.match(t, template))
    } finally {
      template.fill(0)
    }
    if (testScore < threshold) {
      return { step: 'test_retry', message: `The test scan did not match (${Math.round(testScore)} < ${threshold}). Try the test scan again, or cancel and re-enrol.` }
    }
    const ref = store.put(sess.templates)
    try {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO fingerprint_enrollments (staff_id, finger, template_ref, consent_id, impressions, min_agreement, test_score, engine, dpi, enrolled_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(sess.staffId, sess.finger, ref, sess.consentId, sess.templates.length, sess.agreements.length ? Math.min(...sess.agreements) : 0, testScore, ENGINE, CAPTURE_DPI, user.id)
        audit(db, user, 'fingerprint.enrolled', {
          entityType: 'staff',
          entityId: sess.staffId,
          details: { employee: sess.staffName, finger: FINGERS[sess.finger], impressions: sess.templates.length, minAgreement: sess.agreements.length ? Math.round(Math.min(...sess.agreements)) : null, testScore: Math.round(testScore) }
        })
      })()
    } catch (err) {
      store.remove(ref) // never leave a template without its database record
      throw err
    }
    const done = { step: 'enrolled', employee: sess.staffName, finger: FINGERS[sess.finger], testScore: Math.round(testScore) }
    cancelEnrollment(senderId)
    reloadGallery(db)
    return done
  }

  /** Remove one enrolled finger: database record marked removed, template + key deleted. */
  function removeFinger(db, user, { enrollmentId, reason }) {
    const e = db
      .prepare('SELECT e.id, e.finger, e.template_ref AS ref, e.staff_id AS staffId, s.full_name AS name FROM fingerprint_enrollments e JOIN staff s ON s.id = e.staff_id WHERE e.id = ? AND e.removed_at IS NULL')
      .get(enrollmentId)
    if (!e) throw notFound('Enrolled finger not found.')
    const why = typeof reason === 'string' && reason.trim() ? reason.trim().replace(/\s+/g, ' ').slice(0, 200) : null
    db.transaction(() => {
      db.prepare('UPDATE fingerprint_enrollments SET removed_at = ?, removed_by = ?, remove_reason = ? WHERE id = ?').run(new Date(now()).toISOString(), user.id, why, e.id)
      audit(db, user, 'fingerprint.removed', { entityType: 'staff', entityId: e.staffId, details: { employee: e.name, finger: FINGERS[e.finger], reason: why } })
    })()
    store.remove(e.ref)
    reloadGallery(db)
    return true
  }

  /** Delete encrypted templates that no active enrolment refers to (e.g. left by a backup restore). */
  function removeLeftovers(db, user) {
    const keep = activeEnrollments(db).map((e) => e.ref)
    const n = store.removeUnreferenced(keep)
    if (n) audit(db, user, 'fingerprint.leftovers_removed', { details: { count: n } })
    reloadGallery(db)
    return { removed: n }
  }

  return {
    status,
    punch,
    overview,
    recordConsent,
    withdrawConsent,
    startEnrollment,
    enrollmentSample,
    cancelEnrollment,
    removeFinger,
    removeLeftovers,
    reloadGallery,
    /** Start the matcher helper and load the gallery ahead of the first scan (attendance on only). */
    async warmUp(db) {
      if (!attendanceConfig(db).enabled || !matcher.available() || !store.isAvailable()) return false
      reloadGallery(db)
      await matcher.warmUp()
      return true
    },
    /** After a backup restore or database switch: rebuild the gallery from the new database. */
    onDatabaseReplaced(db) {
      sessions.clear()
      loadedFor = null
      try {
        reloadGallery(db)
      } catch (err) {
        logger.error('[fingerprints] could not reload after database change', err.message)
      }
    },
    stop() {
      sessions.clear()
      matcher.stop()
    }
  }
}
