/**
 * Final testing phase (Nov 2026): gaps found while reviewing the suite.
 *
 *  - Every route except the public sign-in / setup / reset ones refuses a window that is not signed in.
 *  - Upgrading from EVERY earlier schema version gives exactly the schema of a fresh installation,
 *    passes SQLite's integrity and foreign-key checks, and keeps the data.
 *  - Unexpected shutdown: a process killed in the middle of writing leaves a database that opens,
 *    passes the integrity check and contains only whole transactions.
 *  - The Gmail App Password never reaches the database, a backup or the installer file list.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { createTestApp, createTestDb, ok, setupOwnerCall, TEST_SENDER } from './helpers.mjs'
import { PUBLIC } from '../src/main/ipc/router.js'
import { MIGRATIONS } from '../src/main/db/migrations/index.js'
import { openDatabase, closeDatabase } from '../src/main/db/database.js'

const OWNER = 1
const STRANGER = 7
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('every non-public route refuses a window that is not signed in, and changes nothing', async () => {
  const app = await createTestApp()
  try {
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    const routes = app.router.describe().filter((r) => r.access !== PUBLIC)
    assert.ok(routes.length > 120, `routes: ${routes.length}`)
    const tables = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('audit_log', 'audit_chain')").all().map((r) => r.name)
    const snapshot = () => tables.map((t) => `${t}:${app.db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n}`).join(',')
    const before = snapshot()
    for (const { channel } of routes) {
      const r = await app.call(STRANGER, channel, { id: 1, from: '2026-11-01', to: '2026-11-22' })
      assert.equal(r.ok, false, channel)
      assert.equal(r.error.code, 'UNAUTHENTICATED', channel)
    }
    assert.equal(snapshot(), before, 'no table changed')
    const publicRoutes = app.router.describe().filter((r) => r.access === PUBLIC).map((r) => r.channel).sort()
    // The only public routes: setup, sign-in, recovery, the email reset (each rate-limited elsewhere),
    // the attendance kiosk and the lock-screen barcode lookup (no prices; owner switch).
    for (const ch of publicRoutes) assert.match(ch, /^(auth|app|attendance|scan):/, ch)
    // After setup, nobody can replace the sending email account from the sign-in screen.
    const takeover = await app.call(STRANGER, 'auth:setupMailAccount', { address: 'attacker@gmail.com', appPassword: 'abcdefghijklmnop' })
    assert.equal(takeover.error?.code, 'CONFLICT')
    // Lock-screen scanner: refused while the owner has it switched off; never any prices.
    assert.equal((await app.call(STRANGER, 'scan:identify', { code: '123' })).error?.code, 'FORBIDDEN')
  } finally {
    app.cleanup()
  }
})

/** The schema as SQLite stores it (tables, indexes, triggers, views), normalised. */
const schemaOf = (db) =>
  db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all()
    .map((r) => ({ ...r, sql: (r.sql ?? '').replace(/\s+/g, ' ').trim() }))

test('upgrading from every earlier schema version gives the fresh schema and passes the integrity checks', async () => {
  const fresh = await createTestDb()
  const want = schemaOf(fresh.db)
  const latest = fresh.db.pragma('user_version', { simple: true })
  fresh.cleanup()
  assert.equal(latest, MIGRATIONS.length)
  for (let v = 1; v < MIGRATIONS.length; v++) {
    const t = await createTestDb({
      legacy: {
        upTo: v,
        // A customer exists from the first version on; it must survive every upgrade.
        seed: (db) => db.prepare("INSERT INTO customers (full_name) VALUES ('Legacy Customer')").run()
      }
    })
    try {
      assert.equal(t.db.pragma('user_version', { simple: true }), latest, `from v${v}`)
      assert.equal(t.db.pragma('integrity_check', { simple: true }), 'ok', `integrity from v${v}`)
      assert.deepEqual(t.db.pragma('foreign_key_check'), [], `foreign keys from v${v}`)
      assert.deepEqual(schemaOf(t.db), want, `schema from v${v} equals a fresh installation`)
      assert.equal(t.db.prepare("SELECT COUNT(*) n FROM customers WHERE full_name = 'Legacy Customer'").get().n, 1, `data kept from v${v}`)
      assert.ok(t.backupFile, `a pre-upgrade backup was taken from v${v}`)
    } finally {
      t.cleanup()
    }
  }
})

