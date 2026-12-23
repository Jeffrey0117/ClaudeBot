/**
 * The relay must not take the bot down when it cannot listen. ws re-emits the
 * HTTP server's errors on the WebSocketServer; with no 'error' listener there,
 * Node throws, so a port already taken (EADDRINUSE) ended the main bot, and three
 * of those within a minute made the launcher give up on it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

vi.mock('../../src/utils/json-file-store.js', () => ({
  createJsonFileStore: (_filePath: string, makeDefault: () => unknown) => ({
    load: () => makeDefault(),
    save: () => {},
  }),
}))
vi.mock('../../src/config/env.js', () => ({
  env: {
    RELAY_PUBLIC_URL: '', RELAY_TUNNEL: false, RELAY_HOST: '', REMOTE_ENABLED: false, REMOTE_CHAT_IDS: [],
    USERSCRIPT_TOKEN: '', BAT_REMOTE_URL: '', BAT_REMOTE_TOKEN: '', BAT_REMOTE_FINGERPRINT: '',
  },
}))
vi.mock('../../src/remote/pairing-store.js', () => ({
  findByCode: () => null,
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

let blocker: Server
let takenPort = 0

beforeAll(async () => {
  blocker = createServer()
  await new Promise<void>((done) => blocker.listen(0, '127.0.0.1', () => done()))
  takenPort = (blocker.address() as AddressInfo).port
})

afterAll(() => {
  blocker.close()
})

describe('relay that cannot listen', () => {
  // bot2…bot5 never run the relay; their /pair must still know the main relay is loopback only.
  it('"this computer only" comes from the settings, also in a process that does not run the relay', async () => {
    const { isRelayLoopbackOnly } = await import('../../src/remote/relay-server.js')
    expect(isRelayLoopbackOnly()).toBe(true)
  })

  it('a port already taken is logged, not thrown, and the relay counts as not running', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startRelayServer, getRelayPort } = await import('../../src/remote/relay-server.js')
    const server = startRelayServer(takenPort)
    await new Promise((done) => setTimeout(done, 200))
    expect(getRelayPort()).toBe(0)
    expect(errors.mock.calls.flat().join(' ')).toContain('EADDRINUSE')
    server.close()
    errors.mockRestore()
  })
})
