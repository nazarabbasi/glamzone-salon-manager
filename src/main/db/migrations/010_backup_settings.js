/**
 * Migration 010 — Backup & Restore settings and this installation's identity.
 *
 *  - installation_id: a random identifier for this Glamzone installation. Every backup records
 *    it, so restoring a backup made on another computer can be recognised and confirmed.
 *    It is kept (not replaced) when a backup is restored.
 *  - backup_auto_enabled: automatic backups (first start each day, and on closing) — on.
 *  - backup_external: the chosen USB/external folder (none until the owner chooses one).
 *  - backup_state: last failure, last successful external backup, etc.
 *  - backup_protected_until: backups temporarily protected from automatic clean-up
 *    (a backup that was just restored is kept for 30 days).
 */
import { randomUUID } from 'node:crypto'

function up(db) {
  const put = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
  put.run('installation_id', JSON.stringify(randomUUID()))
  put.run('backup_auto_enabled', 'true')
  put.run('backup_external', 'null')
  put.run('backup_state', '{}')
  put.run('backup_protected_until', '{}')
}

export default { id: 10, name: 'backup_settings', up }
