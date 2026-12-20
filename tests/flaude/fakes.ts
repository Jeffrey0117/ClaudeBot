import type { Door, DoorAsk, DoorConversation, DoorEvent, DoorRow } from '../../src/flaude/door-client.js'
import type { Outgoing } from '../../src/flaude/bridge.js'

/** A door that remembers what it was asked to do and answers from what the test set up. */
export function fakeDoor() {
  const calls: Array<[string, unknown]> = []
  const state = {
    up: true,
    started: 1000,
    rows: [] as DoorRow[],
    convs: {} as Record<string, Partial<DoorConversation>>,
    projects: [{ name: 'shop', cwd: 'C:\\code\\shop' }, { name: 'blog', cwd: 'C:\\code\\blog' }],
    lines: [] as Array<{ id: string; kind: string; text: string; state: string; done: boolean; decision: string; conv: string; lead: string }>,
    fail: {} as Record<string, Error>,
    next: 1,
  }
  let listener: ((event: DoorEvent) => void) | null = null
  const guard = <T>(name: string, arg: unknown, make: () => T): Promise<T> => {
    calls.push([name, arg])
    if (!state.up) return Promise.reject(new Error('connect ECONNREFUSED'))
    if (state.fail[name]) return Promise.reject(state.fail[name])
    return Promise.resolve(make())
  }
  const conv = (id: string): DoorConversation => ({
    id, name: id, kind: 'chat', project: '', state: 'idle', lead: '', at: 0, cwd: '', said: '', sentence: '', answer: '', ask: null,
    ...state.rows.find((row) => row.id === id), ...state.convs[id],
  })
  const door: Door = {
    hello: () => guard('hello', null, () => ({ door: 1, flaude: '0.3.0', started: state.started, ready: true })),
    inbox: () => guard('inbox', null, () => ({ unread: state.rows.filter((row) => row.state === 'unread').length, busy: 0, rows: state.rows })),
    day: () => guard('day', null, () => ({ date: '2026-12-13', title: '12/13 週日', counts: { done: state.lines.filter((l) => l.done).length, total: state.lines.length }, time: '3h12', check: null, lines: state.lines })),
    projects: () => guard('projects', null, () => ({ projects: state.projects })),
    conversation: (id) => guard('conversation', id, () => conv(id)),
    say: (sentence) => guard('say', sentence, () => ({ conv: sentence.conv, id: `s${state.next++}` })),
    start: (first) => guard('start', first, () => ({ conv: `c-new${state.next}`, id: `s${state.next++}` })),
    stop: (id) => guard('stop', id, () => ({ stopped: true })),
    read: (id) => guard('read', id, () => ({ ok: true })),
    answer: (reply) => guard('answer', reply, () => ({ ok: true })),
    job: (id, act, index) => guard('job', index === undefined ? { conv: id, act } : { conv: id, act, index }, () => ({ ok: true })),
    dayAdd: (text) => guard('dayAdd', text, () => ({ ok: true, id: 'l-new' })),
    dayDone: (which) => guard('dayDone', which, () => ({ ok: true })),
    events: (onEvent) => { listener = onEvent; return { close: () => { listener = null } } },
  }
  const emit = (type: string, data: Record<string, unknown>): void => { listener?.({ type, data }) }
  const named = (name: string): unknown[] => calls.filter(([called]) => called === name).map(([, arg]) => arg)
  return { door, state, calls, named, emit, listening: () => listener !== null }
}

export function fakeSender() {
  const sent: Array<{ chatId: number; threadId?: number } & Outgoing> = []
  return {
    sent,
    send: async (chatId: number, out: Outgoing, threadId?: number): Promise<void> => { sent.push({ chatId, threadId, ...out }) },
    last: () => sent[sent.length - 1],
    labels: (out: Outgoing | undefined): string[][] => (out?.buttons ?? []).map((row) => row.map((button) => button.text)),
    data: (out: Outgoing | undefined): string[] => (out?.buttons ?? []).flat().map((button) => button.data),
  }
}

export const ask = (over: Partial<DoorAsk> = {}): DoorAsk => ({ id: 'r1', form: 'permit', tool: 'Bash', summary: 'Run tests', detail: 'npm test', always: '', plan: '', questions: [], ...over })
export const row = (over: Partial<DoorRow> = {}): DoorRow => ({ id: 'c-aaaaaaaaaaaa', name: '部署一直失敗', kind: 'work', project: 'shop', state: 'idle', lead: '找到了。', at: 1, ...over })
export const tick = (ms = 0): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
