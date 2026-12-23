/**
 * Pins what one turn through the queue processor does, in order: which
 * Telegram calls go out, and when the side effects (auto-commit, directives,
 * @cmd, digest storage, quota settle) happen relative to them.
 *
 * The order is the contract here. The answer goes out before git runs, buttons
 * land below the answer, @cmd runs last, and the digest is stored only after
 * @cmd so `@cmd(/ctx)` still reads the previous one. Every edge of the module
 * is replaced so that the whole sequence is recorded in one list.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { QueueItem } from '../../src/types/index.js'
import type { AIRunOptions, AIResult } from '../../src/ai/types.js'

interface Task { project: { name: string; path: string } | null; projectName: string; prompt: string; raw: string }

const st = vi.hoisted(() => ({
  events: [] as string[],
  processor: null as null | ((item: unknown) => Promise<void>),
  lockNotify: null as null | ((chatId: number, project: string, holder: string) => void),
  slotNotify: null as null | ((chatId: number, project: string, ahead: number) => void),
  runOpts: null as unknown,
  nextId: 100,
  autoCommit: false,
  tidbits: false,
  tidbit: { type: 'text', content: 'did you know' } as unknown,
  commitResult: null as unknown,
  images: [] as string[],
  tasks: [] as unknown[],
  hostRestricted: false,
  licenseKey: null as string | null,
  allot: undefined as Record<string, unknown> | undefined,
  draftId: null as number | null,
  finalizeFails: false,
  suggestions: [] as string[],
  shouldRotate: false,
  sessionId: 'sess-1' as string | null,
  expiryNotice: false,
  needsReminder: false,
  growth: 0,
  hookWarnings: [] as string[],
  fail: {} as Record<string, (args: unknown[]) => boolean>,
}))

/** Elapsed seconds differ run to run; everything else must match exactly. */
const log = (line: string): void => { st.events.push(line.replace(/\d+\.\d\u{79D2}/gu, 'N\u{79D2}')) }

