/**
 * Simple in-memory attempt limiter (per app run).
 * Used for owner recovery-key attempts, which must not share the login lockout:
 * an owner who is locked out of normal login still needs to be able to recover.
 */
export function createAttemptLimiter({ max = 5, blockMs = 15 * 60_000, now = Date.now } = {}) {
  let failures = 0
  let blockedUntil = 0
  return {
    /** @returns {number} minutes remaining if blocked, else 0 */
    blockedMinutes() {
      const left = blockedUntil - now()
      return left > 0 ? Math.ceil(left / 60_000) : 0
    },
    fail() {
      failures += 1
      if (failures >= max) {
        blockedUntil = now() + blockMs
        failures = 0
      }
    },
    reset() {
      failures = 0
      blockedUntil = 0
    }
  }
}
