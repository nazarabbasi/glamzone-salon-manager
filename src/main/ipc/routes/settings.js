/**
 * Owner settings (Super Admin only — settings.manage). Admin is refused by the router for
 * both reading and writing; the only setting staff screens need (barcode scanner on/off) is
 * delivered read-only through inventory:meta.
 */
import { fields } from '../../lib/validate.js'
import { validationError } from '../../lib/errors.js'
import { P } from '../../security/permissions.js'
import { OWNER_SETTINGS, ownerSettings } from '../../services/settings.js'
import { audit } from '../../services/audit.js'

export function registerSettingsRoutes(router) {
  router.register('settings:get', { access: P.SETTINGS_MANAGE }, (_p, { db }) => ownerSettings(db))

  router.register('settings:update', { access: P.SETTINGS_MANAGE }, (payload, { db, user, env }) => {
    const byField = Object.fromEntries(Object.entries(OWNER_SETTINGS).map(([key, s]) => [s.field, { key, ...s }]))
    const p = fields(payload, Object.keys(byField))
    const entries = Object.entries(p)
    if (!entries.length) throw validationError('Nothing to change.')
    db.transaction(() => {
      const before = ownerSettings(db)
      const changes = {}
      for (const [field, raw] of entries) {
        const s = byField[field]
        const value = s.parse(raw)
        if (value === undefined || (value === null && !s.allowNull)) throw validationError(`${s.label}: invalid value.`)
        if (before[field] === value) continue
        db.prepare(
          `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
        ).run(s.key, JSON.stringify(value), user.id)
        changes[field] = { from: before[field], to: value }
      }
      if (Object.keys(changes).length) audit(db, user, 'settings.update', { entityType: 'settings', details: changes })
    })()
    try {
      env.onSettingsChanged?.() // reception mode follows the attendance settings immediately
    } catch (err) {
      console.error('[settings] could not apply reception mode', err) // never fail a saved setting because of the window/tray
    }
    return ownerSettings(db)
  })
}
