/**
 * Who may talk to the dashboard server (HTTP and WebSocket).
 *
 * The dashboard can drive the bot and shows live pairing codes, so three doors
 * are checked for every caller:
 *   - Origin: a web page from another site must not reach it (WebSockets are
 *     not covered by CORS, so this has to be checked by hand).
 *   - Host: while bound to loopback, a request whose Host header is not a
 *     loopback name is a DNS-rebinding page and is refused.
 *   - Token: when DASHBOARD_TOKEN is set it is required, compared in constant time.
 */

import { timingSafeEqual } from 'node:crypto'
import { resolve, sep } from 'node:path'

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** True for an absent Origin (non-browser caller) or a loopback one. */
export function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  try {
    return LOOPBACK_NAMES.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

/** True when a Host header names this machine's loopback interface. */
export function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false
  try {
    return LOOPBACK_NAMES.has(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

/** True when the page's Origin is the very host the request was sent to. */
export function isSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}

/** True when the server is bound to loopback only. */
export function isLoopbackBind(bindHost: string): boolean {
  return LOOPBACK_NAMES.has(bindHost)
}

/** Constant-time string comparison; an empty expected value never matches. */
export function tokenMatches(presented: string, expected: string): boolean {
  if (!expected) return false
  const a = Buffer.from(presented, 'utf-8')
  const b = Buffer.from(expected, 'utf-8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export interface CallerInfo {
  readonly origin: string | undefined
  readonly host: string | undefined
  /** Token from the Authorization header or the `token` query parameter. */
  readonly token: string
}

export interface AccessPolicy {
  readonly token: string
  readonly bindHost: string
}

export type AccessVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 401 | 403; readonly reason: string }

/** Read access: used for GET routes and for the WebSocket upgrade. */
export function checkReadAccess(caller: CallerInfo, policy: AccessPolicy): AccessVerdict {
  if (isLoopbackBind(policy.bindHost) && !isLoopbackHostHeader(caller.host)) {
    return { ok: false, status: 403, reason: 'Forbidden: unexpected Host' }
  }
  if (policy.token && !tokenMatches(caller.token, policy.token)) {
    return { ok: false, status: 401, reason: 'Unauthorized' }
  }
  return { ok: true }
}

/** The WebSocket carries pairing codes and AI output: a foreign Origin is refused too. */
export function checkWsAccess(caller: CallerInfo, policy: AccessPolicy): AccessVerdict {
  // Opened to the LAN on purpose (DASHBOARD_HOST) with a token: the dashboard
  // page served from that address is same-origin and may connect.
  const lanSameOrigin = !isLoopbackBind(policy.bindHost) && policy.token !== '' && isSameOrigin(caller.origin, caller.host)
  if (!isLoopbackOrigin(caller.origin) && !lanSameOrigin) {
    return { ok: false, status: 403, reason: 'Forbidden: cross-origin WebSocket rejected' }
  }
  return checkReadAccess(caller, policy)
}

/**
 * Map a request URL to a file inside `root`. Returns null when the URL would
 * leave the root (`..`, encoded dots, backslashes, drive letters, NUL).
 */
export function resolveStaticPath(root: string, rawUrl: string): string | null {
  const pathOnly = rawUrl.split('?')[0].split('#')[0]
  let decoded: string
  try {
    decoded = decodeURIComponent(pathOnly)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const rootAbs = resolve(root)
  const target = resolve(rootAbs, '.' + sep + decoded.replace(/^[/\\]+/, ''))
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) return null
  return target
}
