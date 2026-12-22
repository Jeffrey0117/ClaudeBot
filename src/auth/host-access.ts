/**
 * Which chats may touch the machine the bot runs on.
 *
 * Remote-only accounts (REMOTE_CHAT_IDS) and desktop clients (virtual chats)
 * exist to work on THEIR machine through pairing. Everything that acts on the
 * bot's own machine — a local project, files sent from its disk, CloudPipe
 * calls with the owner's token, bot commands issued by the AI — asks here
 * first, in one place, instead of each feature remembering to check.
 */

import { isRemoteOnly } from './auth-service.js'
import { isVirtualChat, getVirtualChatLicenseKey } from '../remote/virtual-chat-store.js'
import { isAdminLicense } from '../remote/license-store.js'

/** True for a chat that must never reach the bot host. A desktop client with an admin licence is the one exception. */
export function isHostRestricted(chatId: number | undefined | null): boolean {
  if (chatId == null) return false
  if (!isRemoteOnly(chatId)) return false
  if (isVirtualChat(chatId) && isAdminLicense(getVirtualChatLicenseKey(chatId) ?? '')) return false
  return true
}

/** A restricted chat may only run work addressed to a paired machine (`remote:<label>`). */
export function mayUseProject(chatId: number | undefined | null, projectPath: string): boolean {
  if (!isHostRestricted(chatId)) return true
  return projectPath.startsWith('remote:')
}

/**
 * A restricted chat may only use the backends that carry the remote isolation
 * flags. `bat-remote`, for one, runs on the owner's own host with the owner's
 * token whatever the project path says — and the `ai:` button lets a client
 * name any backend.
 */
const RESTRICTED_BACKENDS: ReadonlySet<string> = new Set(['claude', 'auto'])

export function mayUseBackend(chatId: number | undefined | null, backend: string | undefined): boolean {
  if (!isHostRestricted(chatId)) return true
  return RESTRICTED_BACKENDS.has(backend ?? 'claude')
}

/**
 * The text as the command dispatcher will read it: invisible characters gone,
 * a fullwidth slash turned into `/`. Authorisation must look at this form —
 * checking the raw text let `<zero-width space>/deploy` and `／newbot` past
 * the remote-only whitelist while the dispatcher still ran them.
 */
export function normalizeCommandText(raw: string): string {
  return raw
    .replace(/[\u200B\u200C\u200D\u200E\u200F\u2060\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/^\s*\uFF0F/, '/')
    .trim()
}

/** `/deploy@MyBot arg` → `/deploy`; anything that is not a command → ''. */
export function commandOf(raw: string): string {
  const text = normalizeCommandText(raw)
  if (!text.startsWith('/')) return ''
  return '/' + text.slice(1).split(/[@\s]/)[0].toLowerCase()
}

/** Commands remote-only users are allowed to use. */
export const REMOTE_ALLOWED_COMMANDS: ReadonlySet<string> = new Set([
  '/start', '/login', '/help', '/status', '/cancel', '/new',
  '/pair', '/unpair', '/machines', '/model', '/projects', '/select',
])

/**
 * Buttons remote-only users may press. `project:` (pick a project on the bot
 * host) is deliberately absent; their own machine's folders use `rproject:`.
 */
export const REMOTE_ALLOWED_CALLBACK_PREFIXES: readonly string[] = [
  'rproject:', 'ai:', 'model:', 'machine:', 'unpair:',
  'choice:', 'suggest:', 'confirm:', 'confirm_directive:', 'last_resend:', 'last_cancel:',
]

export function isRemoteCallbackAllowed(data: string): boolean {
  return REMOTE_ALLOWED_CALLBACK_PREFIXES.some((p) => data.startsWith(p))
}

/** May this chat use this command (given as raw message text or caption)? */
export function isCommandAllowedFor(chatId: number, rawText: string): boolean {
  const command = commandOf(rawText)
  if (!command) return true
  if (!isRemoteOnly(chatId)) return true
  return REMOTE_ALLOWED_COMMANDS.has(command)
}