vi.mock('../../src/config/env.js', () => ({
  env: {
    BOT_TOKEN: '000000:test-token',
    PROJECTS_BASE_DIR: [],
    get TIDBITS_ENABLED() { return st.tidbits },
    get AUTO_COMMIT() { return st.autoCommit },
  },
}))
vi.mock('../../src/claude/queue.js', () => ({
  setProcessor: (fn: (item: unknown) => Promise<void>) => { st.processor = fn },
  setLockNotify: (fn: typeof st.lockNotify) => { st.lockNotify = fn },
  setSlotNotify: (fn: typeof st.slotNotify) => { st.slotNotify = fn },
  enqueue: (item: QueueItem) => log(`enqueue ${item.project.name} session=${item.sessionId} "${item.prompt}"`),
}))
vi.mock('../../src/ai/registry.js', () => ({
  getRunner: (backend: string) => ({
    backend,
    run: (opts: AIRunOptions) => {
      st.runOpts = opts
      log(`runner.run backend=${backend} model=${opts.model} session=${opts.sessionId}`)
    },
  }),
  cancelAnyRunning: () => { log('cancelAnyRunning'); return true },
}))
vi.mock('../../src/bot/bot.js', () => ({
  getCoreCommandHandler: (name: string) =>
    name === 'status'
      ? async (c: { fake: string }) => { log(`core-command ${c.fake}`) }
      : name === 'boom'
        ? async () => { throw new Error('handler exploded') }
        : null,
}))
vi.mock('../../src/plugins/loader.js', () => ({
  dispatchPluginCommand: async (name: string) => { log(`plugin-command ${name}`) },
  isPluginCommand: (name: string) => name === 'vault',
  getPluginModule: (name: string) => (name === 'allot' ? st.allot : undefined),
  dispatchOutputHooks: async (text: string) => {
    log('output-hooks')
    return { text, warnings: st.hookWarnings }
  },
}))
vi.mock('../../src/plugins/cost/index.js', () => ({
  recordCost: (e: { project: string; toolCount: number; costUsd: number }) =>
    log(`recordCost ${e.project} tools=${e.toolCount} cost=${e.costUsd}`),
}))
vi.mock('../../src/plugins/stats/activity-logger.js', () => ({
  recordActivity: (e: { type: string; promptLength: number }) =>
    log(`recordActivity ${e.type} promptLength=${e.promptLength}`),
}))
vi.mock('../../src/ai/session-store.js', () => ({
  getAISessionId: () => st.sessionId,
  shouldRotateSession: () => st.shouldRotate,
  rotateSession: (backend: string) => { log(`rotateSession ${backend}`); return 7 },
  setSessionTokens: (_b: string, _p: string, n: number) => log(`setSessionTokens ${n}`),
  needsNewReminder: () => st.needsReminder,
  markNewReminded: () => log('markNewReminded'),
  consumeExpiryNotice: () => st.expiryNotice,
  getReminderFacts: () => ({ turns: 12, growth: st.growth }),
  getSessionGrowth: () => st.growth,
}))
vi.mock('../../src/bot/state.js', () => ({ getActiveMachine: () => 'machine-a' }))
vi.mock('../../src/utils/suggestion-generator.js', () => ({
  generateSuggestions: async () => st.suggestions,
}))
vi.mock('../../src/bot/suggestion-store.js', () => ({
  setSuggestions: (_c: number, _p: string, s: string[]) => log(`setSuggestions ${s.join('|')}`),
}))
vi.mock('../../src/bot/choice-store.js', () => ({
  setChoices: (_c: number, _p: string, v: string[]) => log(`setChoices ${v.join('|')}`),
}))
vi.mock('../../src/ai/router.js', () => ({
  autoRoute: () => ({ backend: 'claude', model: 'routed' }),
}))
vi.mock('../../src/dashboard/runner-tracker.js', () => ({
  setActiveRunner: (_p: string, info: { backend: string; machine?: string }) =>
    log(`setActiveRunner backend=${info.backend} machine=${info.machine}`),
  updateRunnerTool: (_p: string, tool: string) => log(`updateRunnerTool ${tool}`),
  removeActiveRunner: () => log('removeActiveRunner'),
}))
vi.mock('../../src/dashboard/response-broker.js', () => ({
  emitResponseChunk: (id: string, delta: string) => log(`emitChunk ${id} "${delta}"`),
  emitResponseComplete: (id: string, text: string, botId: string, cost: number) =>
    log(`emitComplete ${id} bot=${botId} cost=${cost} "${text}"`),
  emitResponseError: (id: string, error: string) => log(`emitError ${id} "${error}"`),
}))
vi.mock('../../src/config/bot-id.js', () => ({ deriveBotId: () => 'bot1' }))
vi.mock('../../src/bot/last-response-store.js', () => ({
  setLastResponse: (_p: string, text: string) => log(`setLastResponse "${text}"`),
}))
vi.mock('../../src/bot/context-digest-store.js', async (original) => ({
  ...(await original<typeof import('../../src/bot/context-digest-store.js')>()),
  setContext: (_p: string, text: string, digest: { status: string } | null) =>
    log(`setContext digest=${digest?.status ?? 'none'} "${text}"`),
}))
vi.mock('../../src/bot/memory-consolidator.js', () => ({
  recordResponse: () => log('recordResponse'),
}))
vi.mock('../../src/bot/task-store.js', () => ({
  recordTurn: (_p: string, digest: { status: string }) => log(`recordTurn ${digest.status}`),
}))
vi.mock('../../src/utils/auto-commit.js', () => ({
  autoCommitAndPush: async () => { log('autoCommitAndPush'); return st.commitResult },
}))
vi.mock('../../src/bot/cloudpipe-deploy-report.js', () => ({
  reportCloudPipeDeploy: async () => { log('reportCloudPipeDeploy') },
}))
vi.mock('../../src/bot/draft-sender.js', () => ({
  draftKeyFor: (chatId: number, projectPath: string, threadId?: number) => `${chatId}|${projectPath}|${threadId ?? ''}`,
  startDraft: async (_t: unknown, _c: number, _k: string, text: string) => { log(`startDraft "${text}"`); return st.draftId },
  updateDraft: async (_t: unknown, _c: number, _k: string, text: string) => { log(`updateDraft "${text}"`) },
  finalizeDraft: async (_t: unknown, _c: number, _k: string, text: string) => {
    log(`finalizeDraft "${text}"`)
    if (st.finalizeFails) throw new Error('finalize failed')
  },
  cancelDraft: () => log('cancelDraft'),
  hasDraft: () => false,
}))
vi.mock('../../src/remote/virtual-chat-store.js', () => ({
  isVirtualChat: () => false,
  getVirtualChatLicenseKey: () => st.licenseKey,
}))
vi.mock('../../src/remote/license-store.js', () => ({
  settleLicense: (key: string, turns: number) => log(`settleLicense ${key} turns=${turns}`),
}))
vi.mock('../../src/auth/host-access.js', () => ({ isHostRestricted: () => st.hostRestricted }))
vi.mock('../../src/utils/image-downloader.js', () => ({
  cleanupImage: (p: string) => log(`cleanupImage ${p}`),
}))
vi.mock('../../src/utils/image-detector.js', () => ({ detectImagePaths: () => st.images }))
vi.mock('../../src/utils/idle-tidbits.js', () => ({
  getRandomTidbit: async () => st.tidbit,
}))
vi.mock('../../src/utils/fake-context.js', () => ({
  createFakeContext: (o: { commandText: string }) => ({ fake: o.commandText }),
}))
vi.mock('../../src/bot/cmd-guard.js', async (original) => ({
  ...(await original<typeof import('../../src/bot/cmd-guard.js')>()),
  registerPendingCmd: (name: string) => { log(`registerPendingCmd ${name}`); return 'guard1' },
}))
vi.mock('../../src/utils/cross-project-parser.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/cross-project-parser.js')>()),
  parseCrossProjectTasks: () => st.tasks,
}))
vi.mock('../../src/utils/directives.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/directives.js')>()),
  executeDirectives: async (d: readonly { type: string }[]) => { log(`executeDirectives ${d.map((x) => x.type).join(',')}`) },
}))
vi.mock('../../src/utils/pipe-executor.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/pipe-executor.js')>()),
  executePipeDirectives: async (d: readonly unknown[]) => { log(`executePipeDirectives ${d.length}`) },
}))
vi.mock('../../src/utils/upload-executor.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/upload-executor.js')>()),
  executeUploadDirectives: async (d: readonly unknown[]) => { log(`executeUploadDirectives ${d.length}`) },
}))
vi.mock('../../src/utils/page-executor.js', async (original) => ({
  ...(await original<typeof import('../../src/utils/page-executor.js')>()),
  executePageDirectives: async (d: readonly unknown[]) => { log(`executePageDirectives ${d.length}`) },
}))

