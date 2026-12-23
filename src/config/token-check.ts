/**
 * Does Telegram accept this bot token?
 *
 * A wrong BOT_TOKEN used to surface as a stack trace
 * (`TelegramError: 401: Unauthorized ... getMe`) with a misleading
 * "setMyCommands failed" line above it, after the relay and dashboard had
 * already started. The bot now asks once, before anything starts, and says it
 * in one sentence. The setup wizard asks the same question.
 *
 * Imports nothing from env.ts: the wizard runs before any .env exists.
 */

export type TokenCheck =
  | { readonly kind: 'ok'; readonly username: string }
  /** Telegram said no: a revoked, mistyped or malformed token. */
  | { readonly kind: 'rejected' }
  /** No answer either way (offline, timeout, Telegram trouble). */
  | { readonly kind: 'unknown' }

interface FetchResponseLike {
  readonly status: number
  json(): Promise<unknown>
}
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<FetchResponseLike>

const DEFAULT_API_BASE = 'https://api.telegram.org'
const TOKEN_SHAPE = /^\d+:[A-Za-z0-9_-]+$/

export function isBotTokenShaped(token: string): boolean {
  return TOKEN_SHAPE.test(token)
}

export async function checkBotToken(
  token: string,
  opts: { readonly apiBase?: string; readonly fetchImpl?: FetchLike; readonly timeoutMs?: number } = {},
): Promise<TokenCheck> {
  // Not even shaped like a token: Telegram would answer 404, and a stray space
  // would make the URL itself invalid (its error text would carry the token).
  if (!isBotTokenShaped(token)) return { kind: 'rejected' }
  const base = (opts.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '')
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike)
  try {
    const res = await fetchImpl(`${base}/bot${token}/getMe`, {
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    })
    // 401: no bot has this token. 404: Telegram does not read it as a token at all.
    if (res.status === 401 || res.status === 404) return { kind: 'rejected' }
    const body = (await res.json()) as { ok?: boolean; result?: { username?: string } }
    if (body.ok && body.result?.username) return { kind: 'ok', username: body.result.username }
    return { kind: 'unknown' }
  } catch {
    // The reason is not passed on: some fetch errors quote the URL, which holds the token.
    return { kind: 'unknown' }
  }
}

/** A TelegramError (or anything shaped like one) saying the token was refused. */
export function isTelegramUnauthorized(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const response = (err as { response?: { error_code?: unknown } }).response
  if (response?.error_code === 401) return true
  const message = (err as { message?: unknown }).message
  return typeof message === 'string' && /^401\b/.test(message)
}

/** Exit code for "the settings are wrong": the launcher does not restart a bot that exits with it. */
export const CONFIG_ERROR_EXIT_CODE = 78

export function tokenRejectedMessage(envFile: string): string {
  return [
    `Telegram does not accept the BOT_TOKEN in ${envFile} (401 Unauthorized).`,
    'Copy it again from @BotFather (/mybots → your bot → API Token), or run: npm run setup',
    `Telegram 不接受 ${envFile} 裡的 BOT_TOKEN。到 @BotFather 重新複製（/mybots → 你的 bot → API Token），或重跑 npm run setup。`,
  ].join('\n')
}
