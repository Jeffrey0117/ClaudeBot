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

/** True for loopback, private, link-local and unspecified addresses (IPv4, IPv6, mapped IPv4). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.toLowerCase().replace(/^::ffff:/, '')
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
  }
  const v6 = ip.toLowerCase()
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80')
}

export type Lookup = (host: string) => Promise<readonly string[]>

async function systemLookup(host: string): Promise<readonly string[]> {
  const { lookup } = await import('node:dns/promises')
  return (await lookup(host, { all: true })).map((r) => r.address)
}

/** Refuses a URL that is not public: by its text, and by where its name resolves. */
async function assertPublic(url: string, lookup: Lookup): Promise<void> {
  if (!isFetchAllowed(url)) throw new Error('blocked URL')
  let addresses: readonly string[] = []
  try {
    addresses = await lookup(new URL(url).hostname)
  } catch {
    throw new Error('blocked URL (name does not resolve)')
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw new Error('blocked URL (resolves to a private address)')
}

/**
 * fetch for URLs chosen by a web page. Redirects are followed by hand so that
 * every hop is checked — a public URL answering `302 → http://127.0.0.1:3100/…`
 * would otherwise walk straight in — and a Cookie header is dropped as soon as
 * a hop leaves Instagram.
 */
export async function guardedFetch(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  lookup: Lookup = systemLookup,
): Promise<Response> {
  let current = url
  let request = init
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(current, lookup)
    const headers = { ...(request.headers ?? {}) }
    if (!isInstagramUrl(current)) {
      for (const name of Object.keys(headers)) if (name.toLowerCase() === 'cookie') delete headers[name]
    }
    const res = await fetch(current, { ...request, headers, redirect: 'manual' })
    const location = res.status >= 300 && res.status < 400 ? res.headers?.get?.('location') : null
    if (!location) return res
    current = new URL(location, current).href
    // As a browser does: 303 always becomes GET, 301/302 only turn POST into
    // GET; everything else keeps its method and body.
    const method = (request.method ?? 'GET').toUpperCase()
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      request = { headers: request.headers }
    }
  }
  throw new Error('too many redirects')
}
