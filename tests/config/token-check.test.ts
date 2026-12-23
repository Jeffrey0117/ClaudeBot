import { describe, it, expect, vi } from 'vitest'
import {
  checkBotToken,
  isBotTokenShaped,
  isTelegramUnauthorized,
  tokenRejectedMessage,
  type FetchLike,
} from '../../src/config/token-check.js'

const TOKEN = '123456789:ABCdefGHIjklMNO_pq-rs'

function answering(status: number, body: unknown): FetchLike {
  return vi.fn().mockResolvedValue({ status, json: async () => body })
}

describe('checkBotToken', () => {
  it('ok when Telegram knows the bot', async () => {
    const fetchImpl = answering(200, { ok: true, result: { username: 'my_bot' } })
    expect(await checkBotToken(TOKEN, { fetchImpl })).toEqual({ kind: 'ok', username: 'my_bot' })
  })

  it('rejected on 401 (no bot has this token)', async () => {
    const fetchImpl = answering(401, { ok: false, error_code: 401, description: 'Unauthorized' })
    expect(await checkBotToken(TOKEN, { fetchImpl })).toEqual({ kind: 'rejected' })
  })

  it('rejected on 404 (not read as a token at all)', async () => {
    const fetchImpl = answering(404, { ok: false, error_code: 404, description: 'Not Found' })
    expect(await checkBotToken(TOKEN, { fetchImpl })).toEqual({ kind: 'rejected' })
  })

  it('rejected without asking when it is not shaped like a token', async () => {
    const fetchImpl = vi.fn()
    expect(await checkBotToken('123 456:abc', { fetchImpl })).toEqual({ kind: 'rejected' })
    expect(await checkBotToken('your_bot_token_here', { fetchImpl })).toEqual({ kind: 'rejected' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('unknown when Telegram cannot be reached, so an offline start is not blocked', async () => {
    const fetchImpl: FetchLike = vi.fn().mockRejectedValue(new Error(`fetch failed for /bot${TOKEN}/getMe`))
    expect(await checkBotToken(TOKEN, { fetchImpl })).toEqual({ kind: 'unknown' })
  })

  it('unknown on a server error', async () => {
    expect(await checkBotToken(TOKEN, { fetchImpl: answering(502, {}) })).toEqual({ kind: 'unknown' })
  })

  it('asks the configured API base', async () => {
    const fetchImpl = answering(200, { ok: true, result: { username: 'b' } })
    await checkBotToken(TOKEN, { fetchImpl, apiBase: 'http://127.0.0.1:8081/' })
    expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(`http://127.0.0.1:8081/bot${TOKEN}/getMe`)
  })
})

describe('isBotTokenShaped', () => {
  it('accepts the BotFather shape only', () => {
    expect(isBotTokenShaped(TOKEN)).toBe(true)
    expect(isBotTokenShaped('abc')).toBe(false)
    expect(isBotTokenShaped(`${TOKEN} `)).toBe(false)
  })
})

describe('isTelegramUnauthorized', () => {
  it('recognises a TelegramError for 401', () => {
    const err = Object.assign(new Error('401: Unauthorized'), {
      response: { ok: false, error_code: 401, description: 'Unauthorized' },
    })
    expect(isTelegramUnauthorized(err)).toBe(true)
  })

  it('recognises the bare message', () => {
    expect(isTelegramUnauthorized(new Error('401: Unauthorized'))).toBe(true)
  })

  it('leaves other failures alone', () => {
    expect(isTelegramUnauthorized(new Error('409: Conflict: terminated by other getUpdates request'))).toBe(false)
    expect(isTelegramUnauthorized(new Error('connect ETIMEDOUT 4010'))).toBe(false)
    expect(isTelegramUnauthorized('401')).toBe(false)
    expect(isTelegramUnauthorized(null)).toBe(false)
  })
})

describe('tokenRejectedMessage', () => {
  it('names the env file and the way out, and never the token', () => {
    const text = tokenRejectedMessage('.env.bot2')
    expect(text).toContain('.env.bot2')
    expect(text).toContain('npm run setup')
    expect(text).not.toContain(TOKEN)
  })
})
