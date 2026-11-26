/**
 * One set of payment-status labels and colours for the whole app (design system: status labels).
 * Paid = green · Partially paid = amber · Unpaid = red · Cancelled = grey.
 */
export const PAYMENT_STATUS = {
  paid: ['Paid', 'badge-success'],
  partial: ['Partially paid', 'badge-warning'],
  unpaid: ['Unpaid', 'badge-danger'],
  cancelled: ['Cancelled', 'badge-neutral']
}
export const PAYMENT_LABEL = Object.fromEntries(Object.entries(PAYMENT_STATUS).map(([k, [l]]) => [k, l]))
