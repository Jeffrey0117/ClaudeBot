/**
 * Dashboard access: the WebSocket (live pairing codes, AI output), the JSON
 * API and the static files must not be reachable by another website or leave
 * the web folder. Each case failed against the code before the fix.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { WebSocket } from 'ws'
import { resolve } from 'node:path'
import { resolveStaticPath, tokenMatches, checkWsAccess } from '../../src/dashboard/access.js'

let server: Server | undefined
let port = 0

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', () => done()))
  const p = (probe.address() as AddressInfo).port
  await new Promise<void>((done) => probe.close(() => done()))
  return p
}

beforeAll(async () => {
  port = await freePort()
  const { startDashboardServer } = await import('../../src/dashboard/server.js')
  // The server is returned since the fix; these tests only need the port.
  server = startDashboardServer(port) as Server | undefined
  await new Promise((done) => setTimeout(done, 200))
})

afterAll(() => {
  server?.closeAllConnections()
  server?.close()
})

function openSocket(headers: Record<string, string>): Promise<'open' | number> {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers })
    ws.on('open', () => { ws.close(); done('open') })
    ws.on('unexpected-response', (_req, res) => { done(res.statusCode ?? 0); res.destroy() })
    ws.on('error', () => done(0))
  })
}

/** A raw request, so the path is sent exactly as written (fetch would normalise `..`). */
function rawGet(path: string, host = `127.0.0.1:${port}`): Promise<string> {
  return new Promise((done, fail) => {
    const sock = connect(port, '127.0.0.1', () => {
      sock.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
    })
    let out = ''
    sock.on('data', (d) => { out += d.toString('utf-8') })
    sock.on('end', () => done(out))
    sock.on('error', fail)
  })
}

describe('dashboard WebSocket', () => {
  it('refuses a page from another site', async () => {
    expect(await openSocket({ Origin: 'https://evil.example' })).toBe(403)
  })

  it('refuses a DNS-rebinding page (loopback bind, foreign Host)', async () => {
    expect(await openSocket({ Host: 'attacker.example' })).toBe(403)
  })

  it('still lets the dashboard page itself in', async () => {
    expect(await openSocket({ Origin: `http://localhost:${port}` })).toBe('open')
    expect(await openSocket({})).toBe('open')
  })

  it('answers 400 to a path it cannot parse, and stays up', async () => {
    // `//` makes `new URL` throw; in the upgrade handler that was an uncaught
    // exception, which ends the bot process.
    const answer = await new Promise<number | string>((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}//`)
      ws.on('open', () => { ws.close(); done('open') })
      ws.on('unexpected-response', (_req, res) => { done(res.statusCode ?? 0); res.destroy() })
      ws.on('error', () => done(0))
    })
    expect(answer).toBe(400)
    expect(await openSocket({})).toBe('open')
  })

  it('asks for the token when one is configured', () => {
    const policy = { token: 'right-token', bindHost: '0.0.0.0' }
    const caller = { origin: undefined, host: '192.168.1.5:3100' }
    expect(checkWsAccess({ ...caller, token: '' }, policy).ok).toBe(false)
    expect(checkWsAccess({ ...caller, token: 'wrong-token' }, policy).ok).toBe(false)
    expect(checkWsAccess({ ...caller, token: 'right-token' }, policy).ok).toBe(true)
  })
})

describe('dashboard opened to the LAN with a token', () => {
  const policy = { token: 'right-token', bindHost: '0.0.0.0' }
  it('lets its own page connect, and nobody else', () => {
    const own = { origin: 'http://192.168.1.5:3100', host: '192.168.1.5:3100', token: 'right-token' }
    expect(checkWsAccess(own, policy).ok).toBe(true)
    expect(checkWsAccess({ ...own, origin: 'https://evil.example' }, policy).ok).toBe(false)
    expect(checkWsAccess({ ...own, token: '' }, policy).ok).toBe(false)
    // Same-origin is not enough without a token configured.
    expect(checkWsAccess({ ...own, token: '' }, { token: '', bindHost: '0.0.0.0' }).ok).toBe(false)
  })
})

describe('dashboard API', () => {
  it('refuses a GET whose Host is not this machine', async () => {
    const res = await rawGet('/api/status', 'attacker.example')
    expect(res.startsWith('HTTP/1.1 403')).toBe(true)
  })

  it('answers the same GET from localhost', async () => {
    const res = await rawGet('/api/status')
    expect(res.startsWith('HTTP/1.1 200')).toBe(true)
  })
})

describe('dashboard static files', () => {
  it('does not serve files outside the web folder', async () => {
    for (const path of ['/../../../package.json', '/?x/../../../../package.json', '/..%2f..%2f..%2fpackage.json']) {
      const res = await rawGet(path)
      expect(res, path).not.toContain('"claudebot-app"')
    }
  })

  it('keeps every resolved path inside the root', () => {
    const root = resolve('some', 'web')
    expect(resolveStaticPath(root, '/../../.env')).toBeNull()
    expect(resolveStaticPath(root, '/..\\..\\.env')).toBeNull()
    expect(resolveStaticPath(root, '/%2e%2e/%2e%2e/.env')).toBeNull()
    expect(resolveStaticPath(root, '/a%00.js')).toBeNull()
    expect(resolveStaticPath(root, '/assets/app.js?v=1')).toBe(resolve(root, 'assets', 'app.js'))
  })
})

describe('token comparison', () => {
  it('never matches an empty expected token', () => {
    expect(tokenMatches('', '')).toBe(false)
    expect(tokenMatches('abc', 'abc')).toBe(true)
    expect(tokenMatches('abd', 'abc')).toBe(false)
  })
})
