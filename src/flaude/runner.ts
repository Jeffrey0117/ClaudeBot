/**
 * `flaude` AI backend: a turn is a sentence said in a Flaude conversation through its door, and the
 * answer is what the door's events bring back. Flaude owns the conversation (its memory, its
 * permissions, its relay); this only carries the sentence over and the answer back.
 */
import type { AIRunner, AIRunOptions, AIBackend } from '../ai/types.js'
import { DoorError, type Door, type DoorAnswer, type DoorAsk, type DoorConversation, type DoorEvent, type DoorImage } from './door-client.js'
import type { Route, RouteStore } from './routes.js'

const BACKEND = 'flaude' as AIBackend
const MAX_ACCUMULATED = 100_000
// A turn may wait a long time on the person (a permission asked on the phone).
const TURN_TIMEOUT_MS = 2 * 60 * 60_000
const STOP_GRACE_MS = 8000

interface ActiveRun {
  readonly key: string
  readonly options: AIRunOptions
  readonly startedAt: number
  conv: string
  sentence: string
  accumulated: string
  cancelled: boolean
  done: boolean
  /** Another turn was running there when this sentence was said: its text is not this chat's. */
  foreign: boolean
  /** Events that came before the door had answered the request that began the turn. */
  early: DoorEvent[]
  timer: ReturnType<typeof setTimeout> | null
}

export interface FlaudeRunnerDeps {
  readonly door: Door
  readonly routes: RouteStore
  readonly readImage: (path: string) => DoorImage | null
  /** False when the bridge is turned off in the settings: nothing is sent anywhere. */
  readonly enabled?: () => boolean
  readonly turnTimeoutMs?: number
  readonly stopGraceMs?: number
}

