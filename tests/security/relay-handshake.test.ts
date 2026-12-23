/**
 * The relay is the one door open to the internet. These go through a real
 * relay server (stores, env and outbound calls replaced) and each failed
 * against the code before the fix:
 *  - `constructor` / `__proto__` were accepted as a valid license
 *  - an empty pairing code was accepted once a license client existed
 *  - the wrong-guess limiter only changed the error text: a right guess after
 *    any number of wrong ones still got in, and proxy_connect was never counted
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'

const files = vi.hoisted(() => new Map<string, unknown>())

vi.mock('../../src/utils/json-file-store.js', () => ({
  createJsonFileStore: (filePath: string, makeDefault: () => unknown) => ({
    load: () => (files.has(filePath) ? files.get(filePath) : makeDefault()),
    save: (data: unknown) => { files.set(filePath, data) },
  }),
}))
vi.mock('../../src/config/env.js', () => ({
  env: {
    RELAY_PUBLIC_URL: '', RELAY_TUNNEL: false, RELAY_HOST: '', REMOTE_ENABLED: false, REMOTE_CHAT_IDS: [],
    USERSCRIPT_TOKEN: '', BAT_REMOTE_URL: '', BAT_REMOTE_TOKEN: '', BAT_REMOTE_FINGERPRINT: '',
  },
}))
vi.mock('../../src/remote/pairing-store.js', () => ({
  findByCode: (code: string) => {
    if (code === 'GOODCODE') return { code, chatId: 1, connected: false }
    if (code === 'BATCODE') return { code, chatId: 1, connected: false, purpose: 'bat' }
    return null
  },
  markConnected: () => true,
  markDisconnected: () => {},
  resetAllConnectedFlags: () => 0,
  remoteProjectPath: (label: string) => `remote:${label}`,
  notifyOwnerError: () => {},
  consumeBatCode: () => null,
}))
vi.mock('../../src/remote/tunnel.js', () => ({
  startTunnel: async () => {},
  setPublicRelayUrl: () => {},
  getPublicRelayUrl: () => '',
  getRelayPasteId: () => null,
  publishRelayUrl: async () => {},
}))
vi.mock('../../src/remote/telegram-proxy.js', () => ({ registerVirtualChat: () => {}, unregisterVirtualChat: () => {} }))
vi.mock('../../src/remote/electron-chat-bridge.js', () => ({
  handleElectronChatMessage: async () => {},
  handleElectronChatCallback: async () => {},
  handleElectronChatVoice: async () => {},
}))
vi.mock('../../src/remote/userscript-bridge.js', () => ({ takePendingCommands: () => [], submitUserscriptResult: () => {} }))
vi.mock('../../src/pages/page-route.js', () => ({ handlePageRequest: () => false }))
vi.mock('../../src/bot/state.js', () => ({ setUserProject: () => {} }))

let port = 0
let server: Server | undefined

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', () => done()))
  const p = (probe.address() as AddressInfo).port
  await new Promise<void>((done) => probe.close(() => done()))
  return p
}

beforeAll(async () => {
  port = await freePort()
  const { startRelayServer } = await import('../../src/remote/relay-server.js')
  // Returned since the fix; the old code returned nothing, which is fine here.
  server = startRelayServer(port) as Server | undefined
  await new Promise((done) => setTimeout(done, 150))
})

afterAll(() => {
  server?.closeAllConnections()
  server?.close()
})

/** Send one first message, resolve with the relay's first answer. `from` plays a tunnel visitor's address. */
function hello(msg: unknown, from?: string): Promise<{ type?: string; error?: string }> {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, from ? { headers: { 'CF-Connecting-IP': from } } : {})
    const finish = (v: { type?: string; error?: string }): void => { done(v); ws.close() }
    ws.on('open', () => ws.send(JSON.stringify(msg)))
    ws.on('message', (raw) => finish(JSON.parse(raw.toString())))
    ws.on('close', () => done({ type: 'closed' }))
    ws.on('error', () => done({ type: 'socket-error' }))
  })
}

describe('listening address', () => {
  it('with nothing set up for other machines, listens on loopback only', () => {
    // The env above is a fresh install's: no REMOTE_ENABLED, tunnel, public URL or RELAY_HOST
    expect((server?.address() as AddressInfo).address).toBe('127.0.0.1')
  })
})

