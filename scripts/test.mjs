/**
 * Runs the test suite with Node's built-in test runner *inside Electron's Node.js*.
 * Why: better-sqlite3 is compiled for Electron's ABI, so it cannot load in the system Node.
 * ELECTRON_RUN_AS_NODE=1 makes the Electron binary behave like plain Node.js.
 *
 * Temporary test databases are created in the development workspace, not in the Windows temp
 * folder on C: — by default <workspace>\TestData\tmp (e.g. E:\Glamzone\TestData\tmp), or
 * GLAMZONE_TEST_TMP. After the run, any test folders a crashed test left behind are removed from
 * that folder (and only from that folder).
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron') // resolves to electron.exe path when required from Node

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const testTmp = resolve(process.env.GLAMZONE_TEST_TMP || join(projectRoot, '..', 'TestData', 'tmp'))
mkdirSync(testTmp, { recursive: true })

const files = readdirSync(join(projectRoot, 'tests'))
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => join('tests', f))

// Source files use ES module syntax without "type": "module" (the sandboxed preload must
// stay CommonJS), so Node prints a harmless detection warning; hide it.
const child = spawn(electronPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--test', ...files], {
  stdio: 'inherit',
  cwd: projectRoot,
  // os.tmpdir() reads TEMP/TMP on Windows (TMPDIR elsewhere).
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TEMP: testTmp, TMP: testTmp, TMPDIR: testTmp }
})
child.on('exit', (code) => {
  let swept = 0
  for (const name of readdirSync(testTmp)) {
    if (!/^glamzone-/.test(name)) continue
    try {
      rmSync(join(testTmp, name), { recursive: true, force: true })
      swept++
    } catch {
      /* still in use: left for the next run */
    }
  }
  if (swept) console.log(`[test] removed ${swept} leftover test folder(s) from ${testTmp}`)
  process.exit(code ?? 1)
})
