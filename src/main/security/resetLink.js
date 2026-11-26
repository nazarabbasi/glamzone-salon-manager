/**
 * glamzone://reset?token=<one-time token> — the link in a password-reset email.
 * The token is 43 URL-safe characters (256 random bits). Only this exact shape is accepted and returned
 * unchanged (it is case-sensitive); anything else is ignored. Windows may add a slash after "reset" or at
 * the end; both are tolerated.
 *
 * The older form glamzone://reset?code=XXXXX-XXXXX (emails sent before migration 014) is still read so a
 * link from such an email fills in its code; those codes expire within 20 minutes anyway.
 */
const TOKEN_LINK = /^glamzone:\/\/reset\/?\?token=([A-Za-z0-9_-]{43})\/?$/
const LEGACY_LINK = /^glamzone:\/\/reset\/?\?code=([A-Za-z0-9]{5}-?[A-Za-z0-9]{5})\/?$/i

/** @param {string[]} argv command line of a (second) Glamzone start @returns {string|null} */
export function resetCodeFromArgs(argv) {
  for (const arg of argv ?? []) {
    const a = String(arg).trim()
    const t = TOKEN_LINK.exec(a)
    if (t) return t[1]
    const m = LEGACY_LINK.exec(a)
    if (m) return m[1].toUpperCase()
  }
  return null
}

export const isResetToken = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s)