const { setupQueueProcessor } = await import('../../src/bot/queue-processor.js')

// --- Fakes ---

/** Elapsed seconds differ run to run; everything else must match exactly. */
const stable = (text: string): string => text.replace(/\d+\.\d\u{79D2}/gu, 'N\u{79D2}')

function describeExtra(extra: unknown): string {
  if (!extra || typeof extra !== 'object') return ''
  const e = extra as Record<string, unknown>
  const parts: string[] = []
  if (e.parse_mode) parts.push(`mode=${String(e.parse_mode)}`)
  if (e.disable_notification) parts.push('silent')
  if (e.caption) parts.push(`caption=${String(e.caption)}`)
  const markup = e.reply_markup as { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined
  if (markup?.inline_keyboard) {
    parts.push(`buttons=${markup.inline_keyboard.map((row) => row.map((b) => `${b.text}>${b.callback_data}`).join(',')).join('/')}`)
  }
  return parts.length > 0 ? ` {${parts.join(' ')}}` : ''
}

function fakeTelegram(): never {
  const call = (method: string, args: unknown[], line: string): { message_id: number } => {
    log(`tg.${method} ${stable(line)}`)
    if (st.fail[method]?.(args)) throw new Error(`${method} failed`)
    return { message_id: ++st.nextId }
  }
  return {
    sendMessage: async (chatId: number, text: string, extra?: unknown) =>
      call('sendMessage', [chatId, text, extra], `${chatId} "${text}"${describeExtra(extra)}`),
    editMessageText: async (chatId: number, messageId: number, _inline: undefined, text: string, extra?: unknown) =>
      call('editMessageText', [chatId, messageId, text, extra], `${chatId} #${messageId} "${text}"${describeExtra(extra)}`),
    deleteMessage: async (chatId: number, messageId: number) =>
      call('deleteMessage', [chatId, messageId], `${chatId} #${messageId}`),
    sendChatAction: async (chatId: number, action: string) =>
      call('sendChatAction', [chatId, action], `${chatId} ${action}`),
    sendPhoto: async (chatId: number, _photo: unknown, extra?: unknown) =>
      call('sendPhoto', [chatId, extra], `${chatId}${describeExtra(extra)}`),
    sendAudio: async (chatId: number) => call('sendAudio', [chatId], `${chatId}`),
  } as never
}

/** The same line on every machine: no project folder, no OS path separator after it. */
const portable = (line: string): string =>
  line.split(projectDir).join('<project>').replace(/<project>[\\/]/g, '<project>/')

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15))

