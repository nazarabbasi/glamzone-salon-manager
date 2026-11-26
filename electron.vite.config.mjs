import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

/**
 * Build configuration for the three Electron processes:
 *  - main:     Node.js side (database, security, business logic)
 *  - preload:  the narrow, audited bridge between main and the UI
 *  - renderer: the React UI (runs like a sandboxed web page, no Node access)
 */
export default defineConfig({
  main: {
    // Keep node_modules (e.g. the native better-sqlite3 binary) external instead of bundling them.
    build: { externalizeDeps: true }
  },
  preload: {
    build: { externalizeDeps: true }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: {
      // '@brand' = resources/branding: the original Glamzone artwork, one copy for the whole app.
      alias: { '@': resolve('src/renderer/src'), '@brand': resolve('resources/branding') }
    },
    build: {
      minify: true,
      rollupOptions: { input: resolve('src/renderer/index.html') }
    },
    plugins: [react(), productionCsp(), hidFingerprintScripts()]
  }
})

/**
 * HID's fingerprint libraries (@digitalpersona/websdk + @digitalpersona/fingerprint, MIT) are classic
 * browser scripts that define globals (WebSdk, Fingerprint) and must be loaded with <script> tags —
 * they cannot be bundled as ES modules. Serve them unchanged from node_modules in development and
 * copy them unchanged into the build as renderer/vendor/*.js.
 */
const HID_SCRIPTS = {
  'vendor/websdk.client.ui.js': 'node_modules/@digitalpersona/websdk/dist/websdk.client.ui.js',
  'vendor/fingerprint.sdk.js': 'node_modules/@digitalpersona/fingerprint/dist/fingerprint.sdk.js'
}
function hidFingerprintScripts() {
  return {
    name: 'glamzone-hid-fingerprint-scripts',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const key = (req.url || '').split('?')[0].replace(/^\//, '')
        if (!HID_SCRIPTS[key]) return next()
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        res.end(readFileSync(resolve(HID_SCRIPTS[key])))
      })
    },
    generateBundle() {
      for (const [fileName, src] of Object.entries(HID_SCRIPTS)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(resolve(src)) })
      }
    }
  }
}

/**
 * Inject a strict Content-Security-Policy into the production HTML.
 * The app loads nothing from the internet: only its own bundled files.
 * (Skipped in dev because Vite's hot-reload needs inline scripts and a websocket.)
 */
function productionCsp() {
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    // The fingerprint reader is reached through HID's local DigitalPersona Agent on this computer only
    // (127.0.0.1, port 52181 then a port it assigns). Nothing on the internet is allowed.
    "connect-src 'self' https://127.0.0.1:* wss://127.0.0.1:*",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ')
  return {
    name: 'glamzone-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`
      )
    }
  }
}