test('unexpected shutdown during writes: the database opens, is intact and holds only whole transactions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'glamzone-crash-'))
  try {
    const file = join(dir, 'glamzone.db')
    const first = await openDatabase(file)
    closeDatabase(first.db)
    // A separate process writes customers in transactions of 25 and is killed without warning
    // (the same as the power going off or Windows ending the process).
    const script = join(dir, 'writer.mjs')
    writeFileSync(
      script,
      `import { openDatabase } from ${JSON.stringify('file:///' + join(ROOT, 'src/main/db/database.js').replace(/\\/g, '/'))}
       const { db } = await openDatabase(${JSON.stringify(file)})
       const ins = db.prepare('INSERT INTO customers (full_name, notes) VALUES (?, ?)')
       let batch = 0
       for (;;) {
         db.transaction(() => { for (let i = 0; i < 25; i++) ins.run('Crash ' + batch + '-' + i, 'x'.repeat(2000)) })()
         if (++batch === 3) process.stdout.write('writing\\n')
       }`
    )
    const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise((res, rej) => {
      child.stdout.on('data', () => setTimeout(res, 400))
      child.on('exit', (c) => rej(new Error(`writer exited early (${c})`)))
    })
    child.kill('SIGKILL')
    await new Promise((res) => child.once('exit', res))
    assert.ok(existsSync(file + '-wal'), 'the write-ahead log was in use when the process died')

    const again = await openDatabase(file)
    try {
      assert.equal(again.db.pragma('integrity_check', { simple: true }), 'ok')
      const n = again.db.prepare("SELECT COUNT(*) n FROM customers WHERE full_name LIKE 'Crash %'").get().n
      assert.ok(n >= 75, `committed rows survive (${n})`)
      assert.equal(n % 25, 0, `only whole transactions (${n} rows)`)
    } finally {
      closeDatabase(again.db)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Gmail App Password is never in the database, a backup or the installer', async () => {
  const app = await createTestApp()
  try {
    ok(await setupOwnerCall(app, OWNER, { username: 'owner', displayName: 'Owner', password: 'Glamzone2026' }))
    const secret = TEST_SENDER.appPassword.replace(/\s+/g, '')
    const r = ok(await app.call(OWNER, 'backups:backupNow', {}))
    const backupDir = join(app.dir, 'backups')
    for (const f of readdirSync(backupDir)) {
      const bytes = readFileSync(join(backupDir, f))
      assert.ok(!bytes.includes(secret) && !bytes.includes(TEST_SENDER.appPassword), `${f} contains the App Password`)
      assert.ok(!/mail-settings/.test(f), 'mail settings are not backed up')
    }
    assert.ok(r.file)
    // The settings file itself holds only a Windows-protected blob.
    const stored = readFileSync(join(app.dir, 'mail-settings.json'), 'utf8')
    assert.ok(!stored.includes(secret))
    // Nothing the owner can read through the app returns it.
    const status = ok(await app.call(OWNER, 'auth:mailStatus'))
    assert.ok(!JSON.stringify(status).includes(secret))
  } finally {
    app.cleanup()
  }
  // The installer packs only the built app and five logo files: no settings, keys, databases or .env.
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  for (const f of pkg.build.files) assert.match(f, /^(out\/\*\*\/\*|resources\/branding\/[\w.-]+\.(png|ico))$/, f)
  for (const x of pkg.build.extraResources) assert.ok(!/mail|secret|\.env|key|\.db/i.test(JSON.stringify(x)), JSON.stringify(x))
  // And no source file carries an SMTP credential.
  const offenders = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(js|jsx|mjs|json|html)$/.test(e.name) && /(appPassword|pass)\s*[:=]\s*['"][a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}['"]/i.test(readFileSync(p, 'utf8'))) offenders.push(p)
    }
  }
  walk(join(ROOT, 'src'))
  assert.deepEqual(offenders, [])
})

test('Database file opened by the app uses crash-safe settings', async () => {
  const t = await createTestDb()
  try {
    assert.equal(t.db.pragma('journal_mode', { simple: true }), 'wal')
    assert.equal(t.db.pragma('synchronous', { simple: true }), 2, 'FULL: a committed transaction survives a power cut')
    assert.equal(t.db.pragma('foreign_keys', { simple: true }), 1)
    const raw = new Database(t.file, { readonly: true })
    assert.equal(raw.pragma('quick_check', { simple: true }), 'ok')
    raw.close()
  } finally {
    t.cleanup()
  }
})