let projectDir = ''
let imageA = ''
let imageB = ''

beforeAll(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'qp-project-'))
  writeFileSync(join(projectDir, 'CLAUDE.md'), '# test')
  imageA = join(projectDir, 'a.png')
  imageB = join(projectDir, 'b.png')
  writeFileSync(imageA, 'x')
  writeFileSync(imageB, 'x')
  setupQueueProcessor({ telegram: fakeTelegram() } as never)
})

beforeEach(() => {
  Object.assign(st, {
    events: [], nextId: 100, runOpts: null, autoCommit: false, tidbits: false,
    tidbit: { type: 'text', content: 'did you know' }, commitResult: null, images: [], tasks: [],
    hostRestricted: false, finalizeFails: false, licenseKey: null, allot: undefined, draftId: null, suggestions: [],
    shouldRotate: false, sessionId: 'sess-1', expiryNotice: false, needsReminder: false,
    growth: 0, hookWarnings: [], fail: {},
  })
})

function item(over: Partial<QueueItem> = {}): QueueItem {
  return {
    chatId: 42,
    prompt: 'do the thing',
    project: { name: 'proj', path: projectDir },
    ai: { backend: 'claude', model: 'sonnet' },
    sessionId: 'stale-session',
    imagePaths: [],
    ...over,
  }
}

function result(resultText: string, over: Partial<AIResult> = {}): AIResult {
  return {
    backend: 'claude', model: 'sonnet', sessionId: 'sess-1', costUsd: 0.0123,
    durationMs: 1500, cancelled: false, resultText, ...over,
  }
}

/** Run one queue item; `drive` plays the runner's callbacks. Returns the event list
 *  with the machine-specific project folder replaced. */
async function turn(
  queueItem: QueueItem,
  drive: (opts: AIRunOptions) => void | Promise<void>,
  options: { readonly immediate?: boolean } = {},
): Promise<string[]> {
  const done = st.processor!(queueItem)
  // The status message send is not awaited by the processor; a real runner
  // answers long after it has resolved.
  if (!options.immediate) await settle()
  await drive(st.runOpts as AIRunOptions)
  await done
  await settle()
  return st.events.map(portable)
}

// --- Tests ---

