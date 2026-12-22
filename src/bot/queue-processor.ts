import type { Telegraf } from 'telegraf'
import type { BotContext } from '../types/context.js'
import type { QueueItem } from '../types/index.js'
import { setProcessor, setLockNotify, setSlotNotify } from '../claude/queue.js'
import { getRunner, cancelAnyRunning } from '../ai/registry.js'
import { cleanupImage } from '../utils/image-downloader.js'
import { getActiveMachine } from './state.js'
import { formatAILabel, resolveBackend } from '../ai/types.js'
import type { AIBackend, AIModelSelection, AIRunOptions } from '../ai/types.js'
import { autoRoute } from '../ai/router.js'
import { setActiveRunner, updateRunnerTool, removeActiveRunner } from '../dashboard/runner-tracker.js'
import { emitResponseChunk, emitResponseError } from '../dashboard/response-broker.js'
import { startDraft, updateDraft, cancelDraft, draftKeyFor } from './draft-sender.js'
import type { ProcessorContext, Telegram } from './processor/context.js'
import { handleRunnerResult } from './processor/result-handler.js'
import { handleRunnerError } from './processor/error-handler.js'
import { startStatusMessage, warnMissingClaudeMd, createTurnUi } from './processor/turn-ui.js'
import type { TurnUi } from './processor/turn-ui.js'
import { prepareSession, noteSessionSize } from './processor/session-notices.js'

const TIMEOUT_MS = 30 * 60 * 1000

type RunnerCallbacks = Pick<AIRunOptions, 'onTextDelta' | 'onToolUse' | 'onResult' | 'onError' | 'onStaleRetry'>

/** Tell a chat that its message is waiting: for another bot's lock, or for a free slot. */
function registerQueueNotices(telegram: Telegram): void {
  setLockNotify((chatId, projectName, holder) => {
    if (chatId === 0) return
    telegram.sendMessage(
      chatId,
      `\u{23F3} *[${projectName}]* \u{53E6}\u{4E00}\u{500B} bot (${holder}) \u{6B63}\u{5728}\u{64CD}\u{4F5C}\u{6B64}\u{5C08}\u{6848}\u{FF0C}\u{6392}\u{968A}\u{7B49}\u{5F85}\u{4E2D}...`,
      { parse_mode: 'Markdown' },
    ).catch(() => {})
  })

  setSlotNotify((chatId, projectName, ahead) => {
    if (chatId === 0) return
    telegram.sendMessage(
      chatId,
      `\u{23F3} *[${projectName}]* \u{6392}\u{968A}\u{4E2D} \u{2014} \u{76EE}\u{524D}\u{6709} ${ahead} \u{500B}\u{4EFB}\u{52D9}\u{5728}\u{8DD1}，\u{8F2A}\u{5230}\u{5C31}\u{81EA}\u{52D5}\u{958B}\u{59CB}\u{3002}`,
      { parse_mode: 'Markdown', disable_notification: true },
    ).catch(() => {})
  })
}

/** End the turn exactly once: release the runner slot, timers, draft and prompt images. */
function finishTurn(ctx: ProcessorContext, ui: TurnUi, resolve: () => void): void {
  if (ctx.resolved) return
  ctx.resolved = true
  const { item } = ctx
  removeActiveRunner(item.project.path)
  ui.finish()
  // Cancel any active draft
  if (ctx.draftActive) {
    cancelDraft(draftKeyFor(item.chatId, item.project.path, item.threadId))
  }
  for (const imagePath of item.imagePaths) {
    cleanupImage(imagePath)
  }
  resolve()
}

function armTimeout(ctx: ProcessorContext): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    if (ctx.resolved) return
    cancelAnyRunning(ctx.item.project.path)
    if (ctx.dashCmdId) {
      emitResponseError(ctx.dashCmdId, 'Timeout (30 min)')
    }
    const statusMsg = ctx.statusMsg
    if (statusMsg) {
      ctx.telegram.editMessageText(
        ctx.item.chatId, statusMsg.message_id, undefined,
        `\u{23F0} *[${ctx.tag}]* \u{903E}\u{6642} (30 \u{5206}\u{9418})`,
        { parse_mode: 'Markdown' }
      ).catch(() => {})
    }
    ctx.done()
  }, TIMEOUT_MS)
}

/**
 * Track active runner for dashboard heartbeat. For remote sessions, tag
 * which machine this runner is acting on so the dashboard can group
 * activity by machine.
 */
function trackRunner(ctx: ProcessorContext): void {
  const { item, resolvedAI } = ctx
  const runnerMachine = item.project.path.startsWith('remote:')
    ? getActiveMachine(item.chatId, item.threadId)
    : undefined
  setActiveRunner(item.project.path, {
    projectPath: item.project.path,
    projectName: item.project.name,
    backend: String(resolvedAI.backend),
    model: resolvedAI.model,
    elapsedMs: 0,
    toolCount: 0,
    lastTool: null,
    machine: runnerMachine,
  })
}

