import { describe, it, expect } from 'vitest'
import {
  relayListenHost,
  isLoopbackOnly,
  relayListeningLine,
  pairingRelayUrl,
  type RelayReach,
} from '../../src/remote/relay-host.js'

const fresh: RelayReach = {
  relayHost: '',
  remoteEnabled: false,
  remoteChatIds: [],
  relayTunnel: false,
  relayPublicUrl: '',
}

describe('relayListenHost', () => {
  it('a fresh install listens on loopback only (no LAN port, no firewall prompt)', () => {
    expect(relayListenHost(fresh)).toBe('127.0.0.1')
  })

  it('every interface once other machines are meant to connect', () => {
    expect(relayListenHost({ ...fresh, remoteEnabled: true })).toBeUndefined()
    expect(relayListenHost({ ...fresh, remoteChatIds: [111] })).toBeUndefined()
    expect(relayListenHost({ ...fresh, relayTunnel: true })).toBeUndefined()
    expect(relayListenHost({ ...fresh, relayPublicUrl: 'wss://relay.example.com' })).toBeUndefined()
  })

  it('RELAY_HOST overrides both ways', () => {
    expect(relayListenHost({ ...fresh, relayHost: '0.0.0.0' })).toBe('0.0.0.0')
    expect(relayListenHost({ ...fresh, remoteEnabled: true, relayHost: '127.0.0.1' })).toBe('127.0.0.1')
  })
})

describe('isLoopbackOnly / relayListeningLine', () => {
  it('knows loopback when it sees it', () => {
    expect(isLoopbackOnly('127.0.0.1')).toBe(true)
    expect(isLoopbackOnly('::1')).toBe(true)
    expect(isLoopbackOnly(undefined)).toBe(false)
    expect(isLoopbackOnly('0.0.0.0')).toBe(false)
  })

  it('the start-up line says how to open it up when it is loopback only', () => {
    expect(relayListeningLine(9877, '127.0.0.1')).toContain('REMOTE_ENABLED=true')
    expect(relayListeningLine(9877, undefined)).toContain('all network interfaces')
  })
})

describe('pairingRelayUrl (the address /pair shows)', () => {
  const lan = { publicUrl: '', port: 9877, loopbackOnly: false, lanIp: '192.168.1.20' }

  it('a public URL wins', () => {
    expect(pairingRelayUrl({ ...lan, publicUrl: 'wss://relay.example.com' }))
      .toEqual({ url: 'wss://relay.example.com', isPublic: true })
  })

  it('the LAN address when other machines may connect', () => {
    expect(pairingRelayUrl(lan)).toEqual({ url: 'ws://192.168.1.20:9877', isPublic: false })
  })

  // A relay bound to 127.0.0.1 refuses connections to the LAN address, even from this computer.
  it("this computer's address when the relay listens on loopback only", () => {
    expect(pairingRelayUrl({ ...lan, loopbackOnly: true })).toEqual({ url: 'ws://127.0.0.1:9877', isPublic: false })
  })
})
