/**
 * Drives the Flaude bridge without Telegram and without the bot: fake updates in, a fake sender out,
 * against a real Flaude. For checking the bridge end to end on a test copy of Flaude.
 *
 *   FLAUDE_DOOR_URL=http://127.0.0.1:4499 FLAUDE_DATA_DIR=<its data folder> node --import tsx scripts/flaude-harness.ts "one short sentence"
 *
 * It starts ONE new chat conversation in that Flaude and says the sentence in it (one real turn).
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createDoorClient } from '../src/flaude/door-client.js'
import { createRouteStore, routeKey } from '../src/flaude/routes.js'
import { createFlaudeRunner } from '../src/flaude/runner.js'
import { createBridge, type Outgoing } from '../src/flaude/bridge.js'
import type { AIResult } from '../src/ai/types.js'

const CHAT = 4242
const out = (line: string): void => { process.stdout.write(`${line}\n`) }
const shown = (who: string, message: Outgoing): void => {
  out(`[sender → ${who}] ${message.text.replace(/\n/g, '\n    ')}`)
  for (const row of message.buttons ?? []) out(`    ${row.map((button) => `[${button.text} | ${button.data}]`).join(' ')}`)
}

function make(base: string, dataDir: string) {
  const door = createDoorClient({ base, tokenFile: join(dataDir, 'door.token'), timeoutMs: 5000 })
  const routes = createRouteStore()
  const runner = createFlaudeRunner({ door, routes, readImage: () => null })
  const selection: string[] = []
  const bridge = createBridge({
    door, routes, runner, notifyChat: CHAT, upTtlMs: 0,
    sender: { send: async (chatId, message) => shown(`chat ${chatId}`, message) },
    select: () => { selection.push('flaude') },
    restore: () => { selection.push('as before') },
    current: () => ({ project: null, ai: { backend: 'auto', model: 'sonnet' } }),
  })
  return { door, routes, runner, bridge, selection }
}

/** One text update, as the bot's queue would run it: through the gate, then the runner. */
function say(t: ReturnType<typeof make>, text: string): Promise<AIResult> {
  return new Promise((resolve, reject) => {
    let pieces = 0
    t.runner.run({
      prompt: text, projectPath: routeKey(CHAT), model: 'door', sessionId: null, imagePaths: [], chatId: CHAT,
      onTextDelta: (_delta, accumulated) => { pieces += 1; out(`[draft #${pieces}] ${accumulated.replace(/\n/g, ' ').slice(0, 100)}`) },
      onToolUse: () => {},
      onResult: resolve,
      onError: (error) => reject(new Error(error)),
    })
  })
}

async function main(): Promise<void> {
  const base = process.env.FLAUDE_DOOR_URL ?? 'http://127.0.0.1:4499'
  const dataDir = process.env.FLAUDE_DATA_DIR ?? join(homedir(), '.flaude')
  const sentence = process.argv[2] ?? '只回一句話：橋通了。'
  const t = make(base, dataDir)
  t.bridge.start()

  out('--- update: /flaude')
  shown('reply', await t.bridge.picker(CHAT))
  out('--- update: button fl:new')
  shown('reply', (await t.bridge.onCallback(CHAT, undefined, 'fl:new')) ?? { text: '(nothing)' })
  out(`--- update: text "${sentence}"`)
  out(`gate: ${await t.bridge.gate(CHAT, undefined, { onFlaude: true, defaultOn: false })}`)
  const result = await say(t, sentence)
  out(`[final] ${result.resultText}`)
  out(`(conversation ${result.sessionId}, ${result.durationMs} ms, cancelled ${result.cancelled})`)
  out('--- update: /today')
  shown('reply', await t.bridge.today(''))
  t.bridge.stop()

  out('--- the same chat when Flaude is not running (a port nothing listens on)')
  const down = make('http://127.0.0.1:9', dataDir)
  down.routes.set(routeKey(CHAT), { conv: result.sessionId, project: '', name: 'x', prev: null })
  out(`gate: ${await down.bridge.gate(CHAT, undefined, { onFlaude: true, defaultOn: false })} → selection ${down.selection.join(',')}`)
}

main().then(() => process.exit(0), (err: unknown) => { process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`); process.exit(1) })
