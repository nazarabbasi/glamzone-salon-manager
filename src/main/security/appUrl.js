/**
 * Identifies whether a URL belongs to this application's own UI.
 * Used to block navigation away from the app and to reject IPC from foreign frames.
 */
import { app } from 'electron'

export function isAppUrl(url) {
  if (!url) return false
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl && url.startsWith(devUrl)) return true
  return url.startsWith('file://')
}
