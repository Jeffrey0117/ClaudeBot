/**
 * Client for Flaude's door: the local HTTP API of a Flaude running on this machine
 * (its docs/door.md). Loopback only, with the token Flaude keeps in its data folder.
 * The token is read from its file at each request and is never logged.
 */
import { readFileSync } from 'node:fs'
import { get as httpGet, type IncomingMessage, type ClientRequest } from 'node:http'

export interface DoorRow {
  readonly id: string
  readonly name: string
  readonly kind: 'chat' | 'work'
  readonly project: string
  readonly state: 'asking' | 'busy' | 'unread' | 'idle'
  readonly lead: string
  readonly at: number
}

export interface DoorQuestion {
  readonly question: string
  readonly header: string
  readonly multi: boolean
  readonly options: ReadonlyArray<{ readonly label: string; readonly description: string }>
}

export interface DoorAsk {
  readonly id: string
  readonly form: 'permit' | 'question' | 'plan'
  readonly tool: string
  readonly summary: string
  readonly detail: string
  readonly always: string
  readonly plan: string
  readonly questions: readonly DoorQuestion[]
}

/** A piece of work handed over (交辦): it goes on by itself, waits on the person, or is done for review. */
export interface DoorJob {
  readonly state: 'run' | 'wait' | 'review'
  readonly goal: string
  readonly criteria: readonly string[]
  readonly not: string
  readonly done: ReadonlyArray<{ readonly text: string; readonly ok: boolean }> | null
  readonly decisions: ReadonlyArray<{ readonly text: string; readonly vetoed: boolean }>
  readonly acts: number
  readonly auto: number
  readonly worked: string
  /** When it was handed over: one piece of work told from the next in the same conversation. */
  readonly since?: number
}

export interface DoorConversation extends DoorRow {
  readonly cwd: string
  readonly said: string
  readonly sentence: string
  readonly answer: string
  readonly ask: DoorAsk | null
  /** Absent from a Flaude older than the door's job route. */
  readonly job?: DoorJob | null
}

export interface DoorLine {
  readonly id: string
  readonly kind: string
  readonly text: string
  readonly state: string
  readonly done: boolean
  readonly decision: string
  readonly conv: string
  readonly lead: string
}

export interface DoorDay {
  readonly date: string
  readonly title: string
  readonly counts: { readonly done: number; readonly total: number }
  readonly time: string
  readonly check: { readonly hours: number } | null
  readonly lines: readonly DoorLine[]
}

export interface DoorImage { readonly type: string; readonly data: string }
export interface DoorEvent { readonly type: string; readonly data: Record<string, unknown> }
export interface DoorAnswer {
  readonly conv: string
  readonly ask: string
  readonly choice: 'allow' | 'always' | 'deny'
  readonly text?: string
  readonly answers?: ReadonlyArray<readonly string[]>
}

export interface Door {
  hello(): Promise<{ door: number; flaude: string; started: number; ready: boolean }>
  inbox(): Promise<{ unread: number; busy: number; rows: readonly DoorRow[] }>
  day(): Promise<DoorDay>
  projects(): Promise<{ projects: ReadonlyArray<{ name: string; cwd: string; home?: boolean }> }>
  conversation(id: string): Promise<DoorConversation>
  say(sentence: { conv: string; text: string; images?: readonly DoorImage[] }): Promise<{ conv: string; id: string }>
  start(first: { text: string; project?: string; images?: readonly DoorImage[] }): Promise<{ conv: string; id: string }>
  stop(conv: string): Promise<{ stopped: boolean }>
  read(conv: string): Promise<{ ok: boolean }>
  answer(reply: DoorAnswer): Promise<{ ok: boolean }>
  /** 收下 (take), 結束 (end) or 否決 one of its own decisions (veto, by its index) on a piece of work handed over. */
  job(conv: string, act: 'take' | 'end' | 'veto', index?: number): Promise<{ ok: boolean }>
  dayAdd(text: string): Promise<{ ok: boolean; id: string }>
  dayDone(which: { line: string; done?: boolean }): Promise<{ ok: boolean }>
  events(onEvent: (event: DoorEvent) => void, opts?: { onDown?: (err: Error) => void; retryMs?: number }): { close(): void }
}

