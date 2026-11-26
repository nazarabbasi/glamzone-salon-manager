/**
 * Normalisation used for searching and duplicate detection.
 * The original text is always stored as typed; these keys are stored alongside it.
 */

/**
 * Phone number -> comparable key (Pakistani numbers reduced to the 10-digit national form).
 *   "0300-1234567", "+92 300 1234567", "923001234567", "0092 300 1234567"  ->  "3001234567"
 * Other numbers keep all their digits.
 * @returns {string|null}
 */
export function phoneKey(phone) {
  if (phone === null || phone === undefined) return null
  let d = String(phone).replace(/\D/g, '')
  if (!d) return null
  if (d.startsWith('0092')) d = d.slice(4)
  else if (d.startsWith('92') && d.length === 12) d = d.slice(2)
  else if (d.startsWith('0') && d.length === 11) d = d.slice(1)
  return d
}

/**
 * Digit patterns to search for when the user types (part of) a phone number.
 * Partial input like "+92300123" or "0300 123" must match a stored "3001234567",
 * so the country/trunk prefix is also tried without its prefix.
 * @returns {string[]} unique patterns of 3+ digits (empty if the query has too few digits)
 */
export function phoneSearchVariants(query) {
  const d = String(query ?? '').replace(/\D/g, '')
  if (d.length < 3) return []
  const out = new Set([d])
  if (d.startsWith('0092')) out.add(d.slice(4))
  else if (d.startsWith('92')) out.add(d.slice(2))
  else if (d.startsWith('0')) out.add(d.slice(1))
  return [...out].filter((v) => v.length >= 3)
}

/** Name -> lowercase, accents removed, punctuation to spaces, single-spaced. */
export function nameKey(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Same words in any order ("khan ayesha" == "ayesha khan"). */
export const sortedTokens = (key) => key.split(' ').filter(Boolean).sort().join(' ')

/** Levenshtein edit distance, with an early exit above `max`. */
export function editDistance(a, b, max = Infinity) {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      rowMin = Math.min(rowMin, cur[j])
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

/** Escape a user search term for use inside a LIKE pattern (with ESCAPE '\\'). */
export const escapeLike = (s) => String(s).replace(/[\\%_]/g, (c) => '\\' + c)
