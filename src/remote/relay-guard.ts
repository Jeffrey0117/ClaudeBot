/**
 * Guards for the relay's first message.
 *
 * The relay is reachable from the internet (tunnel), so before anything is
 * looked up: the message shape is validated, and an address that keeps
 * guessing is refused BEFORE its next guess is checked — a limiter that only
 * runs after a wrong answer never stops the right one from getting through.
 */

import type { IncomingMessage } from 'node:http'
import { z } from 'zod'

const code = z.string().min(1).max(64)
const clientId = z.string().min(1).max(128)

export const firstMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('agent_register'),
    code,
    baseDir: z.string().max(1024).optional(),
    hostname: z.string().max(255).optional(),
  }).passthrough(),
  z.object({ type: z.literal('proxy_connect'), code }).passthrough(),
  z.object({ type: z.literal('electron_chat_register'), code, clientId }).passthrough(),
  z.object({
    type: z.literal('license_register'),
    licenseKey: z.string().regex(/^CB-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/),
    clientId,
  }).passthrough(),
  z.object({ type: z.literal('bat_credentials_request'), code }).passthrough(),
])

export type FirstMessage = z.infer<typeof firstMessageSchema>

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * Who is calling. Tunnel traffic arrives from loopback with the real address
 * in CF-Connecting-IP; that header is believed only on a loopback socket
 * (anyone connecting directly could forge it). `local` is a loopback caller
 * with no such header: the bot's own MCP proxy and relay client.
 */
export function callerAddress(req: IncomingMessage): { readonly ip: string; readonly local: boolean } {
  const socketIp = req.socket.remoteAddress ?? 'unknown'
  if (!LOOPBACK.has(socketIp)) return { ip: socketIp, local: false }
  const forwarded = req.headers['cf-connecting-ip']
  const header = Array.isArray(forwarded) ? forwarded[0] : forwarded
  if (header && header.trim()) return { ip: header.trim().slice(0, 64), local: false }
  return { ip: socketIp, local: true }
}

export interface GuessLimiter {
  /** True when this address has used up its wrong guesses for the window. */
  isBlocked(ip: string): boolean
  recordFailure(ip: string): void
}

export function createGuessLimiter(maxFailures = 5, windowMs = 60_000, now: () => number = Date.now): GuessLimiter {
  const failures = new Map<string, { readonly count: number; readonly resetAt: number }>()

  function current(ip: string): { readonly count: number; readonly resetAt: number } | null {
    const entry = failures.get(ip)
    if (!entry) return null
    if (now() > entry.resetAt) {
      failures.delete(ip)
      return null
    }
    return entry
  }

  return {
    isBlocked(ip) {
      const entry = current(ip)
      return entry !== null && entry.count >= maxFailures
    },
    recordFailure(ip) {
      const entry = current(ip)
      // Bound the table: a flood of distinct addresses must not grow it forever.
      if (!entry && failures.size > 10_000) failures.clear()
      failures.set(ip, entry
        ? { count: entry.count + 1, resetAt: entry.resetAt }
        : { count: 1, resetAt: now() + windowMs })
    },
  }
}
