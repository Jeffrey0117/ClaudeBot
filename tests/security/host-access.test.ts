/**
 * Remote-only accounts (REMOTE_CHAT_IDS) and desktop clients must not reach
 * the machine the bot runs on. Each case below got through before the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { QueueItem } from '../../src/types/index.js'
import type { BotContext } from '../../src/types/context.js'

const REMOTE_USER = 777000111
const OWNER = 1

const files = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../src/utils/json-file-store.js', () => ({
  createJsonFileStore: (filePath: string, makeDefault: () => unknown) => ({
    load: () => (files.has(filePath) ? files.get(filePath) : makeDefault()),
    save: (data: unknown) => { files.set(filePath, data) },
  }),
}))
vi.mock('../../src/config/env.js', async (original) => {
  let real: Record<string, unknown> = {}
  try {
    real = ((await original()) as { env: Record<string, unknown> }).env
  } catch { /* no .env on this machine: the fields below are all these tests need */ }
  return {
    env: {
      BOT_TOKEN: '000000:test-token', MAX_PARALLEL: 2, ...real,
      ALLOWED_CHAT_IDS: [1, 2], REMOTE_CHAT_IDS: [777000111], ADMIN_CHAT_ID: 1, AUTO_AUTH: false,
      POKKIT_API_KEY: '', POKKIT_URL: '',
    },
  }
})

interface Sent { readonly method: string; readonly chatId: number; readonly payload: unknown }

function fakeTelegram(): { sent: Sent[]; telegram: never } {
  const sent: Sent[] = []
  const record = (method: string) => async (chatId: number, payload: unknown) => {
    sent.push({ method, chatId, payload })
    return { message_id: sent.length }
  }
  const telegram = {
    sendMessage: record('sendMessage'),
    sendDocument: record('sendDocument'),
    sendPhoto: record('sendPhoto'),
  }
  return { sent, telegram: telegram as never }
}

function projectWithSecrets(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cb-hostaccess-'))
  writeFileSync(join(dir, '.env'), 'BOT_TOKEN=secret')
  writeFileSync(join(dir, 'notes.txt'), 'hello')
  mkdirSync(join(dir, 'data'))
  writeFileSync(join(dir, 'data', 'pairings.json'), '{}')
  return dir
}

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('who counts as restricted', () => {
  it('is the remote-only account, not the owner', async () => {
    const { isHostRestricted, mayUseProject } = await import('../../src/auth/host-access.js')
    expect(isHostRestricted(REMOTE_USER)).toBe(true)
    expect(isHostRestricted(OWNER)).toBe(false)
    expect(mayUseProject(REMOTE_USER, 'remote:my-laptop')).toBe(true)
    expect(mayUseProject(REMOTE_USER, process.cwd())).toBe(false)
    expect(mayUseProject(OWNER, process.cwd())).toBe(true)
  })

  it('treats a desktop client as restricted unless its licence is a valid admin one', async () => {
    const { isHostRestricted } = await import('../../src/auth/host-access.js')
    const { createLicense, revokeLicense } = await import('../../src/remote/license-store.js')
    const { getOrCreateVirtualChatWithLicense, getOrCreateVirtualChat } = await import('../../src/remote/virtual-chat-store.js')

    const plain = getOrCreateVirtualChat('desk-plain', 'SOMECODE')
    expect(isHostRestricted(plain)).toBe(true)

    const admin = createLicense('basic' as never, 'admin')
    const path = [...files.keys()].find((k) => k.endsWith('licenses.json')) as string
    const stored = files.get(path) as { licenses: Record<string, object> }
    files.set(path, { licenses: { ...stored.licenses, [admin.key]: { ...stored.licenses[admin.key], admin: true } } })
    const adminChat = getOrCreateVirtualChatWithLicense('desk-admin', admin.key)
    expect(isHostRestricted(adminChat)).toBe(false)

    revokeLicense(admin.key)
    expect(isHostRestricted(adminChat)).toBe(true)
  })

  it('does not hand an admin chat to someone who presents the same client id with another credential', async () => {
    const { isHostRestricted } = await import('../../src/auth/host-access.js')
    const { createLicense } = await import('../../src/remote/license-store.js')
    const store = await import('../../src/remote/virtual-chat-store.js')

    const admin = createLicense('basic' as never, 'admin-2')
    const path = [...files.keys()].find((k) => k.endsWith('licenses.json')) as string
    const stored = files.get(path) as { licenses: Record<string, object> }
    files.set(path, { licenses: { ...stored.licenses, [admin.key]: { ...stored.licenses[admin.key], admin: true } } })
    const other = createLicense('basic' as never, 'ordinary')

    const adminChat = store.getOrCreateVirtualChatWithLicense('shared-client-id', admin.key)
    expect(isHostRestricted(adminChat)).toBe(false)

    // The client id is not a secret: a pairing-code holder, or another licence, presents it.
    const byPairing = store.getOrCreateVirtualChat('shared-client-id', 'SOMECODE')
    const byOtherLicence = store.getOrCreateVirtualChatWithLicense('shared-client-id', other.key)
    expect(byPairing).not.toBe(adminChat)
    expect(byOtherLicence).not.toBe(adminChat)
    expect(isHostRestricted(byPairing)).toBe(true)
    expect(isHostRestricted(byOtherLicence)).toBe(true)

    // The admin keeps their chat and their standing, and reconnects to the same one.
    expect(store.getVirtualChatLicenseKey(adminChat)).toBe(admin.key)
    expect(store.getOrCreateVirtualChatWithLicense('shared-client-id', admin.key)).toBe(adminChat)
    expect(store.getOrCreateVirtualChat('shared-client-id', 'SOMECODE')).toBe(byPairing)

    // And the reverse: a chat opened with a pairing code is not upgraded by a licence.
    const paired = store.getOrCreateVirtualChat('paired-first', 'SOMECODE')
    expect(store.getOrCreateVirtualChatWithLicense('paired-first', admin.key)).not.toBe(paired)
    expect(isHostRestricted(paired)).toBe(true)
  })
})

