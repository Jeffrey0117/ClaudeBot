import type { QueueItem } from '../types/index.js'
import { acquireLock, releaseLock, waitForLock } from './file-lock.js'
import { isRemotePath } from '../remote/pairing-store.js'
import { isFlaudePath } from '../flaude/routes.js'
import { env } from '../config/env.js'
import { mayUseBackend, mayUseProject } from '../auth/host-access.js'

type ProcessFn = (item: QueueItem) => Promise<void>
type LockNotifyFn = (chatId: number, projectName: string, holder: string) => void
type SlotNotifyFn = (chatId: number, projectName: string, ahead: number) => void

const queues = new Map<string, QueueItem[]>()
const processing = new Set<string>()
type CompletionFn = (projectPath: string) => void

let processFn: ProcessFn = async () => {}
let lockNotifyFn: LockNotifyFn = () => {}
let slotNotifyFn: SlotNotifyFn = () => {}
let completionFn: CompletionFn = () => {}

// --- Global concurrency cap ---
//
// `processing` is per-project, so every distinct project path started its own
// Claude CLI the instant an item was enqueued, with no ceiling: one reply
// emitting four @run directives spawned four CLIs at once alongside the
// originating turn. MAX_PARALLEL existed but was only ever consulted by
// /parallel, never by the queue. On one machine that is the difference between
// "fast" and "everything crawls".
//
// The slot is taken AFTER the file lock, deliberately. A project waiting on
// another bot's lock is idle, and making it hold a slot for up to the stale
// timeout would starve every other project for minutes.
let runningCount = 0
const slotWaiters: Array<() => void> = []

async function acquireRunSlot(): Promise<void> {
  // while, not if: a woken waiter re-checks in case another runner got in first
  while (runningCount >= env.MAX_PARALLEL) {
    await new Promise<void>((resolve) => {
      slotWaiters.push(resolve)
    })
  }
  runningCount++
}

function releaseRunSlot(): void {
  runningCount = Math.max(0, runningCount - 1)
  slotWaiters.shift()?.()
}

/** Turns currently executing (not counting items waiting for a lock or a slot). */
export function getRunningCount(): number {
  return runningCount
}

/** Turns holding a project but queued behind the concurrency cap. */
export function getWaitingForSlotCount(): number {
  return slotWaiters.length
}

export function setCompletionHook(fn: CompletionFn): void {
  completionFn = fn
}

export function setProcessor(fn: ProcessFn): void {
  processFn = fn
}

export function setLockNotify(fn: LockNotifyFn): void {
  lockNotifyFn = fn
}

/** Told when a turn has to queue behind the global concurrency cap. */
export function setSlotNotify(fn: SlotNotifyFn): void {
  slotNotifyFn = fn
}

type RefusedNotifyFn = (chatId: number, text: string) => void
let refusedNotifyFn: RefusedNotifyFn | null = null

export function setEnqueueRefusedNotify(fn: RefusedNotifyFn): void {
  refusedNotifyFn = fn
}

export function enqueue(item: QueueItem): void {
  // The one door every AI run goes through. A remote-only account or a desktop
  // client may only run work on its paired machine — never in a project on the
  // bot host, whichever command, button or caption selected it.
  if (!mayUseProject(item.chatId, item.project.path) || !mayUseBackend(item.chatId, item.ai?.backend)) {
    console.error(`[queue] refused: chat ${item.chatId} is remote-only and asked for a host project`)
    refusedNotifyFn?.(item.chatId, '\u{1F6AB} 遠端帳號只能在已配對的電腦上工作。請先 /pair 或用 /projects 選遠端資料夾。')
    return
  }
  const key = item.project.path
  const queue = queues.get(key) ?? []
  queue.push(item)
  queues.set(key, queue)
  void processNext(key).catch((err) => console.error('[queue] processNext failed:', err))
}

export function getQueueLength(projectPath?: string): number {
  if (projectPath) {
    return queues.get(projectPath)?.length ?? 0
  }
  let total = 0
  for (const q of queues.values()) {
    total += q.length
  }
  return total
}

export function isProcessing(projectPath?: string): boolean {
  if (projectPath) {
    return processing.has(projectPath)
  }
  return processing.size > 0
}

export function clearQueue(projectPath?: string): readonly QueueItem[] {
  if (projectPath) {
    const queue = queues.get(projectPath) ?? []
    const cleared = [...queue]
    queues.delete(projectPath)
    return cleared
  }
  const cleared: QueueItem[] = []
  for (const q of queues.values()) {
    cleared.push(...q)
  }
  queues.clear()
  return cleared
}

export function getActiveProjectPaths(): readonly string[] {
  return [...processing]
}

/**
 * Merge queued prompts that accumulated while waiting for lock.
 * Same-chat items get combined into one compound prompt.
 */