/** Pass new text to the dashboard and to the Telegram draft (private chat only). */
async function streamDelta(ctx: ProcessorContext, delta: string, acc: string): Promise<void> {
  const { item, telegram } = ctx
  ctx.accumulated = acc
  ctx.draftText += delta
  if (ctx.dashCmdId) {
    emitResponseChunk(ctx.dashCmdId, delta, acc)
  }
  if (ctx.isDashboard) return

  // Uses draftText (never resets) so text grows across tool-use turns
  const draftKey = draftKeyFor(item.chatId, item.project.path, item.threadId)
  if (!ctx.draftActive && !ctx.draftStartPromise) {
    ctx.draftStartPromise = startDraft(telegram, item.chatId, draftKey, ctx.draftText)
    const draftId = await ctx.draftStartPromise
    if (draftId !== null) {
      ctx.draftActive = true
    }
    ctx.draftStartPromise = null
  } else if (ctx.draftActive) {
    await updateDraft(telegram, item.chatId, draftKey, ctx.draftText)
  }
}

function runnerCallbacks(ctx: ProcessorContext, ui: TurnUi, resolvedBackend: AIBackend): RunnerCallbacks {
  const { item, telegram } = ctx
  return {
    onTextDelta: (delta, acc) => streamDelta(ctx, delta, acc),
    onToolUse: (toolName) => {
      ctx.toolCount++
      updateRunnerTool(item.project.path, toolName)
      ui.noteTool(toolName)
    },
    onResult: (result) => {
      noteSessionSize(ctx, resolvedBackend, result)
      handleRunnerResult(ctx, result)
    },
    onError: (error) => { handleRunnerError(ctx, error) },
    onStaleRetry: () => {
      // Claude CLI 那邊的 session 檔過期了 — 已自動清 session 重跑，
      // 這裡通知使用者「剛剛真的忘了」，避免莫名其妙的失憶感。
      if (!ctx.isDashboard) {
        telegram.sendMessage(
          item.chatId,
          '🧠 Claude session 過期，已自動重啟新對話（上下文可能不完整）',
          { disable_notification: true },
        ).catch(() => {})
      }
    },
  }
}

/**
 * Start a turn's status message and build the state its handlers share.
 * `done` and `timer` are filled in by the caller right after.
 */
function startTurn(telegram: Telegram, item: QueueItem): ProcessorContext {
  const isDashboard = item.chatId === 0
  const resolvedAI: AIModelSelection = item.ai.backend === 'auto'
    ? autoRoute(item.prompt, true)
    : item.ai
  const aiLabel = formatAILabel(resolvedAI)
  const status = startStatusMessage(telegram, item, aiLabel, isDashboard)
  warnMissingClaudeMd(telegram, item, isDashboard)
  return {
    item, isDashboard, resolvedAI, aiLabel, telegram,
    tag: item.project.name,
    dashCmdId: item.dashboardCommandId ?? null,
    get statusMsg() { return status.current() },
    statusReady: status.ready,
    startTime: Date.now(),
    accumulated: '',
    draftText: '',
    toolCount: 0,
    resolved: false,
    timer: undefined as unknown as ReturnType<typeof setTimeout>,
    done: undefined as unknown as () => void,
    draftActive: false,
    draftStartPromise: null,
  }
}

/** Run one queue item through its AI backend; resolves when the turn is over, however it ends. */
function processItem(telegram: Telegram, item: QueueItem): Promise<void> {
  const ctx = startTurn(telegram, item)
  const { resolvedAI } = ctx

  return new Promise<void>((resolve) => {
    const ui = createTurnUi(ctx)
    ctx.done = () => finishTurn(ctx, ui, resolve)
    ctx.timer = armTimeout(ctx)
    ui.startProgress()
    trackRunner(ctx)

    const resolvedBackend = resolveBackend(resolvedAI.backend)
    const freshSessionId = prepareSession(ctx, resolvedBackend)

    getRunner(resolvedAI.backend).run({
      prompt: item.prompt,
      projectPath: item.project.path,
      projectName: item.project.name,
      model: resolvedAI.model,
      sessionId: freshSessionId,
      imagePaths: item.imagePaths,
      chatId: item.chatId,
      maxTurns: item.maxTurns,
      yolo: item.yolo,
      ...runnerCallbacks(ctx, ui, resolvedBackend),
    })
  })
}

export function setupQueueProcessor(bot: Telegraf<BotContext>): void {
  registerQueueNotices(bot.telegram)
  setProcessor(async (item: QueueItem) => processItem(bot.telegram, item))
}
