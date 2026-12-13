/**
 * Which Flaude conversation a chat talks to. A chat on Flaude has the "project" `flaude:<chat>[:<topic>]`:
 * a path that is not a folder, so the queue keeps one turn at a time per chat and the rest of the bot
 * (buffer, steer, photos, voice) works as it does for any project.
 */
import type { ProjectInfo, AIModelSelection } from '../types/index.js'

const PREFIX = 'flaude:'

export interface Selection {
  readonly project: ProjectInfo | null
  readonly ai: AIModelSelection
}

export interface Route {
  /** The conversation; null until the next sentence starts one. */
  readonly conv: string | null
  /** For a conversation still to be started: the project to work in ('' is a chat). */
  readonly project: string
  readonly name: string
  /** What the chat had selected before it went to Flaude, to go back to. */
  readonly prev: Selection | null
  /** The person chose to leave Flaude: the default route does not take the chat back. */
  readonly off?: boolean
  /** Flaude was not running when the chat last spoke: it returns when Flaude does. */
  readonly parked?: boolean
}

export interface RouteStore {
  get(key: string): Route | undefined
  set(key: string, route: Route): void
  setConv(key: string, conv: string | null, name?: string): void
  keysFor(conv: string): string[]
}

export const isFlaudePath = (path: string): boolean => path.startsWith(PREFIX)

export function routeKey(chatId: number, threadId?: number): string {
  return threadId ? `${PREFIX}${chatId}:${threadId}` : `${PREFIX}${chatId}`
}

export function parseRouteKey(key: string): { chatId: number; threadId?: number } | null {
  const found = /^flaude:(-?\d+)(?::(\d+))?$/.exec(key)
  if (!found) return null
  return found[2] ? { chatId: Number(found[1]), threadId: Number(found[2]) } : { chatId: Number(found[1]) }
}

interface Persistence {
  readonly load: () => Record<string, Route>
  readonly save: (all: Record<string, Route>) => void
}

/** Routes in memory, written through `save` at every change (a small JSON file in the bot). */
export function createRouteStore(persist: Persistence = { load: () => ({}), save: () => {} }): RouteStore {
  let all: Record<string, Route> = {}
  try { all = { ...persist.load() } } catch { all = {} }
  const put = (key: string, route: Route): void => {
    all = { ...all, [key]: route }
    try { persist.save(all) } catch (err) { console.error('[flaude] routes not saved:', err instanceof Error ? err.message : err) }
  }
  return {
    get: (key) => all[key],
    set: put,
    setConv: (key, conv, name) => {
      const route = all[key]
      if (route) put(key, { ...route, conv, ...(name ? { name } : {}) })
    },
    keysFor: (conv) => Object.keys(all).filter((key) => all[key].conv === conv && !all[key].off && !all[key].parked),
  }
}
