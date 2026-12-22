import { existsSync } from 'node:fs'
import path from 'node:path'
import type { QueueItem } from '../../types/index.js'
import { getRandomTidbit } from '../../utils/idle-tidbits.js'
import { isVirtualChat } from '../../remote/virtual-chat-store.js'
import { env } from '../../config/env.js'
import type { ProcessorContext, Telegram } from './context.js'

// Track projects already warned about missing CLAUDE.md (once per bot lifetime)
const claudeMdWarned = new Set<string>()

const STATUS_MIN_INTERVAL_MS = 5_000
const LONG_RUN_MS = 120_000
const TIDBIT_DELAY_MS = 15_000

export interface StatusMessage {
  /** null until the send resolves, and for good when it failed. */
  readonly current: () => { readonly message_id: number } | null
  readonly ready: Promise<void>
}

/**
 * Send the "處理中" status message without waiting for it.
 *
 * A failed status send (e.g. 429) must not throw the whole prompt away —
 * run without the status message instead.
 * Deliberately NOT awaited. This is a progress message, and blocking on a
 * Telegram round-trip here delayed spawning the CLI by ~250ms on every
 * single turn (worse under 429 or a slow link) — pure dead time before any
 * work started. Every consumer already guards on the message being null, and
 * the completion/error paths await `ready` before touching it, so a
 * fast turn cannot leave an orphaned "處理中" behind.
 */
export function startStatusMessage(
  telegram: Telegram,
  item: QueueItem,
  aiLabel: string,
  isDashboard: boolean,
): StatusMessage {
  let statusMsg: { readonly message_id: number } | null = null
  const ready: Promise<void> = isDashboard
    ? Promise.resolve()
    : telegram.sendMessage(
        item.chatId,
        `\u{1F680} *[${item.project.name}]* \u{8655}\u{7406}\u{4E2D}...\n\`${aiLabel}\``,
        { parse_mode: 'Markdown' }
      ).then((m) => { statusMsg = m }).catch((err) => {
        console.error('[queue] status message send failed:', err instanceof Error ? err.message : err)
      })
  return { current: () => statusMsg, ready }
}

/**
 * One-time warning if project has no CLAUDE.md (slows down Claude significantly).
 * Skip for remote paths (remote:label) — CLAUDE.md is on the remote machine.
 */
export function warnMissingClaudeMd(telegram: Telegram, item: QueueItem, isDashboard: boolean): void {
  const isRemote = item.project.path.startsWith('remote:') || item.project.path.startsWith('flaude:')
  if (isDashboard || isRemote || claudeMdWarned.has(item.project.path)) return
  claudeMdWarned.add(item.project.path)
  if (existsSync(path.join(item.project.path, 'CLAUDE.md'))) return
  telegram.sendMessage(
    item.chatId,
    `\u{1F4A1} *[${item.project.name}]* \u{6B64}\u{5C08}\u{6848}\u{6C92}\u{6709} CLAUDE.md\u{FF0C}\u{53EF}\u{80FD}\u{6703}\u{8B93} Claude \u{8655}\u{7406}\u{8F03}\u{6162}\u{3002}\u{5EFA}\u{8B70}\u{7528} /claudemd \u{751F}\u{6210}\u{3002}`,
    { parse_mode: 'Markdown', disable_notification: true },
  ).catch(() => {})
}

/** What the chat shows while a turn runs: typing, the status line, the /cancel reminder, tidbits. */
export interface TurnUi {
  /** Remember a tool use and refresh the status line (throttled). */
  readonly noteTool: (toolName: string) => void
  /** Start the status tick, the long-run reminder and the tidbits. Call after the turn's timeout is armed. */
  readonly startProgress: () => void
  /** Clear every timer and delete the tidbits that were sent. */
  readonly finish: () => void
}

function startTyping(ctx: ProcessorContext): ReturnType<typeof setInterval> | null {
  const { item, telegram, isDashboard } = ctx
  const typingInterval = isDashboard
    ? null
    : setInterval(() => {
        telegram.sendChatAction(item.chatId, 'typing').catch(() => {})
      }, 5000)
  if (!isDashboard) {
    telegram.sendChatAction(item.chatId, 'typing').catch(() => {})
  }
  return typingInterval
}

/**
 * Update status message with elapsed time + tool progress.
 *
 * The 5s floor is unconditional. It used to be bypassed whenever the tool
 * count changed, so a turn that read 20 files fired 20 editMessageText
 * calls in a few seconds — on top of the 5s tick, sendChatAction, and the
 * draft edits on another message in the same chat. Telegram's per-chat
 * budget is roughly one message a second, so this reliably earned 429s;
 * and because this path swallows errors without honouring retry_after
 * (unlike draft-sender), the throwaway status edits kept hammering while
 * the actual content draft sat in a multi-second cooldown. The tool count
 * is still shown, just coalesced onto the next tick.
 */
