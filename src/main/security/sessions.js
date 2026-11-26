/**
 * In-memory session store, owned by the main process.
 *
 * A session is bound to the window (webContents id) that logged in. The UI never
 * receives a token, so there is nothing to steal, replay or forge from the renderer.
 * Sessions disappear when the app closes, when the window is destroyed, on logout,
 * after an idle timeout, or when an admin deactivates the account / resets its password.
 *
 * The idle timeout is read through `getIdleTimeoutMs()` on every check, so a new value
 * set by the owner applies immediately to everyone already signed in.
 */
import { randomUUID } from 'node:crypto'

export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000

/**
 * @param {{ idleTimeoutMs?: number, getIdleTimeoutMs?: () => number, now?: () => number }} [opts]
 */
export function createSessionStore({ idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS, getIdleTimeoutMs, now = Date.now } = {}) {
  /** @type {Map<number, { id: string, userId: number, createdAt: number, lastSeen: number }>} */
  const sessions = new Map()
  const timeout = () => {
    const ms = getIdleTimeoutMs ? getIdleTimeoutMs() : idleTimeoutMs
    return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_IDLE_TIMEOUT_MS
  }

  return {
    create(senderId, userId) {
      const s = { id: randomUUID(), userId, createdAt: now(), lastSeen: now() }
      sessions.set(senderId, s)
      return s
    },

    /**
     * @param {number} senderId
     * @param {{ touch?: boolean }} [opts]  touch=false for background checks that must not extend the session
     * @returns {{ session: object|null, expired: boolean, expiredUserId?: number }}
     */
    get(senderId, { touch = true } = {}) {
      const s = sessions.get(senderId)
      if (!s) return { session: null, expired: false }
      if (now() - s.lastSeen > timeout()) {
        sessions.delete(senderId)
        return { session: null, expired: true, expiredUserId: s.userId }
      }
      if (touch) s.lastSeen = now()
      return { session: s, expired: false }
    },

    /** Time left before this session would expire (never extends it). */
    status(senderId) {
      const s = sessions.get(senderId)
      const timeoutMs = timeout()
      if (!s) return { signedIn: false, timeoutMs }
      return { signedIn: true, timeoutMs, remainingMs: Math.max(timeoutMs - (now() - s.lastSeen), 0) }
    },

    destroy(senderId) {
      sessions.delete(senderId)
    },

    /** Sign everyone out (e.g. a backup was restored: accounts may have changed). */
    clear() {
      sessions.clear()
    },

    /** Sign a user out everywhere (e.g. account deactivated or password reset). */
    destroyUser(userId) {
      for (const [key, s] of sessions) if (s.userId === userId) sessions.delete(key)
    },

    get size() {
      return sessions.size
    }
  }
}