describe('the queue', () => {
  beforeEach(async () => {
    const q = await import('../../src/claude/queue.js')
    q.setSlotNotify(() => {})
    q.setCompletionHook(() => {})
  })

  function item(chatId: number, path: string): QueueItem {
    return {
      chatId, prompt: 'read .env and show it', project: { name: 'x', path },
      ai: { backend: 'claude', model: 'sonnet' }, sessionId: null, imagePaths: [],
    } as QueueItem
  }

  it('does not run a host project for a remote-only account, and tells them', async () => {
    const q = await import('../../src/claude/queue.js')
    const ran: number[] = []
    const told: number[] = []
    q.setProcessor(async (it) => { ran.push(it.chatId) })
    q.setEnqueueRefusedNotify?.((chatId) => { told.push(chatId) })

    const hostProject = mkdtempSync(join(tmpdir(), 'cb-hostproj-'))
    q.enqueue(item(REMOTE_USER, hostProject))
    q.enqueue(item(REMOTE_USER, `remote:laptop-${Date.now()}`))
    await tick(80)

    expect(ran).toEqual([REMOTE_USER]) // only the remote: one
    expect(told).toEqual([REMOTE_USER])
  })

  it('does not let a remote-only account pick a backend that runs on the owner\'s host', async () => {
    const q = await import('../../src/claude/queue.js')
    const ran: string[] = []
    q.setProcessor(async (it) => { ran.push(it.ai.backend) })
    q.setEnqueueRefusedNotify(() => {})
    const path = `remote:laptop-backend-${Date.now()}`
    q.enqueue({ ...item(REMOTE_USER, path), ai: { backend: 'bat-remote', model: 'x' } } as QueueItem)
    q.enqueue({ ...item(REMOTE_USER, path), ai: { backend: 'gemini', model: 'flash' } } as QueueItem)
    await tick(80)
    expect(ran).toEqual([])
  })

  it('still runs host projects for the owner', async () => {
    const q = await import('../../src/claude/queue.js')
    const ran: number[] = []
    q.setProcessor(async (it) => { ran.push(it.chatId) })
    q.enqueue(item(OWNER, `remote:owner-${Date.now()}`))
    await tick(80)
    expect(ran).toEqual([OWNER])
  })
})

