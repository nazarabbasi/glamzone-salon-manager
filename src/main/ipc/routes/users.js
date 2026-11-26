/** Admin account management — every route requires users.manage (Super Admin only). */
import { P } from '../../security/permissions.js'
import {
  listUsers,
  createAdmin,
  updateAdmin,
  setAdminActive,
  resetAdminPassword,
  unlockAdmin,
  listStaffOptions
} from '../../services/users.js'

export function registerUserRoutes(router) {
  const opts = { access: P.USERS_MANAGE }

  router.register('users:list', opts, (_p, { db }) => listUsers(db))
  router.register('users:create', opts, (p, { db, user }) => createAdmin(db, user, p))
  router.register('users:update', opts, (p, { db, user }) => updateAdmin(db, user, p))

  router.register('users:setActive', opts, (p, { db, user, sessions }) => {
    const { account, signOut } = setAdminActive(db, user, p)
    if (signOut) sessions.destroyUser(account.id) // takes effect immediately
    return account
  })

  router.register('users:resetPassword', opts, async (p, { db, user, sessions }) => {
    const account = await resetAdminPassword(db, user, p)
    sessions.destroyUser(account.id)
    return account
  })

  router.register('users:unlock', opts, (p, { db, user }) => unlockAdmin(db, user, p))
  router.register('users:staffOptions', opts, (_p, { db }) => listStaffOptions(db))
}