function createStatusUpdater(ctx: ProcessorContext, toolNames: readonly string[]): () => void {
  let lastUpdateTime = 0
  return (): void => {
    const statusMsg = ctx.statusMsg
    if (ctx.resolved || !statusMsg) return
    const now = Date.now()
    if (now - lastUpdateTime < STATUS_MIN_INTERVAL_MS) return
    lastUpdateTime = now
    const elapsed = ((now - ctx.startTime) / 1000).toFixed(0)
    const toolInfo = ctx.toolCount > 0
      ? `\n\u{1F527} Tools: ${ctx.toolCount} (${[...new Set(toolNames)].slice(-4).join(', ')})`
      : ''
    ctx.telegram.editMessageText(
      ctx.item.chatId, statusMsg.message_id, undefined,
      `\u{1F680} *[${ctx.tag}]* ${elapsed}s | \`${ctx.aiLabel}\`${toolInfo}`,
      { parse_mode: 'Markdown' }
    ).catch(() => {})
  }
}

/** Long-running task reminder (120s). */
function startLongRunReminder(ctx: ProcessorContext): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    if (ctx.resolved || ctx.isDashboard) return
    ctx.telegram.sendMessage(
      ctx.item.chatId,
      `\u{23F3} *[${ctx.tag}]* 還在處理中。如果要取消任務，傳 /cancel`,
      { parse_mode: 'Markdown', disable_notification: true },
    ).catch(() => {})
  }, LONG_RUN_MS)
}

/**
 * Idle entertainment: send fun tidbits during long waits (silent — no notification).
 * Skip for dashboard and Electron virtual chats (annoying in desktop app).
 * Disabled entirely when TIDBITS_ENABLED=false.
 * Returns a function that drops the pending one, or null when none are sent.
 */
function startTidbits(ctx: ProcessorContext, tidbitMsgIds: number[]): (() => void) | null {
  const { item, telegram } = ctx
  if (!env.TIDBITS_ENABLED || ctx.isDashboard || isVirtualChat(item.chatId)) return null
  const TIDBIT_INTERVAL_MS = 30_000 + Math.random() * 15_000

  let tidbitTimer = setTimeout(async function sendTidbit() {
    if (ctx.resolved) return
    try {
      const tidbit = await getRandomTidbit()
      if (tidbit.type === 'audio') {
        const msg = await telegram.sendAudio(
          item.chatId,
          tidbit.audioUrl,
          { caption: tidbit.caption, title: tidbit.title, disable_notification: true },
        )
        tidbitMsgIds.push(msg.message_id)
      } else {
        const msg = await telegram.sendMessage(item.chatId, tidbit.content, { parse_mode: 'Markdown', disable_notification: true })
        tidbitMsgIds.push(msg.message_id)
      }
    } catch { /* ignore */ }
    if (!ctx.resolved) {
      tidbitTimer = setTimeout(sendTidbit, TIDBIT_INTERVAL_MS)
    }
  }, TIDBIT_DELAY_MS)
  return () => clearTimeout(tidbitTimer)
}

/** Starts the typing indicator at once; the rest starts with `startProgress`. */
export function createTurnUi(ctx: ProcessorContext): TurnUi {
  const toolNames: string[] = []
  const tidbitMsgIds: number[] = []
  const updateStatus = createStatusUpdater(ctx, toolNames)
  const typingInterval = startTyping(ctx)
  let tickInterval: ReturnType<typeof setInterval> | null = null
  let longRunTimer: ReturnType<typeof setTimeout> | null = null
  let dropTidbits: (() => void) | null = null

  return {
    noteTool: (toolName) => {
      toolNames.push(toolName)
      updateStatus()
    },
    startProgress: () => {
      tickInterval = setInterval(updateStatus, 5000)
      longRunTimer = startLongRunReminder(ctx)
      dropTidbits = startTidbits(ctx, tidbitMsgIds)
    },
    finish: () => {
      if (typingInterval) clearInterval(typingInterval)
      if (tickInterval) clearInterval(tickInterval)
      if (longRunTimer) clearTimeout(longRunTimer)
      dropTidbits?.()
      if (!ctx.isDashboard) {
        for (const msgId of tidbitMsgIds) {
          ctx.telegram.deleteMessage(ctx.item.chatId, msgId).catch(() => {})
        }
      }
    },
  }
}
