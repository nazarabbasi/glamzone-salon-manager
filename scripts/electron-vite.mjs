/**
 * Thin wrapper around the electron-vite CLI.
 *
 * Why: VS Code (itself an Electron app) sets ELECTRON_RUN_AS_NODE=1 for processes it
 * spawns. When that variable is present, Electron behaves like plain Node.js and no
 * window opens. We remove it so `npm run dev` works from any terminal.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

// Resolve the CLI file directly (the package "exports" map does not expose bin/).
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = resolve(root, 'node_modules/electron-vite/bin/electron-vite.js')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit', env })
child.on('exit', (code) => process.exit(code ?? 0))
