import { describe, it, expect } from 'vitest'
import { envSchema } from '../../src/config/env.js'

// The bot's own clients (relay-client, the MCP proxy, the tunnel) always connect to
// 127.0.0.1. A LAN address, or `localhost` (which Node 22 resolves to ::1), would
// leave them nothing to reach, so RELAY_HOST takes only the two values that keep
// 127.0.0.1 served.
describe('RELAY_HOST', () => {
  const relayHost = envSchema.shape.RELAY_HOST

  it('takes empty (decided by the remote settings), loopback, or every IPv4 interface', () => {
    expect(relayHost.parse(undefined)).toBe('')
    expect(relayHost.parse('127.0.0.1')).toBe('127.0.0.1')
    expect(relayHost.parse('0.0.0.0')).toBe('0.0.0.0')
  })

  it("refuses addresses that would shut out the bot's own clients", () => {
    expect(relayHost.safeParse('192.168.1.20').success).toBe(false)
    expect(relayHost.safeParse('localhost').success).toBe(false)
  })
})
