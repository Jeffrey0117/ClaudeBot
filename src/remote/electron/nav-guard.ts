/**
 * Keeps the desktop client's window on its own page.
 *
 * Chat messages are rendered as HTML and can contain links (an AI reply can be
 * steered into containing one). If the window itself followed such a link, the
 * remote page would get the preload bridge — `pairConnect()` to a relay of its
 * choosing, which can then run commands on this PC. So: the window never
 * navigates, links open in the system browser, and the main process only
 * answers IPC that comes from the bundled page.
 */

import { fileURLToPath } from 'node:url'
import { relative, isAbsolute, resolve } from 'node:path'

/** The URL to hand to the system browser, or null when it must not be opened (file:, javascript:, ms-msdt:, …). */
export function externalUrlToOpen(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.href
  } catch {
    return null
  }
}

/** True when `senderUrl` is a file inside the bundled renderer folder. */
export function isTrustedSender(senderUrl: string | undefined | null, rendererDir: string): boolean {
  if (!senderUrl) return false
  try {
    const url = new URL(senderUrl)
    if (url.protocol !== 'file:') return false
    // Compared as paths, not as URL text: `~`, `[` and `]` in an install path
    // are percent-encoded by one side and not the other.
    const rel = relative(resolve(rendererDir).toLowerCase(), fileURLToPath(url).toLowerCase())
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  } catch {
    return false
  }
}

/** A navigation is allowed only when it stays on the page already shown (same file, hash/query aside). */
export function isSamePageNavigation(currentUrl: string, targetUrl: string): boolean {
  try {
    const a = new URL(currentUrl)
    const b = new URL(targetUrl)
    return a.protocol === 'file:' && b.protocol === 'file:' && a.pathname === b.pathname
  } catch {
    return false
  }
}
