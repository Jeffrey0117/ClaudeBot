/**
 * Limits on what a page (or a userscript's library) can make the runner do.
 * Requests reach the runner through a page-global array, so any script on the
 * visited page can add one: they are all treated as coming from a stranger.
 */

import path from 'node:path'
import { isSsrfBlocked } from './ssrf-guard.js'

/** True only for instagram.com and its subdomains (by parsed hostname, not a substring of the URL). */
export function isInstagramUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'instagram.com' || host.endsWith('.instagram.com')
  } catch {
    return false
  }
}

/** True when the runner may fetch this URL: http(s) to a public host. */
export function isFetchAllowed(url: string): boolean {
  if (isSsrfBlocked(url)) return false
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '')
    if (host === 'localhost' || host.endsWith('.localhost')) return false
    if (host.startsWith('[')) return false // IPv6 literals: loopback and mapped-IPv4 forms
    if (/^\d+$/.test(host) || /^0x/i.test(host)) return false // 2130706433, 0x7f000001
    return true
  } catch {
    return false
  }
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** A file name that stays in the download folder: no folders, drive or stream separators, or device names. */
export function safeDownloadName(name: string | undefined | null): string {
  const base = path.win32.basename(String(name ?? '').replace(/\//g, '\\'))
  const cleaned = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 150)
  if (!cleaned || RESERVED.test(cleaned)) return 'download'
  return cleaned
}