describe('queue processor: a turn that ends with an answer', () => {
  it('sends the answer with the run stats as its footer and removes the status message', async () => {
    const events = await turn(item(), (o) => o.onResult(result('All done.')))
    expect(events).toMatchSnapshot()
  })

  it('counts tools, records the context size and cleans up prompt images', async () => {
    const events = await turn(item({ imagePaths: ['C:/tmp/in.png'] }), (o) => {
      o.onToolUse('Read')
      o.onToolUse('Edit')
      o.onResult(result('Edited two files.', { contextTokens: 54321 }))
    })
    expect(events).toMatchSnapshot()
  })

  it('keeps the order: directives, answer, auto-commit, buttons, @cmd, digest', async () => {
    st.autoCommit = true
    st.commitResult = { filesChanged: 3, commitMessage: 'feat: x', pushed: true }
    st.growth = 45_000
    const text = [
      'Here is the answer.',
      '@cmd(/status)',
      '@cmd(/vault list)',
      '@cmd(/nosuch)',
      '@cmd(/boom)',
      '@cmd(/restart)',
      '@file(out.txt)',
      '@confirm(Go on?|yes|no)',
      '@pipe(monitor.status)',
      '@upload(pic.png)',
      '@page(site.html|Title)',
      '@run(other) build it',
      '',
      '[CTX]',
      'status: done',
      'summary: did it',
      '[/CTX]',
    ].join('\n')
    const events = await turn(item(), (o) => o.onResult(result(text)))
    expect(events).toMatchSnapshot()
  })

  it('reports a commit that could not be pushed, and one that stayed local', async () => {
    st.autoCommit = true
    st.commitResult = { filesChanged: 1, commitMessage: 'fix: y', pushed: false, pushError: 'rejected' }
    const failed = await turn(item(), (o) => o.onResult(result('ok')))
    expect(failed.filter((e) => e.includes('Auto-commit'))).toMatchSnapshot()

    st.events = []
    st.commitResult = { filesChanged: 1, commitMessage: 'fix: y', pushed: false }
    const local = await turn(item(), (o) => o.onResult(result('ok')))
    expect(local.filter((e) => e.includes('Auto-commit'))).toMatchSnapshot()
  })

  it('does not rotate on a done turn while the session has grown little', async () => {
    st.growth = 29_999
    const events = await turn(item(), (o) => o.onResult(result('x\n\n[CTX]\nstatus: done\nsummary: s\n[/CTX]')))
    expect(events.filter((e) => e.startsWith('rotateSession'))).toEqual([])
    expect(events).toContain('recordTurn done')
  })

  it('strips a [CTX] block whose status is not a valid one, and stores no digest', async () => {
    const events = await turn(item(), (o) => o.onResult(result('answer\n\n[CTX]\nstatus: weird\n[/CTX]')))
    expect(events).toMatchSnapshot()
  })

  it('edits the status message instead when there is no text to send', async () => {
    const events = await turn(item(), (o) => o.onResult(result('')))
    expect(events).toMatchSnapshot()
  })

  it('falls back to the accumulated text when the runner gives no result text', async () => {
    st.draftId = null
    const events = await turn(item(), async (o) => {
      await o.onTextDelta('partial ', 'partial ')
      await o.onTextDelta('answer', 'partial answer')
      o.onResult(result(''))
    })
    expect(events).toMatchSnapshot()
  })

  it('passes output-hook warnings on', async () => {
    st.hookWarnings = ['first warning', 'second warning']
    const events = await turn(item(), (o) => o.onResult(result('ok')))
    expect(events).toMatchSnapshot()
  })

  it('sends the plain text again when Telegram rejects the Markdown', async () => {
    st.fail.sendMessage = (args) => (args[2] as { parse_mode?: string } | undefined)?.parse_mode === 'Markdown'
      && String(args[1]).includes('broken')
    const events = await turn(item(), (o) => o.onResult(result('broken *markdown')))
    expect(events).toMatchSnapshot()
  })

  it('splits a long answer and puts the buttons on the last part only', async () => {
    const long = `${'line of text\n'.repeat(400)}\n要繼續嗎？`
    const events = await turn(item(), (o) => o.onResult(result(long)))
    const sends = events.filter((e) => e.startsWith('tg.sendMessage') && e.includes('line of text'))
    expect(sends.length).toBeGreaterThan(1)
    expect(sends.map((e) => e.length)).toMatchSnapshot()
    expect(sends.map((e) => /\{.*buttons=/.test(e))).toMatchSnapshot()
  })
})

describe('queue processor: choices, drafts and suggestions', () => {
  it('offers numbered options as buttons and remembers them', async () => {
    const text = '請選擇：\n1. 方案甲\n2. 方案乙\n3. 方案丙'
    const events = await turn(item(), (o) => o.onResult(result(text)))
    expect(events).toMatchSnapshot()
  })

  it('finalizes the streamed draft with the whole turn and sends buttons separately', async () => {
    st.draftId = 555
    const events = await turn(item({ threadId: 9 }), async (o) => {
      await o.onTextDelta('Working on it.\n', 'Working on it.\n')
      await o.onTextDelta('@cmd(/status)\n', '@cmd(/status)\n')
      await o.onTextDelta('請選擇：\n1. 甲\n2. 乙', '請選擇：\n1. 甲\n2. 乙')
      o.onResult(result('請選擇：\n1. 甲\n2. 乙'))
    })
    expect(events).toMatchSnapshot()
  })

  it('waits for a draft that is still starting when the result arrives', async () => {
    st.draftId = 556
    const events = await turn(item(), (o) => {
      void o.onTextDelta('quick', 'quick')
      o.onResult(result('quick'))
    })
    expect(events).toMatchSnapshot()
  })

  it('sends follow-up suggestions when the answer offers no choice', async () => {
    st.suggestions = ['run the tests', 'commit it']
    const events = await turn(item(), (o) => o.onResult(result('Finished.')))
    expect(events).toContain('setSuggestions run the tests|commit it')
    expect(events.filter((e) => e.includes('suggest:'))).toMatchSnapshot()
  })
})

describe('queue processor: who may reach the host', () => {
  it('sends pictures named in the answer and reports the ones that failed', async () => {
    st.images = [imageA, imageB, join(projectDir, 'missing.png')]
    st.fail.sendPhoto = (args) => String((args[1] as { caption: string }).caption).endsWith('b.png')
    const events = await turn(item(), (o) => o.onResult(result('see pictures')))
    expect(events).toMatchSnapshot()
  })

  it('sends no host pictures and runs no @cmd for a restricted chat', async () => {
    st.hostRestricted = true
    st.images = [imageA]
    const events = await turn(item(), (o) => o.onResult(result('look\n@cmd(/status)')))
    expect(events).toMatchSnapshot()
  })
})

describe('queue processor: delegation to another project', () => {
  it('reports an unknown project, refuses itself, and enqueues the rest', async () => {
    const tasks: Task[] = [
      { project: null, projectName: 'ghost', prompt: 'p'.repeat(160), raw: '' },
      { project: { name: 'proj', path: '' }, projectName: 'proj', prompt: 'self task', raw: '' },
      { project: { name: 'other', path: 'C:/code/other' }, projectName: 'other', prompt: 'q'.repeat(110), raw: '' },
    ]
    tasks[1] = { ...tasks[1], project: { name: 'proj', path: projectDir } }
    st.tasks = tasks
    const events = await turn(item({ ai: { backend: 'auto', model: 'x' } }), (o) => o.onResult(result('delegating')))
    expect(events).toMatchSnapshot()
  })
})

describe('queue processor: dashboard and remote items', () => {
  it('answers a dashboard command through the broker and sends nothing to Telegram', async () => {
    st.autoCommit = true
    st.commitResult = { filesChanged: 1, commitMessage: 'feat: z', pushed: true }
    const events = await turn(
      item({ chatId: 0, dashboardCommandId: 'dash-1' }),
      async (o) => {
        await o.onTextDelta('hi', 'hi')
        o.onResult(result('hi from dashboard'))
      },
    )
    expect(events.filter((e) => e.startsWith('tg.'))).toEqual([])
    expect(events).toMatchSnapshot()
  })

  it('settles the licence with the turns used for a remote item', async () => {
    st.licenseKey = 'LIC-1'
    const remote = item({ project: { name: 'remote', path: 'remote:pc' } })
    const events = await turn(remote, (o) => { o.onToolUse('Bash'); o.onResult(result('ok')) })
    expect(events).toContain('settleLicense LIC-1 turns=2')
    expect(events).toContain('setActiveRunner backend=claude machine=machine-a')
    expect(events.some((e) => e.includes('CLAUDE.md'))).toBe(false)
  })

  it('settles the allot quota when a remote item has no licence', async () => {
    st.allot = { settle: (c: number, t: number | undefined, turns: number) => log(`allot.settle ${c} ${t} ${turns}`) }
    const remote = item({ project: { name: 'remote', path: 'remote:pc' }, threadId: 3 })
    const events = await turn(remote, (o) => o.onResult(result('ok')))
    expect(events).toContain('allot.settle 42 3 1')
  })
})

describe('queue processor: a turn that ends with an error', () => {
  it('writes the error into the status message', async () => {
    const events = await turn(item(), (o) => o.onError('CLI crashed'))
    expect(events).toMatchSnapshot()
  })

  it('retries as plain text when the Markdown error edit is rejected', async () => {
    st.fail.editMessageText = (args) => (args[3] as { parse_mode?: string } | undefined)?.parse_mode === 'Markdown'
    const events = await turn(item(), (o) => o.onError('bad `tick'))
    expect(events).toMatchSnapshot()
  })

  it('finishes without a status message when the error comes first', async () => {
    const events = await turn(item(), (o) => o.onError('instant failure'), { immediate: true })
    expect(events).toMatchSnapshot()
  })

  it('tells allot about a rate limit and releases the reservation of a remote item', async () => {
    st.allot = {
      on429Detected: () => log('allot.on429Detected'),
      settle: (c: number, t: number | undefined, turns: number) => log(`allot.settle ${c} ${t} ${turns}`),
    }
    const remote = item({ project: { name: 'remote', path: 'remote:pc' } })
    const events = await turn(remote, (o) => o.onError('HTTP 429 Rate Limit'))
    expect(events).toContain('allot.on429Detected')
    expect(events).toContain('allot.settle 42 undefined 0')

    st.events = []
    st.licenseKey = 'LIC-2'
    const withLicence = await turn(remote, (o) => o.onError('rate limit reached'))
    expect(withLicence).toContain('settleLicense LIC-2 turns=0')
    expect(withLicence).toContain('allot.on429Detected')
  })

  it('reports a dashboard error through the broker only', async () => {
    const events = await turn(item({ chatId: 0, dashboardCommandId: 'dash-2' }), (o) => o.onError('nope'))
    expect(events).toMatchSnapshot()
  })

  it('ignores a result that arrives after the error', async () => {
    const events = await turn(item(), async (o) => {
      o.onError('first')
      await settle()
      o.onResult(result('late answer'))
    })
    expect(events.some((e) => e.includes('late answer'))).toBe(false)
  })

  it('still commits and finishes when sending the answer throws', async () => {
    st.autoCommit = true
    st.commitResult = null
    st.images = [imageA]
    st.tasks = null as never // makes the delegation step throw inside its own guard
    st.fail.deleteMessage = () => true
    const events = await turn(item(), (o) => o.onResult(result('ok')))
    expect(events).toMatchSnapshot()
  })
})

describe('queue processor: when delivering the answer itself fails', () => {
  it('commits what the turn changed, skips the later steps and still finishes', async () => {
    st.autoCommit = true
    st.commitResult = { filesChanged: 2, commitMessage: 'feat: w', pushed: true }
    st.draftId = 700
    st.finalizeFails = true
    const text = 'answer\n@cmd(/status)\n\n[CTX]\nstatus: done\nsummary: s\n[/CTX]'
    const events = await turn(item(), async (o) => {
      await o.onTextDelta('answer', 'answer')
      o.onResult(result(text))
    })
    expect(events).toMatchSnapshot()
    expect(events).toContain('autoCommitAndPush')
    expect(events.some((e) => e.startsWith('core-command') || e.startsWith('setContext'))).toBe(false)
    // The draft never got finalized, so finishing the turn drops it.
    expect(events.slice(-2)).toEqual(['removeActiveRunner', 'cancelDraft'])
  })
})

describe('queue processor: before the runner starts', () => {
  it('warns once about a project without CLAUDE.md', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'qp-bare-'))
    const bareItem = item({ project: { name: 'bare', path: bare } })
    const first = await turn(bareItem, (o) => o.onResult(result('')))
    expect(first.filter((e) => e.includes('CLAUDE.md'))).toMatchSnapshot()
    st.events = []
    const second = await turn(bareItem, (o) => o.onResult(result('')))
    expect(second.filter((e) => e.includes('CLAUDE.md'))).toEqual([])
  })

  it('rotates a full session and passes the fresh session id to the runner', async () => {
    st.shouldRotate = true
    st.sessionId = null
    st.expiryNotice = true
    const events = await turn(item({ ai: { backend: 'auto', model: 'x' } }), (o) => o.onResult(result('')))
    expect(events).toMatchSnapshot()
  })

  it('says so when the conversation has grown long, with and without a token figure', async () => {
    st.needsReminder = true
    st.growth = 45_000
    const withGrowth = await turn(item(), (o) => o.onResult(result('')))
    expect(withGrowth.filter((e) => e.includes('/new') || e === 'markNewReminded')).toMatchSnapshot()
    st.events = []
    st.growth = 0
    const without = await turn(item(), (o) => o.onResult(result('')))
    expect(without.filter((e) => e.includes('/new'))).toMatchSnapshot()
  })

  it('tells the user when the CLI session was stale and restarted', async () => {
    const events = await turn(item(), (o) => { o.onStaleRetry?.(); o.onResult(result('')) })
    expect(events.filter((e) => e.includes('session'))).toMatchSnapshot()
    st.events = []
    const dash = await turn(item({ chatId: 0 }), (o) => { o.onStaleRetry?.(); o.onResult(result('')) })
    expect(dash.filter((e) => e.startsWith('tg.'))).toEqual([])
  })

  it('announces waiting for a lock or a slot, except to the dashboard', () => {
    st.lockNotify!(42, 'proj', 'bot2')
    st.slotNotify!(42, 'proj', 2)
    st.lockNotify!(0, 'proj', 'bot2')
    st.slotNotify!(0, 'proj', 2)
    expect(st.events).toMatchSnapshot()
  })
})

