/** System information routes. */
import { PUBLIC } from '../router.js'
import { hasPermission, P } from '../../security/permissions.js'

export function registerSystemRoutes(router) {
  // Public so the login screen can show the version. Database location is Super Admin only.
  router.register('app:getInfo', { access: PUBLIC, touch: false }, (_payload, { user, env }) => {
    const info = env.getAppInfo?.() ?? {}
    const { database, ...rest } = info
    if (user && hasPermission(user.role, P.SYSTEM_DETAILS)) return { ...rest, database }
    return { ...rest, database: database ? { schemaVersion: database.schemaVersion } : null }
  })
}
