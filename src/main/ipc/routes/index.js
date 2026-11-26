/** Registers every route module. New feature modules are added here. */
import { registerSystemRoutes } from './system.js'
import { registerAuthRoutes } from './auth.js'
import { registerUserRoutes } from './users.js'
import { registerOperationsRoutes } from './operations.js'
import { registerInventoryRoutes } from './inventory.js'
import { registerFinanceRoutes } from './finance.js'
import { registerSettingsRoutes } from './settings.js'
import { registerReceiptRoutes } from './receipts.js'
import { registerActivityRoutes } from './activity.js'
import { registerBackupRoutes } from './backups.js'
import { registerStaffRoutes } from './staff.js'
import { registerAttendanceRoutes } from './attendance.js'
import { registerAnalyticsRoutes } from './analytics.js'

export function registerAllRoutes(router) {
  registerSystemRoutes(router)
  registerAuthRoutes(router)
  registerUserRoutes(router)
  registerOperationsRoutes(router)
  registerInventoryRoutes(router)
  registerFinanceRoutes(router)
  registerSettingsRoutes(router)
  registerReceiptRoutes(router)
  registerActivityRoutes(router)
  registerBackupRoutes(router)
  registerStaffRoutes(router)
  registerAttendanceRoutes(router)
  registerAnalyticsRoutes(router)
}