describe('queue processor: while the runner is still working', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.spyOn(Math, 'random').mockReturnValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  /** Start a turn and leave it running; the caller moves the clock. */
  async function start(queueItem: QueueItem): Promise<{ opts: AIRunOptions; done: Promise<void> }> {
    const done = st.processor!(queueItem)
    await vi.advanceTimersByTimeAsync(1)
    return { opts: st.runOpts as AIRunOptions, done }
  }
  const seen = (): string[] => st.events.map(portable)

  it('keeps the status message current, at most once every five seconds', async () => {
    const { opts, done } = await start(item())
    opts.onToolUse('Read')
    opts.onToolUse('Edit')
    opts.onToolUse('Read')
    await vi.advanceTimersByTimeAsync(11_000)
    opts.onResult(result(''))
    await vi.advanceTimersByTimeAsync(20)
    await done
    expect(seen()).toMatchSnapshot()
  })

  it('reminds about /cancel after two minutes', async () => {
    const { opts, done } = await start(item())
    await vi.advanceTimersByTimeAsync(120_000)
    const reminders = seen().filter((e) => e.includes('/cancel'))
    expect(reminders).toMatchSnapshot()
    opts.onResult(result(''))
    await vi.advanceTimersByTimeAsync(20)
    await done
  })

  it('gives up after thirty minutes and says so', async () => {
    const { opts, done } = await start(item({ dashboardCommandId: 'dash-9' }))
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    await done
    // The timeout fires before that instant's status tick, so no "1800s" edit.
    expect(seen().some((e) => e.includes('1800s |'))).toBe(false)
    const events = seen().filter((e) => !e.startsWith('tg.sendChatAction') && !/\d+s \|/.test(e))
    expect(events).toMatchSnapshot()
    st.events = []
    opts.onResult(result('too late'))
    await vi.advanceTimersByTimeAsync(20)
    expect(st.events).toEqual([])
  })

  it('sends tidbits during a long wait and removes them when the turn ends', async () => {
    st.tidbits = true
    const { opts, done } = await start(item())
    await vi.advanceTimersByTimeAsync(15_000)
    st.tidbit = { type: 'audio', audioUrl: 'https://example.test/a.mp3', caption: 'c', title: 't' }
    await vi.advanceTimersByTimeAsync(30_000)
    opts.onResult(result(''))
    await vi.advanceTimersByTimeAsync(20)
    await done
    const events = seen().filter((e) => !e.startsWith('tg.sendChatAction') && !e.startsWith('tg.editMessageText'))
    expect(events).toMatchSnapshot()
    st.events = []
    await vi.advanceTimersByTimeAsync(120_000)
    expect(st.events).toEqual([])
  })

  it('sends no tidbits to the dashboard', async () => {
    st.tidbits = true
    const { opts, done } = await start(item({ chatId: 0 }))
    await vi.advanceTimersByTimeAsync(60_000)
    opts.onResult(result(''))
    await vi.advanceTimersByTimeAsync(20)
    await done
    expect(seen().filter((e) => e.startsWith('tg.'))).toEqual([])
  })
})