export type FlaudeRunner = AIRunner & {
  onDoorEvent(event: DoorEvent): void
  /** Whether a chat here is waiting on this conversation's answer right now. */
  isConvActive(conv: string): boolean
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Words in place of a button: a reason for no, or the reply to a question. */
export function wordsAnswer(conv: string, ask: DoorAsk, words: string): DoorAnswer {
  return ask.form === 'question'
    ? { conv, ask: ask.id, choice: 'allow', answers: ask.questions.map(() => [words]) }
    : { conv, ask: ask.id, choice: 'deny', text: words }
}

function explain(err: unknown): string {
  if (err instanceof DoorError) return `Flaude：${err.message}`
  return `Flaude 沒有回應（${err instanceof Error ? err.message.slice(0, 120) : String(err)}）。它在跑嗎？`
}

export function createFlaudeRunner({ door, routes, readImage, enabled = () => true, turnTimeoutMs = TURN_TIMEOUT_MS, stopGraceMs = STOP_GRACE_MS }: FlaudeRunnerDeps): FlaudeRunner {
  const active = new Map<string, ActiveRun>()

  function finish(run: ActiveRun, outcome: { answer: string } | { error: string }): void {
    if (run.done) return
    run.done = true
    if (run.timer) clearTimeout(run.timer)
    active.delete(run.key)
    if ('error' in outcome) { if (!run.cancelled) run.options.onError(outcome.error); else finishCancelled(run); return }
    run.options.onResult({ backend: BACKEND, model: run.options.model, sessionId: run.conv, costUsd: 0, durationMs: Date.now() - run.startedAt,
      cancelled: run.cancelled, resultText: outcome.answer })
  }

  function finishCancelled(run: ActiveRun): void {
    run.options.onResult({ backend: BACKEND, model: run.options.model, sessionId: run.conv, costUsd: 0, durationMs: Date.now() - run.startedAt, cancelled: true, resultText: run.accumulated })
  }

  /** Words typed while claude waits are its answer: a reason for no, or the reply to its question. */
  async function answerAsk(run: ActiveRun, now: DoorConversation, words: string): Promise<void> {
    const ask = now.ask
    if (!ask) return
    await door.answer(wordsAnswer(run.conv, ask, words))
    run.sentence = now.sentence
  }

  async function begin(run: ActiveRun, route: Route): Promise<void> {
    const images = run.options.imagePaths.map(readImage).filter((image): image is DoorImage => image !== null)
    try {
      if (!route.conv) {
        const made = await door.start({ text: run.options.prompt, ...(route.project ? { project: route.project } : {}), images })
        run.conv = made.conv
        // A Flaude from before the door named sentences: any turn's end is taken for this one's.
        run.sentence = made.id || 'unnamed'
        // Only while the chat is still on the route this began for: it may have chosen another meanwhile.
        if (routes.get(run.key) === route) routes.setConv(run.key, made.conv)
      } else {
        run.conv = route.conv
        const now = await door.conversation(route.conv)
        run.foreign = now.state === 'busy'
        if (now.ask) await answerAsk(run, now, run.options.prompt)
        else run.sentence = (await door.say({ conv: route.conv, text: run.options.prompt, images })).id || 'unnamed'
      }
    } catch (err) {
      if ((err as { status?: number }).status === 404 && route.conv) {
        routes.setConv(run.key, null)
        finish(run, { error: 'Flaude 裡那場對話不在了。再說一次會開一場新的，或用 /flaude 選別場。' })
      } else finish(run, { error: explain(err) })
      return
    }
    // Stopped before the door had said which conversation: it is stopped now.
    if (run.cancelled) door.stop(run.conv).catch(() => {})
    const waiting = run.early
    run.early = []
    waiting.forEach((event) => onRunEvent(run, event))
  }

  function onRunEvent(run: ActiveRun, event: DoorEvent): void {
    if (run.done) return
    if (!run.sentence) { run.early = run.early.concat(event); return }
    if (text(event.data.conv) !== run.conv) return
    if (event.type === 'answer') {
      if (run.foreign) return
      const piece = text(event.data.text)
      run.accumulated = (run.accumulated + piece).slice(-MAX_ACCUMULATED)
      run.options.onTextDelta(piece, run.accumulated)
    } else if (event.type === 'turn') {
      const sentence = text(event.data.sentence)
      // Another turn was running there (begun at the page): its end is not this sentence's answer.
      if (sentence && sentence !== run.sentence && !run.cancelled) { run.foreign = false; run.accumulated = ''; return }
      finish(run, { answer: text(event.data.answer) || run.accumulated })
    }
  }

  /** The stream came back: a turn that ended while it was down is read from the conversation. */
  async function catchUp(run: ActiveRun): Promise<void> {
    if (!run.conv || !run.sentence) return
    try {
      const now = await door.conversation(run.conv)
      if (now.sentence === run.sentence && (now.state === 'idle' || now.state === 'unread')) finish(run, { answer: now.answer || run.accumulated })
    } catch { /* still down: the next hello tries again */ }
  }

  return {
    backend: BACKEND,

    run(options: AIRunOptions): void {
      const key = options.projectPath
      if (!enabled()) { options.onError('Flaude 的門沒有設定（FLAUDE_DOOR_URL），這句沒有送出去。用 /projects 選回專案，或用 /chat。'); return }
      const route = routes.get(key)
      if (!route || route.off) { options.onError('還沒選 Flaude 的對話。用 /flaude 選一場，或開新的。'); return }
      if (active.has(key)) { options.onError('上一句還在跑，等它回完，或用 ! 開頭取消它。'); return }
      const run: ActiveRun = { key, options, startedAt: Date.now(), conv: '', sentence: '', accumulated: '', cancelled: false, done: false, foreign: false, early: [], timer: null }
      run.timer = setTimeout(() => finish(run, { error: 'Flaude 這一輪太久沒有結束，先不等了。它可能還在跑：用 /flaude 看。' }), turnTimeoutMs)
      run.timer.unref?.()
      active.set(key, run)
      void begin(run, route)
    },

    isRunning(projectPath?: string): boolean {
      return projectPath ? active.has(projectPath) : active.size > 0
    },

    cancelRunning(projectPath?: string): boolean {
      const runs = projectPath ? [active.get(projectPath)].filter((run): run is ActiveRun => Boolean(run)) : [...active.values()]
      for (const run of runs) {
        run.cancelled = true
        if (run.conv) door.stop(run.conv).catch(() => {})
        // The door tells when the turn has ended; if it never does, the run ends anyway.
        const timer = setTimeout(() => finish(run, { answer: run.accumulated }), stopGraceMs)
        timer.unref?.()
      }
      return runs.length > 0
    },

    getElapsedMs(projectPath: string): number {
      const run = active.get(projectPath)
      return run ? Date.now() - run.startedAt : 0
    },

    onDoorEvent(event: DoorEvent): void {
      if (event.type === 'hello') { for (const run of active.values()) void catchUp(run); return }
      for (const run of [...active.values()]) onRunEvent(run, event)
    },

    isConvActive: (conv) => [...active.values()].some((run) => run.conv === conv),
  }
}
