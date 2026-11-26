/**
 * Employee profiles, job roles, service assignments and CNIC routes.
 *
 *  - staff:list is the only route an Admin can use: active employees' names, job roles and the
 *    services each performs (for the visit forms). Nothing about CNICs — not even "missing" (C6).
 *  - Everything else needs staff.manage (Super Admin only), checked by the router.
 *  - The full CNIC is returned only by staff:revealCnic, after the Super Admin's password; a
 *    recorded CNIC is changed only by staff:correctCnic, also after the password.
 */
import { P, hasPermission } from '../../security/permissions.js'
import { fields, id as validId, oneOf } from '../../lib/validate.js'
import { AppError } from '../../lib/errors.js'
import { verifyPassword } from '../../security/password.js'
import {
  listStaff,
  getStaff,
  createStaff,
  updateStaff,
  setStaffActive,
  revealStaffCnic,
  cnicOverview,
  unlockCnic,
  unlockCnicFromBackup,
  correctStaffCnic,
  listJobRoles,
  createJobRole,
  updateJobRole
} from '../../services/staff.js'

const manage = { access: P.STAFF_MANAGE }

function keyring(env) {
  if (!env.cnicKeys) throw new AppError('INTERNAL', 'CNIC storage is not available.')
  return env.cnicKeys
}

export function registerStaffRoutes(router) {
  // Everyone who registers visits needs the active employees and the services they perform.
  router.register('staff:list', { access: P.STAFF_VIEW }, (payload, { db, user, env }) => {
    const p = fields(payload, ['includeInactive'])
    const full = hasPermission(user.role, P.STAFF_MANAGE)
    return listStaff(db, { full, includeInactive: full && p.includeInactive === true, cnicKeys: full ? env.cnicKeys : null })
  })

  router.register('staff:get', manage, (payload, { db, env }) => {
    const p = fields(payload, ['id'])
    return getStaff(db, validId(p.id, { label: 'Employee' }), { cnicKeys: env.cnicKeys })
  })
  router.register('staff:create', manage, (p, { db, user, env }) => createStaff(db, user, p, { cnicKeys: keyring(env) }))
  router.register('staff:update', manage, (p, { db, user, env }) => updateStaff(db, user, p, { cnicKeys: keyring(env) }))
  router.register('staff:setActive', manage, (p, { db, user, sessions, env }) => {
    const { staff, signOutUserId } = setStaffActive(db, user, p, { cnicKeys: env.cnicKeys })
    if (signOutUserId) sessions.destroyUser(signOutUserId) // the disabled login stops working now
    return staff
  })

  // CNIC
  router.register('staff:revealCnic', manage, (p, { db, user, env, limits }) =>
    revealStaffCnic(db, user, p, { cnicKeys: keyring(env), limiter: limits.cnicReveal, verifyPassword })
  )
  router.register('staff:cnicStatus', { ...manage, touch: false }, (payload, { db, env }) => {
    fields(payload, [])
    return cnicOverview(db, keyring(env))
  })
  router.register('staff:unlockCnic', manage, (p, { db, user, env, limits }) =>
    unlockCnic(db, user, p, { cnicKeys: keyring(env), limiter: limits.cnicUnlock })
  )
  // Correct a wrongly entered CNIC: password required; shares the Show CNIC attempt limit.
  router.register('staff:correctCnic', manage, (p, { db, user, env, limits }) =>
    correctStaffCnic(db, user, p, { cnicKeys: keyring(env), limiter: limits.cnicReveal, verifyPassword })
  )
  // Unlock with a newer backup (sealed with a recovery key the owner still has). The backup is
  // picked from the backup list or a Windows dialog opened here — never a path from the screen.
  router.register('staff:unlockCnicFromBackup', manage, (p, { db, user, env, limits, senderId }) =>
    unlockCnicFromBackup(db, user, p, {
      cnicKeys: keyring(env),
      limiter: limits.cnicUnlock,
      readBackupKeyRecord: async ({ id, location, fromFile }) => {
        if (!env.backups) throw new AppError('INTERNAL', 'Backups are not available.')
        if (fromFile) {
          const filePath = await env.chooseBackupFile({ senderId, title: 'Choose a newer Glamzone backup to unlock CNICs' })
          return filePath ? env.backups.readCnicKeyRecord({ filePath }) : null
        }
        return env.backups.readCnicKeyRecord({ id, location: oneOf(location, ['local', 'external'], { label: 'Location' }) })
      }
    })
  )

  // Job roles
  router.register('jobRoles:list', manage, (payload, { db }) => {
    const p = fields(payload, ['includeInactive'])
    return listJobRoles(db, { includeInactive: p.includeInactive !== false })
  })
  router.register('jobRoles:create', manage, (p, { db, user }) => createJobRole(db, user, p))
  router.register('jobRoles:update', manage, (p, { db, user }) => updateJobRole(db, user, p))
}
