/**
 * Live updates: after a request that CHANGES records succeeds, the main process tells the app's
 * windows which kinds of data changed ("payments", "visits", …). Screens such as Visualise refresh
 * themselves from that signal instead of polling the database.
 *
 * Only domain names are sent — never records or amounts — so the signal is safe for every window,
 * including an Admin's.
 */
const RULES = [
  // [channel pattern, domains]
  [/^checkout:collect$/, ['payments', 'bills']],
  [/^payments:(void|correct)$/, ['payments', 'bills']],
  [/^discounts:apply$/, ['bills']],
  [/^visits:(create|cancel|correct)$/, ['visits', 'bills', 'stock']],
  [/^sales:(create|void)$/, ['bills', 'stock']],
  [/^customers:(create|update|delete)$/, ['customers']],
  [/^stock:(receive|adjust|use|setReceiptCosts)$/, ['stock']],
  [/^inventory:(createProduct|updateProduct|deleteProduct|createCategory|updateCategory)$/, ['stock']],
  [/^catalog:(create|update)/, ['services']],
  [/^attendance:(punch|correct|addSchedule)$/, ['attendance']],
  [/^staff:(create|update|setActive)$/, ['staff']],
  [/^expenses:(create|update|delete)/, ['expenses']],
  [/^settings:update$/, ['settings']],
  [/^backups:confirmRestore$/, ['all']]
]

/** @returns {string[]} the kinds of data a successful request on `channel` may have changed */
export function changedDomains(channel) {
  for (const [re, domains] of RULES) if (re.test(channel)) return domains
  return []
}
