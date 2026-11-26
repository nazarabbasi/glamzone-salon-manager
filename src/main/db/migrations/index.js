/**
 * Ordered list of all schema migrations.
 *
 * Rules:
 *  - Never edit a migration that has shipped; add a new one instead.
 *  - IDs must be consecutive integers starting at 1.
 */
import m001 from './001_initial_schema.js'
import m002 from './002_accounts_and_customers.js'
import m003 from './003_visit_corrections.js'
import m004 from './004_inventory.js'
import m005 from './005_finance.js'
import m006 from './006_container_inventory.js'
import m007 from './007_visit_products.js'
import m008 from './008_owner_settings.js'
import m009 from './009_activity_log_chain.js'
import m010 from './010_backup_settings.js'
import m011 from './011_staff_profiles_cnic.js'
import m012 from './012_fingerprint_attendance.js'
import m013 from './013_owner_email_recovery.js'
import m014 from './014_discount_permission_reset_codes.js'
import m015 from './015_employee_discount_limit.js'

export const MIGRATIONS = [m001, m002, m003, m004, m005, m006, m007, m008, m009, m010, m011, m012, m013, m014, m015]