function drainAndMerge(projectPath: string, first: QueueItem): QueueItem {
  const queue = queues.get(projectPath)
  if (!queue || queue.length === 0) return first

  // Only merge items that share a response channel.
  //
  // Merging kept `first`'s dashboardCommandId and threadId and discarded the
  // absorbed items', so whoever asked through the dashboard or Jarvis waited
  // forever with no answer and no error: the broker only ever fires for
  // ctx.dashCmdId and Jarvis resolves strictly by commandId. Jarvis enqueues
  // with chatId = ADMIN_CHAT_ID, i.e. the admin's own Telegram chat, so a
  // Telegram message and a Jarvis utterance would merge and one channel was
  // abandoned. threadId matters too — it drives the allot settle and machine
  // routing, so a merged batch could bill the wrong forum topic.
  const canMerge = (item: QueueItem): boolean => canMergeInto(first, item)

  const sameChatItems: QueueItem[] = []
  const remaining: QueueItem[] = []

  for (const item of queue) {
    if (canMerge(item)) {
      sameChatItems.push(item)
    } else {
      remaining.push(item)
    }
  }

  if (sameChatItems.length === 0) return first

  // Update queue with non-merged items
  if (remaining.length > 0) {
    queues.set(projectPath, remaining)
  } else {
    queues.delete(projectPath)
  }

  return mergeQueueItems(first, sameChatItems)
}

/**
 * May `item` be absorbed into `first`?
 *
 * Only when they share a response channel. Merging keeps `first`'s
 * dashboardCommandId and threadId and discards the absorbed item's, so an item
 * carrying its own channel must stay a separate queue entry or its requester is
 * silently abandoned.
 *
 * Exported for unit testing alongside mergeQueueItems.
 */
export function canMergeInto(first: QueueItem, item: QueueItem): boolean {
  return (
    item.chatId === first.chatId &&
    item.threadId === first.threadId &&
    item.dashboardCommandId === undefined &&
    first.dashboardCommandId === undefined
  )
}

/**
 * Pure merge: combine `first` with same-chat follow-up items into one compound
 * QueueItem (numbered prompt, concatenated images, max of all maxTurns).
 * Exported so the merge logic is unit-testable without the queue Map.
 */
export function mergeQueueItems(first: QueueItem, sameChatItems: readonly QueueItem[]): QueueItem {
  if (sameChatItems.length === 0) return first

  const allImages = [
    ...first.imagePaths,
    ...sameChatItems.flatMap((i) => [...i.imagePaths]),
  ]

  const allPrompts = [first.prompt, ...sameChatItems.map((i) => i.prompt)]
  const mergedPrompt = allPrompts.length === 1
    ? allPrompts[0]
    : `以下是多個任務，請依序處理：\n\n${allPrompts.map((p, i) => `${i + 1}. ${p}`).join('\n')}`

  const allMaxTurns = [first.maxTurns, ...sameChatItems.map((i) => i.maxTurns)].filter(
    (v): v is number => v !== undefined,
  )
  const mergedMaxTurns = allMaxTurns.length > 0 ? Math.max(...allMaxTurns) : undefined

  return {
    ...first,
    prompt: mergedPrompt,
    imagePaths: allImages,
    maxTurns: mergedMaxTurns,
  }
}

async function processNext(projectPath: string): Promise<void> {
  if (processing.has(projectPath)) return

  const queue = queues.get(projectPath)
  if (!queue || queue.length === 0) return

  processing.add(projectPath)
  const firstItem = queue.shift()!

  if (queue.length === 0) {
    queues.delete(projectPath)
  }

  // Remote paths don't need cross-process file locks — each bot has its own pairing
  // Nor does a chat's Flaude route: it is not a folder, and Flaude keeps its own conversations in order.
  const needsLock = !isRemotePath(projectPath) && !isFlaudePath(projectPath)
  let slotHeld = false

  try {
    // Task summary for lock file (so other bots can show what we're doing)
    const taskPreview = firstItem.prompt.slice(0, 60).replace(/\n/g, ' ')

    if (needsLock) {
      // Try to acquire cross-process file lock
      const acquired = await acquireLock(projectPath, taskPreview)

      if (!acquired) {
        // Another bot is working on this project — notify and wait
        let notified = false
        await waitForLock(projectPath, (holder) => {
          if (!notified) {
            notified = true
            lockNotifyFn(firstItem.chatId, firstItem.project.name, holder)
          }
        })
        // Re-acquire with our task info now that lock is free
        await acquireLock(projectPath, taskPreview)
      }
    }

    // Wait for a global slot. processFn is what sends the "處理中" status, so
    // without this notice a capped turn would sit completely silent.
    if (runningCount >= env.MAX_PARALLEL) {
      try {
        slotNotifyFn(firstItem.chatId, firstItem.project.name, runningCount)
      } catch {
        // notification is best-effort
      }
    }
    await acquireRunSlot()
    slotHeld = true

    // Slot acquired — merge any prompts that accumulated while waiting for the
    // lock and the slot (more merging = fewer CLI runs)
    const mergedItem = drainAndMerge(projectPath, firstItem)

    await processFn(mergedItem)
  } catch (error) {
    console.error(`Queue processing failed for chat ${firstItem.chatId}, project ${projectPath}:`, error)
  } finally {
    // Free the slot first so a waiting project can start immediately.
    if (slotHeld) releaseRunSlot()
    // releaseLock must not throw out of finally (unhandled rejection), and the
    // follow-up drain is fire-and-forget — give it a catch.
    if (needsLock) {
      try {
        await releaseLock(projectPath)
      } catch (err) {
        console.error('[queue] releaseLock failed:', err)
      }
    }
    processing.delete(projectPath)
    completionFn(projectPath)
    void processNext(projectPath).catch((err) => console.error('[queue] processNext failed:', err))
  }
}