describe('license check', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('does not accept %s as a license', async (key) => {
    const answer = await hello({ type: 'license_register', licenseKey: key, clientId: `c-${key}` }, '198.51.100.1')
    expect(answer.type).not.toBe('license_registered')
  })

  it('is refused by the store itself, not only by the message check', async () => {
    const { validateLicense, tryReserveLicense, isAdminLicense } = await import('../../src/remote/license-store.js')
    for (const key of ['constructor', '__proto__', 'toString']) {
      expect(validateLicense(key).valid, key).toBe(false)
      expect(tryReserveLicense(key).allowed, key).toBe(false)
      expect(isAdminLicense(key), key).toBe(false)
    }
  })

  it('still accepts a real license', async () => {
    const { createLicense } = await import('../../src/remote/license-store.js')
    const license = createLicense('basic' as never, 'test')
    const answer = await hello({ type: 'license_register', licenseKey: license.key, clientId: 'real-client' }, '198.51.100.2')
    expect(answer.type).toBe('license_registered')
  })
})

describe('empty pairing code', () => {
  it('is not accepted, even though license clients are stored with an empty code', async () => {
    const { isCodeUsedByVirtualChat } = await import('../../src/remote/virtual-chat-store.js')
    // The previous test left a license client behind, stored with pairingCode ''.
    expect(isCodeUsedByVirtualChat('')).toBe(false)
    const chat = await hello({ type: 'electron_chat_register', code: '', clientId: 'intruder' }, '198.51.100.3')
    expect(chat.type).not.toBe('electron_chat_registered')
    const agent = await hello({ type: 'agent_register', code: '' }, '198.51.100.3')
    expect(agent.type).not.toBe('agent_registered')
  })

  it('a one-time credential code is not a machine pairing', async () => {
    const agent = await hello({ type: 'agent_register', code: 'BATCODE' }, '198.51.100.60')
    expect(agent.type).not.toBe('agent_registered')
    const chat = await hello({ type: 'electron_chat_register', code: 'BATCODE', clientId: 'x' }, '198.51.100.61')
    expect(chat.type).not.toBe('electron_chat_registered')
  })

  it('still accepts a real pairing code', async () => {
    const answer = await hello({ type: 'electron_chat_register', code: 'GOODCODE', clientId: 'my-desktop' }, '198.51.100.4')
    expect(answer.type).toBe('electron_chat_registered')
  })
})

describe('messages that are valid JSON but not a message', () => {
  it('get an error back and do not take the relay down', async () => {
    const answers = await new Promise<Array<{ type?: string; error?: string }>>((done) => {
      const got: Array<{ type?: string; error?: string }> = []
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'CF-Connecting-IP': '198.51.100.50' } })
      ws.on('open', () => ws.send(JSON.stringify({ type: 'agent_register', code: 'GOODCODE' })))
      ws.on('message', (raw) => {
        got.push(JSON.parse(raw.toString()))
        if (got.length === 1) { ws.send('null'); ws.send('42'); ws.send('"text"') }
        if (got.length === 4) { ws.close(); done(got) }
      })
      ws.on('error', () => done(got))
      setTimeout(() => done(got), 1500)
    })
    expect(answers[0].type).toBe('agent_registered')
    expect(answers.slice(1).map((a) => a.error)).toEqual(['Invalid message', 'Invalid message', 'Invalid message'])
    // First message of a fresh socket, too.
    expect((await hello(null, '198.51.100.51')).type).toBe('error')
  })
})

describe('wrong-guess limit', () => {
  it('stops an address that keeps guessing, even when its next guess is right', async () => {
    const attacker = '203.0.113.9'
    for (let i = 0; i < 6; i++) {
      await hello({ type: 'agent_register', code: `WRONG${i}` }, attacker)
    }
    const guess = await hello({ type: 'agent_register', code: 'GOODCODE' }, attacker)
    expect(guess.type).toBe('error')
    expect(guess.error).toMatch(/Too many attempts/)
  })

  it('counts wrong proxy_connect codes too', async () => {
    const attacker = '203.0.113.10'
    for (let i = 0; i < 6; i++) {
      await hello({ type: 'proxy_connect', code: `WRONG${i}` }, attacker)
    }
    const next = await hello({ type: 'proxy_connect', code: 'WRONG-AGAIN' }, attacker)
    expect(next.error).toMatch(/Too many attempts/)
  })

  it('does not lock out other visitors or the bot itself', async () => {
    const other = await hello({ type: 'agent_register', code: 'GOODCODE' }, '203.0.113.77')
    expect(other.type).toBe('agent_registered')
    for (let i = 0; i < 8; i++) await hello({ type: 'proxy_connect', code: `LOCAL${i}` })
    const local = await hello({ type: 'agent_register', code: 'GOODCODE' })
    expect(local.type).toBe('agent_registered')
  })
})
