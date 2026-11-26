/**
 * Visualise (owner analytics). Every route needs analytics.view, which only the Super Admin holds —
 * an Admin request is refused by the router (and recorded as security.access_denied).
 *
 *   analytics:overview       KPIs, time series and all sections for a period (+ optional comparison)
 *   analytics:overviewQuiet  the same, for live refreshes after data changes (does not extend the
 *                            idle sign-out timer, so an open Visualise screen never keeps a session alive)
 *   analytics:records        the records behind a chart segment / data point (drill-down)
 *   analytics:options        choices for the filter menus
 */
import { P } from '../../security/permissions.js'
import { analyticsOverview, analyticsRecords, analyticsOptions } from '../../services/analytics.js'

export function registerAnalyticsRoutes(router) {
  const access = { access: P.ANALYTICS_VIEW }
  router.register('analytics:overview', access, (p, { db }) => analyticsOverview(db, p))
  router.register('analytics:overviewQuiet', { ...access, touch: false }, (p, { db }) => analyticsOverview(db, p))
  router.register('analytics:records', access, (p, { db }) => analyticsRecords(db, p))
  router.register('analytics:options', access, (_p, { db }) => analyticsOptions(db))
}
