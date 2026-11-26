/**
 * Backup & Restore routes — Super Admin only (backup.manage). Admins are refused by the router.
 *
 * The screen never sends a file or folder path: folders and files are chosen in Windows dialogs
 * opened here, in the main process, and backups are referred to by name + location only.
 * There is deliberately no route that deletes a backup (owner decision B5).
 */
import { P } from '../../security/permissions.js'
import { fields, bool, oneOf } from '../../lib/validate.js'
import { AppError } from '../../lib/errors.js'

const access = { access: P.BACKUP_MANAGE }

function manager(env) {
  if (!env.backups) throw new AppError('INTERNAL', 'Backups are not available.')
  return env.backups
}

export function registerBackupRoutes(router) {
  // Polled by the reminder banner: never counts as activity.
  router.register('backups:status', { ...access, touch: false }, (payload, { env }) => {
    fields(payload, [])
    return manager(env).status()
  })
  router.register('backups:list', access, (payload, { env }) => {
    fields(payload, [])
    return manager(env).list()
  })
  router.register('backups:backupNow', access, (payload, { env, user }) => {
    fields(payload, [])
    return manager(env).backupNow(user)
  })
  router.register('backups:verify', access, (payload, { env, user }) => {
    const p = fields(payload, ['id', 'location'])
    return manager(env).verify(user, { id: p.id, location: oneOf(p.location, ['local', 'external'], { label: 'Location' }) })
  })
  router.register('backups:setAuto', access, (payload, { env, user }) => {
    const p = fields(payload, ['enabled'])
    manager(env).setAuto(user, bool(p.enabled, { label: 'Automatic backups' }))
    return manager(env).status()
  })
  router.register('backups:chooseExternal', access, async (payload, { env, user, senderId }) => {
    fields(payload, [])
    const folder = await env.chooseFolder({ senderId, title: 'Choose a folder on your USB or external drive for Glamzone backups' })
    if (!folder) return { chosen: false }
    const r = await manager(env).setExternalFolder(user, folder)
    return { chosen: true, ...r }
  })
  router.register('backups:clearExternal', access, (payload, { env, user }) => {
    fields(payload, [])
    manager(env).clearExternal(user)
    return manager(env).status()
  })

  /** Check a backup before restoring: { id, location } from the list, or { fromFile: true }. */
  router.register('backups:prepareRestore', access, async (payload, { env, user, senderId }) => {
    const p = fields(payload, ['id', 'location', 'fromFile'])
    let source
    if (p.fromFile === true) {
      const filePath = await env.chooseBackupFile({ senderId, title: 'Choose a Glamzone backup to restore' })
      if (!filePath) return { chosen: false }
      source = { filePath }
    } else {
      source = { id: p.id, location: oneOf(p.location, ['local', 'external'], { label: 'Location' }) }
    }
    return { chosen: true, ...(await manager(env).prepareRestore(user, senderId, source)) }
  })
  router.register('backups:confirmRestore', access, (payload, { env, user, senderId }) => {
    const p = fields(payload, ['token', 'password', 'confirmText', 'confirmOtherInstallation'])
    return manager(env).confirmRestore(user, senderId, p)
  })
}