export class DoorError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export interface DoorClientOptions {
  readonly base: string
  readonly tokenFile: string
  readonly timeoutMs?: number
}

const RETRY_MS = 3000
const TIMEOUT_MS = 20_000

/** The door of a Flaude on this machine; nothing is contacted until a method is called. */
export function createDoorClient({ base, tokenFile, timeoutMs = TIMEOUT_MS }: DoorClientOptions): Door {
  const root = `${base.replace(/\/+$/, '')}/door/v1/`
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/door\/v1\/$/.test(root)) throw new Error('Flaude 的門只在本機：位址要是 http://127.0.0.1:<port>')
  const auth = (): Record<string, string> => ({ Authorization: `Bearer ${readFileSync(tokenFile, 'utf-8').trim()}` })

  async function call<T>(name: string, body?: unknown): Promise<T> {
    const init: RequestInit = body === undefined
      ? { headers: auth(), signal: AbortSignal.timeout(timeoutMs) }
      : { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }
    const res = await fetch(root + name, init)
    const json = await res.json().catch(() => ({})) as Record<string, unknown>
    if (res.ok) return json as T
    throw new DoorError(typeof json.error === 'string' ? json.error : `Flaude 回了 ${res.status}`, res.status)
  }

  function events(onEvent: (event: DoorEvent) => void, opts: { onDown?: (err: Error) => void; retryMs?: number } = {}): { close(): void } {
    const retryMs = opts.retryMs ?? RETRY_MS
    let closed = false
    let req: ClientRequest | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const again = (err: Error): void => {
      if (closed || timer) return
      opts.onDown?.(err)
      timer = setTimeout(() => { timer = null; connect() }, retryMs)
      timer.unref?.()
    }
    const read = (res: IncomingMessage): void => {
      if (res.statusCode !== 200) { res.resume(); again(new Error(`Flaude 回了 ${res.statusCode}`)); return }
      let pending = ''
      let over = false
      const ended = (): void => { if (!over) { over = true; again(new Error('連線斷了')) } }
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        const frames = (pending + chunk).split('\n\n')
        pending = frames.pop() ?? ''
        for (const frame of frames) {
          const type = /^event: (.+)$/m.exec(frame)?.[1]
          const data = /^data: (.+)$/m.exec(frame)?.[1]
          if (!type || !data) continue
          try { onEvent({ type, data: JSON.parse(data) as Record<string, unknown> }) } catch { /* a frame that is not JSON is passed over */ }
        }
      })
      res.on('end', ended)
      res.on('error', ended)
      res.on('close', ended)
    }
    function connect(): void {
      if (closed) return
      try {
        req = httpGet(`${root}events`, { headers: auth() }, read)
        req.on('error', again)
      } catch (err) { again(err instanceof Error ? err : new Error(String(err))) }
    }
    connect()
    return { close: () => { closed = true; if (timer) clearTimeout(timer); req?.destroy() } }
  }

  return {
    hello: () => call('hello'),
    inbox: () => call('inbox'),
    day: () => call('day'),
    projects: () => call('projects'),
    conversation: (id) => call(`conversation?id=${encodeURIComponent(id)}`),
    say: (sentence) => call('say', sentence),
    start: (first) => call('start', first),
    stop: (conv) => call('stop', { conv }),
    read: (conv) => call('read', { conv }),
    answer: (reply) => call('answer', reply),
    job: (conv, act, index) => call('job', index === undefined ? { conv, act } : { conv, act, index }),
    dayAdd: (text) => call('day/add', { text }),
    dayDone: (which) => call('day/done', which),
    events,
  }
}