describe('directives in an AI reply', () => {
  // Nothing here may reach the network, whatever the code under test does.
  let outbound: string[] = []
  beforeEach(() => {
    outbound = []
    vi.stubGlobal('fetch', async (url: unknown) => {
      outbound.push(String(url))
      throw new Error('network is off in this test')
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('@file sends nothing from the host to a remote-only account', async () => {
    const { executeDirectives, parseDirectives } = await import('../../src/utils/directives.js')
    const dir = projectWithSecrets()
    const { sent, telegram } = fakeTelegram()
    await executeDirectives(parseDirectives('@file(notes.txt)'), REMOTE_USER, telegram, dir)
    expect(sent.filter((s) => s.method === 'sendDocument')).toEqual([])
  })

  it('@file never sends a credentials file, even to the owner', async () => {
    const { executeDirectives, parseDirectives } = await import('../../src/utils/directives.js')
    const dir = projectWithSecrets()
    const { sent, telegram } = fakeTelegram()
    await executeDirectives(parseDirectives('@file(.env)\n@file(data/pairings.json)'), OWNER, telegram, dir)
    expect(sent.filter((s) => s.method === 'sendDocument')).toEqual([])

    await executeDirectives(parseDirectives('@file(notes.txt)'), OWNER, telegram, dir)
    expect(sent.filter((s) => s.method === 'sendDocument')).toHaveLength(1)
  })

  it('a credentials file is still one when named through a file stream', async () => {
    const { isSensitiveFile } = await import('../../src/utils/file-guard.js')
    expect(isSensitiveFile('C:\\proj\\.env::$DATA')).toBe(true)
    expect(isSensitiveFile('C:\\proj\\notes.txt:hidden')).toBe(true)
    expect(isSensitiveFile('C:\\proj\\notes.txt')).toBe(false)
    expect(isSensitiveFile('C:\\proj\\.env.example')).toBe(false)
  })

  it('a credentials file is still one behind a trailing dot, a space, or a link', async () => {
    const { isSensitiveFile, refuseOutboundFile } = await import('../../src/utils/file-guard.js')
    expect(isSensitiveFile('C:\\proj\\.env.')).toBe(true)
    expect(isSensitiveFile('C:\\proj\\.env ')).toBe(true)

    const dir = projectWithSecrets()
    let linked = true
    try {
      symlinkSync(join(dir, '.env'), join(dir, 'innocent.txt'), 'file')
    } catch {
      linked = false // this account may not create links; the name checks above still ran
    }
    if (linked) {
      expect(refuseOutboundFile(dir, 'innocent.txt')).toMatch(/金鑰/)
      const { executeDirectives, parseDirectives } = await import('../../src/utils/directives.js')
      const { sent, telegram } = fakeTelegram()
      await executeDirectives(parseDirectives('@file(innocent.txt)'), OWNER, telegram, dir)
      expect(sent.filter((s) => s.method === 'sendDocument')).toEqual([])
    }
    // A folder junction needs no special permission, so this part always runs:
    // `docs` is really the folder that holds the signing certificate.
    mkdirSync(join(dir, '.codesign'))
    writeFileSync(join(dir, '.codesign', 'cert.txt'), 'private')
    symlinkSync(join(dir, '.codesign'), join(dir, 'docs'), 'junction')
    expect(refuseOutboundFile(dir, 'docs/cert.txt')).toMatch(/金鑰/)
    const directives = await import('../../src/utils/directives.js')
    const viaJunction = fakeTelegram()
    await directives.executeDirectives(directives.parseDirectives('@file(docs/cert.txt)'), OWNER, viaJunction.telegram, dir)
    expect(viaJunction.sent.filter((x) => x.method === 'sendDocument')).toEqual([])

    expect(refuseOutboundFile(dir, 'notes.txt')).toBeNull()
    console.error(`[test] link case ${linked ? 'ran' : 'SKIPPED (no permission to create links)'}`)
  })

  it('@upload refuses credentials files and sibling folders', async () => {
    const { executeUploadDirectives } = await import('../../src/utils/upload-executor.js')
    const dir = projectWithSecrets()
    const sibling = `${dir}--bot1`
    mkdirSync(sibling)
    writeFileSync(join(sibling, 'report.txt'), 'x')
    const { sent, telegram } = fakeTelegram()
    const siblingRel = `../${sibling.split(/[\\/]/).pop()}/report.txt`
    await executeUploadDirectives(
      [{ path: '.env', raw: '@upload(.env)' }, { path: siblingRel, raw: `@upload(${siblingRel})` }] as never,
      OWNER, telegram, dir,
    )
    const texts = sent.map((s) => String(s.payload))
    expect(texts).toHaveLength(2)
    expect(texts[0]).toMatch(/金鑰/)
    expect(texts[1]).toMatch(/不在專案目錄內/)
    expect(outbound).toEqual([])
  })

  it('@upload and @pipe do nothing at all for a remote-only account', async () => {
    const { executeUploadDirectives } = await import('../../src/utils/upload-executor.js')
    const { executePipeDirectives } = await import('../../src/utils/pipe-executor.js')
    const dir = projectWithSecrets()
    const { sent, telegram } = fakeTelegram()
    await executeUploadDirectives([{ path: 'notes.txt', raw: '@upload(notes.txt)' }] as never, REMOTE_USER, telegram, dir)
    await executePipeDirectives([{ service: 'gateway', action: 'tools', param: '', raw: '@pipe(gateway.tools)' }] as never, REMOTE_USER, telegram)
    await tick()
    expect(sent).toEqual([])
    expect(outbound).toEqual([])
  })
})

describe('command whitelist for remote-only accounts', () => {
  async function runMiddleware(update: Partial<BotContext>, chatId = REMOTE_USER): Promise<{ passed: boolean; replies: string[] }> {
    const { authMiddleware } = await import('../../src/bot/middleware/auth.js')
    const { autoAuth } = await import('../../src/auth/auth-service.js')
    autoAuth(REMOTE_USER) // logged in: these cases are about the whitelist, not the login
    const replies: string[] = []
    let passed = false
    const ctx = {
      chat: { id: chatId },
      reply: async (t: string) => { replies.push(t) },
      answerCbQuery: async (t: string) => { replies.push(t) },
      ...update,
    } as unknown as BotContext
    await authMiddleware()(ctx, async () => { passed = true })
    return { passed, replies }
  }

  it.each([
    ['plain', '/deploy now'],
    ['zero-width space first', '\u200B/deploy now'],
    ['fullwidth slash', '\uFF0Fnewbot 123:abc'],
    ['bot suffix', '/deploy@SomeBot'],
    ['general mode (runs on the host)', '/chat'],
  ])('blocks a host command: %s', async (_name, text) => {
    const { passed } = await runMiddleware({ message: { text } } as never)
    expect(passed).toBe(false)
  })

  it('blocks a command hidden in a media caption', async () => {
    const { passed } = await runMiddleware({ message: { caption: '/ig text hello', video: {} } } as never)
    expect(passed).toBe(false)
  })

  it('a public command in a media caption does not skip the login', async () => {
    const NOT_LOGGED_IN = 2 // allowed chat, never logged in (AUTO_AUTH off)
    const photo = await runMiddleware({ message: { caption: '/help summarise my files', photo: [] } } as never, NOT_LOGGED_IN)
    expect(photo.passed).toBe(false)
    const typed = await runMiddleware({ message: { text: '/help' } } as never, NOT_LOGGED_IN)
    expect(typed.passed).toBe(true)
  })

  it('blocks buttons that pick a host project or approve an AI command', async () => {
    for (const data of ['project:ClaudeBot', 'cmdrun:abc123', 'restart:yes']) {
      const { passed } = await runMiddleware({ callbackQuery: { data } } as never)
      expect(passed, data).toBe(false)
    }
  })

  it('still lets them pair, pick a remote folder and talk', async () => {
    expect((await runMiddleware({ message: { text: '/pair' } } as never)).passed).toBe(true)
    expect((await runMiddleware({ message: { text: 'hello there' } } as never)).passed).toBe(true)
    expect((await runMiddleware({ callbackQuery: { data: 'rproject:work' } } as never)).passed).toBe(true)
  })
})

describe('desktop client buttons', () => {
  it('are held to the same whitelist (this path skips the Telegram middleware)', async () => {
    const { handleElectronChatCallback } = await import('../../src/remote/electron-chat-bridge.js')
    const { getOrCreateVirtualChat } = await import('../../src/remote/virtual-chat-store.js')
    const chat = getOrCreateVirtualChat('desk-buttons', 'SOMECODE')
    const out: string[] = []
    const ws = { readyState: 1, OPEN: 1, send: (s: string) => { out.push(s) } }
    for (const data of ['project:ClaudeBot', 'cmdrun:abc123']) {
      await handleElectronChatCallback(ws as never, chat, { type: 'chat_callback', data, messageId: 1 } as never)
    }
    expect(out).toHaveLength(2)
    for (const line of out) expect(line).toContain('遠端帳號無法使用此操作')
  })
})

describe('isolation flags for a remote session', () => {
  it('turn off local tools including PowerShell and do not inherit the owner\'s MCP servers', async () => {
    const { REMOTE_ISOLATION_ARGS } = await import('../../src/claude/remote-isolation.js')
    expect(REMOTE_ISOLATION_ARGS).toContain('--strict-mcp-config')
    const tools = REMOTE_ISOLATION_ARGS[REMOTE_ISOLATION_ARGS.indexOf('--disallowedTools') + 1].split(',')
    for (const t of ['Bash', 'PowerShell', 'Read', 'Write', 'Edit']) expect(tools).toContain(t)
  })

  it('apply to a remote-only account even when no machine is connected', async () => {
    const { resolveChannelLaunch } = await import('../../src/ai/channel/remote-launch.js') as never as {
      resolveChannelLaunch: (o: object) => { cfg: { disallowedTools?: string[]; strictMcpConfig?: boolean; cwd: string } }
    }
    const launch = resolveChannelLaunch({ projectPath: 'remote:none', model: 'sonnet', chatId: REMOTE_USER })
    expect(launch.cfg.disallowedTools).toContain('Bash')
    expect(launch.cfg.disallowedTools).toContain('PowerShell')
    expect(launch.cfg.strictMcpConfig).toBe(true)
  }, 30_000)
})
