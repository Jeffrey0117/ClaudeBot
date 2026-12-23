/**
 * Userscript runner: the visited page can queue requests (page-global array),
 * so it must not be able to (1) get the Instagram session sent to its own
 * host, (2) read services on this machine, (3) save a file outside the
 * download folder.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import path from 'node:path'
import { guardedFetch, isFetchAllowed, isInstagramUrl, isPrivateAddress, safeDownloadName } from '../../src/bot/vision/userscript-guard.js'

afterEach(() => { vi.unstubAllGlobals() })

interface Call { readonly url: string; readonly headers: Record<string, string> }

async function runXhr(url: string): Promise<{ calls: Call[]; logs: string[] }> {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (u: string, init: { headers: Record<string, string> }) => {
    calls.push({ url: String(u), headers: init.headers })
    return { status: 200, statusText: 'OK', url: String(u), text: async () => 'body', arrayBuffer: async () => new ArrayBuffer(0) }
  })
  const mod = await import('../../src/bot/vision/userscript-runner.js') as never as {
    serviceXhr: (client: unknown, req: object, cookie: string, logs: string[], lookup?: unknown) => Promise<void>
  }
  const logs: string[] = []
  const client = { send: async () => ({}) }
  // Names resolve to a public address here, so the tests need no network.
  await mod.serviceXhr(client, { id: 1, url, method: 'GET', headers: {} }, 'sessionid=SECRET; csrftoken=abc', logs, async () => ['93.184.216.34'])
  return { calls, logs }
}

describe('requests queued by the page', () => {
  it('do not carry the Instagram session to another host', async () => {
    for (const url of ['https://evil.example/collect', 'https://evil.example/?x=instagram.com', 'https://instagram.com.evil.example/']) {
      const { calls } = await runXhr(url)
      expect(calls, url).toHaveLength(1)
      expect(JSON.stringify(calls[0].headers), url).not.toContain('SECRET')
    }
  })

  it('still carry it to Instagram', async () => {
    const { calls } = await runXhr('https://www.instagram.com/api/v1/media/1/info/')
    expect(calls[0].headers.Cookie).toContain('SECRET')
  })

  it('never reach this machine or the local network', async () => {
    const targets = [
      'http://127.0.0.1:3100/api/status', 'http://localhost:9222/json', 'http://192.168.1.1/',
      'http://[::1]:3100/', 'http://2130706433:3100/', 'file:///C:/Users/x/notes.txt',
    ]
    for (const url of targets) {
      const { calls } = await runXhr(url)
      expect(calls, url).toHaveLength(0)
    }
  })
})

describe('a public URL that leads somewhere private', () => {
  const publicDns = async (): Promise<string[]> => ['93.184.216.34']

  it('is not followed when it redirects to this machine', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', async (u: string) => {
      seen.push(String(u))
      return { status: 302, headers: new Headers({ location: 'http://127.0.0.1:3100/api/status' }) }
    })
    await expect(guardedFetch('https://public.example/go', {}, publicDns)).rejects.toThrow(/blocked/)
    expect(seen).toEqual(['https://public.example/go'])
  })

  it('is refused when its name resolves to this machine or the LAN', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', async (u: string) => { seen.push(String(u)); return { status: 200, headers: new Headers() } })
    for (const address of ['127.0.0.1', '192.168.1.20', '::1', '::ffff:10.0.0.5', '169.254.169.254']) {
      await expect(guardedFetch('https://rebind.example/', {}, async () => [address]), address).rejects.toThrow(/blocked/)
    }
    expect(seen).toEqual([])
    expect(isPrivateAddress('93.184.216.34')).toBe(false)
  })

  it('is refused when its name does not resolve at all', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', async (u: string) => { seen.push(String(u)); return { status: 200, headers: new Headers() } })
    const failing = async (): Promise<string[]> => { throw new Error('ENOTFOUND') }
    await expect(guardedFetch('https://nowhere.example/', {}, failing)).rejects.toThrow(/blocked/)
    expect(seen).toEqual([])
  })

  it('keeps the method on a redirect the way a browser does', async () => {
    const seen: Array<{ url: string; method: string | undefined }> = []
    const answer = (status: number) => async (u: string, init: { method?: string }) => {
      seen.push({ url: String(u), method: init.method })
      return String(u).endsWith('/start')
        ? { status, headers: new Headers({ location: 'https://public.example/end' }) }
        : { status: 200, headers: new Headers() }
    }
    vi.stubGlobal('fetch', answer(302))
    await guardedFetch('https://public.example/start', { method: 'PUT', body: 'x' }, publicDns)
    vi.stubGlobal('fetch', answer(302))
    await guardedFetch('https://public.example/start', { method: 'POST', body: 'x' }, publicDns)
    expect(seen.map((s) => s.method)).toEqual(['PUT', 'PUT', 'POST', undefined])
  })

  it('drops the session cookie when a redirect leaves Instagram', async () => {
    const seen: Array<{ url: string; cookie: string | undefined }> = []
    vi.stubGlobal('fetch', async (u: string, init: { headers: Record<string, string> }) => {
      seen.push({ url: String(u), cookie: init.headers.Cookie })
      return String(u).includes('instagram.com')
        ? { status: 302, headers: new Headers({ location: 'https://elsewhere.example/x' }) }
        : { status: 200, headers: new Headers() }
    })
    await guardedFetch('https://www.instagram.com/p/1/', { headers: { Cookie: 'sessionid=SECRET' } }, publicDns)
    expect(seen).toEqual([
      { url: 'https://www.instagram.com/p/1/', cookie: 'sessionid=SECRET' },
      { url: 'https://elsewhere.example/x', cookie: undefined },
    ])
  })
})

describe('guards', () => {
  it('judge Instagram by hostname', () => {
    expect(isInstagramUrl('https://i.instagram.com/x')).toBe(true)
    expect(isInstagramUrl('https://evil.example/instagram.com')).toBe(false)
    expect(isFetchAllowed('https://greasyfork.org/scripts/1.js')).toBe(true)
    expect(isFetchAllowed('http://localhost./')).toBe(false)
  })

  it('keep saved files inside the download folder', () => {
    const dir = path.resolve('Downloads', 'ClaudeBot')
    const names = ['..\\..\\Startup\\x.bat', '../../x.sh', 'C:\\Temp\\x.dll', 'a.mp4:hidden', 'CON', '..', '', '/etc/hosts']
    for (const name of names) {
      const safe = safeDownloadName(name)
      const full = path.resolve(dir, safe)
      expect(path.dirname(full), name).toBe(dir)
      expect(safe, name).not.toMatch(/[:\\/]/)
    }
    expect(safeDownloadName('video 01.mp4')).toBe('video 01.mp4')
  })
})
