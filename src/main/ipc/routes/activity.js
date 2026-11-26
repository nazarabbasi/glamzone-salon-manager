/**
 * Activity Log routes — Super Admin only (audit.view). Admins are refused by the router on
 * every one of these, whatever the screen shows.
 *
 * There is deliberately no route that edits or deletes an activity record.
 */
import { P } from '../../security/permissions.js'
import { fields } from '../../lib/validate.js'
import { AppError } from '../../lib/errors.js'
import { audit } from '../../services/audit.js'
import { activityCsv, activityMeta, filterSummary, getActivity, listActivity, verifyActivityLog, pakistanDate } from '../../services/activity.js'

const access = { access: P.AUDIT_VIEW }

export function registerActivityRoutes(router) {
  router.register('activity:meta', access, (payload, { db }) => {
    fields(payload, [])
    return activityMeta(db)
  })
  router.register('activity:list', access, (p, { db }) => listActivity(db, p))
  router.register('activity:get', access, (p, { db }) => getActivity(db, p))

  // Recompute the fingerprint chain; the check itself is recorded.
  router.register('activity:verify', access, (payload, { db, user }) => {
    fields(payload, [])
    const result = verifyActivityLog(db)
    audit(db, user, 'activity.verify', { details: { ok: result.ok, checked: result.checkedRecords, issues: result.issueCount } })
    return result
  })

  // CSV of the currently filtered records, saved where the owner chooses (local disk only).
  router.register('activity:exportCsv', access, async (payload, { db, user, env, senderId }) => {
    const p = fields(payload, ['from', 'to', 'userId', 'group', 'search'])
    const { csv, records } = activityCsv(db, p)
    if (typeof env.saveTextFile !== 'function') throw new AppError('INTERNAL', 'Saving files is not available.')
    const result = await env.saveTextFile({ senderId, defaultName: `glamzone-activity-log-${pakistanDate(new Date().toISOString())}.csv`, content: csv, title: 'Save activity log' })
    if (result.saved) {
      audit(db, user, 'activity.export', { details: { records, file: result.fileName, filters: filterSummary(p) } })
    }
    return { ...result, records }
  })
}
