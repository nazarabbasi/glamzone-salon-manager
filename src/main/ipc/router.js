/**
 * Request router — the security gate for every call from the UI.
 *
 * For each request it:
 *   1. finds the route (unknown channels are rejected)
 *   2. resolves the caller's session from the window that sent it (no client tokens)
 *   3. reloads the user from the database (deactivation/role changes apply instantly)
 *   4. blocks everything except password change while a password reset is pending
 *   5. checks the route's declared permission against the user's role
 *   6. runs the handler and wraps the result in { ok, data } / { ok: false, error }
 *
 * This module has no Electron dependency, so tests exercise exactly the same code path
 * the real app uses.
 */
import { AppError, forbidden } from '../lib/errors.js'
import { hasPermission, isKnownPermission } from '../security/permissions.js'
import { audit } from '../services/audit.js'
import { filterResponse } from '../security/customerPrivacy.js'
import { getUserById } from '../services/auth.js'
import { createAttemptLimiter } from '../security/limiter.js'

/** Access levels a route can declare (in addition to a specific permission string). */
export const PUBLIC = 'public' // no login needed (login, first-run setup, status)
export const AUTHENTICATED = 'authenticated' // any signed-in user (logout, own password)

/**
 * @param {{ db: import('better-sqlite3').Database, sessions: ReturnType<import('../security/sessions.js').createSessionStore>, env?: object, logger?: Console }} deps
 */
export function createRouter({ db: initialDb, sessions, env = {}, logger = console }) {
  const limits = { recovery: createAttemptLimiter(), cnicReveal: createAttemptLimiter(), cnicUnlock: createAttemptLimiter() }
  // The open database. Replaced only by a backup restore (setDatabase), during maintenance.
  let db = initialDb
  // While set (a backup is being restored), every request is refused with this message.
  let maintenance = null
  /** @type {Map<string, { handler: Function, access: string, touch: boolean, duringPasswordChange: boolean }>} */
  const routes = new Map()

  /**
   * @param {string} channel
   * @param {{ access: string, touch?: boolean, duringPasswordChange?: boolean }} options
   *   access: PUBLIC | AUTHENTICATED | a permission from permissions.js (REQUIRED — no default)
   *   touch:  false for background polling that must not extend the idle timeout
   *   duringPasswordChange: allowed while the user is being forced to change their password
   * @param {(payload: any, ctx: RouteContext) => any} handler
   */
  function register(channel, options, handler) {
    if (routes.has(channel)) throw new Error(`Route registered twice: ${channel}`)
    const { access, touch = true, duringPasswordChange = false } = options ?? {}
    if (access !== PUBLIC && access !== AUTHENTICATED && !isKnownPermission(access)) {
      throw new Error(`Route ${channel} must declare a valid access level (got ${access})`)
    }
    routes.set(channel, { handler, access, touch, duringPasswordChange })
  }

  /** Resolve the signed-in user for this sender, or null. */
  function resolveUser(senderId, touch) {
    const { session, expired, expiredUserId } = sessions.get(senderId, { touch })
    if (expired && expiredUserId) {
      // Record automatic sign-outs after inactivity (once: the session is gone after this).
      try {
        const u = getUserById(db, expiredUserId)
        if (u) audit(db, u, 'auth.session_expired', { entityType: 'user', entityId: u.id })
      } catch {
        /* never block the request on audit */
      }
    }
    if (!session) return { user: null, expired }
    const user = getUserById(db, session.userId)
    if (!user || user.is_active !== 1) {
      sessions.destroy(senderId)
      return { user: null, expired: false, disabled: true }
    }
    return { user, session }
  }

  /**
   * @returns {Promise<{ ok: true, data: any } | { ok: false, error: { code: string, message: string } }>}
   */
  async function dispatch(senderId, channel, payload) {
    let errUser = null // who is asking, for filtering error details
    try {
      const route = routes.get(channel)
      if (!route) throw new AppError('NOT_FOUND', 'Unknown request.')
      if (maintenance) throw new AppError('MAINTENANCE', maintenance)

      const { user, session, expired, disabled } = resolveUser(senderId, route.touch)
      errUser = user ?? null

      if (route.access !== PUBLIC) {
        if (!user) {
          if (disabled) throw new AppError('UNAUTHENTICATED', 'Your account has been disabled.')
          throw new AppError('UNAUTHENTICATED', expired ? 'Your session expired. Please sign in again.' : 'Please sign in.')
        }
        if (user.must_change_password === 1 && !route.duringPasswordChange) {
          throw new AppError('PASSWORD_CHANGE_REQUIRED', 'You must change your password before continuing.')
        }
        if (route.access !== AUTHENTICATED && !hasPermission(user.role, route.access)) {
          // Record the attempt: in normal use the UI never offers these actions,
          // so a denial suggests tampering or a bug.
          try {
            audit(db, user, 'security.access_denied', { details: { channel, permission: route.access } })
          } catch {
            /* never let audit failure mask the denial */
          }
          throw forbidden()
        }
      }

      /** @typedef {{ db: any, user: object|null, session: object|null, senderId: number, sessions: any, env: object }} RouteContext */
      const ctx = { db, user, session: session ?? null, senderId, sessions, env, limits }
      const raw = await route.handler(payload, ctx)
      // Customer phone numbers leave the main process only for accounts allowed to see them.
      const data = filterResponse(channel, user, raw)
      return { ok: true, data: data === undefined ? null : data }
    } catch (err) {
      if (err instanceof AppError) {
        const error = { code: err.code, message: err.message }
        // Error details (e.g. the matches of a DUPLICATE refusal) are filtered like any response.
        if (err.details !== undefined) error.details = filterResponse(channel, errUser, err.details)
        return { ok: false, error }
      }
      if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return { ok: false, error: { code: 'CONFLICT', message: 'A record with these details already exists.' } }
      }
      logger.error(`[ipc:${channel}]`, err)
      return { ok: false, error: { code: 'INTERNAL', message: 'An unexpected error occurred.' } }
    }
  }

  return {
    register,
    dispatch,
    channels: () => [...routes.keys()],
    /** Switch to another open database (after a backup restore). */
    setDatabase(next) {
      db = next
    },
    getDatabase: () => db,
    /** Refuse every request with the given message until called again with null. */
    setMaintenance(message) {
      maintenance = message || null
    },
    /** Route metadata for tests/diagnostics. */
    describe: () => [...routes].map(([channel, r]) => ({ channel, access: r.access }))
  }
}
