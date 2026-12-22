import { existsSync } from 'node:fs'
import { Input } from 'telegraf'
import { detectImagePaths } from '../../utils/image-detector.js'
import { stripRunDirectives } from '../../utils/cross-project-parser.js'
import { parseCommandDirectives, stripCommandDirectives } from '../../utils/command-executor.js'
import { parseDirectives, executeDirectives, stripDirectives } from '../../utils/directives.js'
import { parsePipeDirectives, executePipeDirectives, stripPipeDirectives } from '../../utils/pipe-executor.js'
import { parseUploadDirectives, executeUploadDirectives, stripUploadDirectives } from '../../utils/upload-executor.js'
import { parsePageDirectives, executePageDirectives, stripPageDirectives } from '../../utils/page-executor.js'
import { dispatchOutputHooks } from '../../plugins/loader.js'
import { rotateSession, getSessionGrowth } from '../../ai/session-store.js'
import { resolveBackend } from '../../ai/types.js'
import type { AIResult } from '../../ai/types.js'
import { deriveBotId } from '../../config/bot-id.js'
import { recordCost } from '../../plugins/cost/index.js'
import { recordActivity } from '../../plugins/stats/activity-logger.js'
import { emitResponseComplete } from '../../dashboard/response-broker.js'
import { setLastResponse } from '../last-response-store.js'
import { extractDigest, setContext } from '../context-digest-store.js'
import type { ContextDigest } from '../context-digest-store.js'
import { recordResponse } from '../memory-consolidator.js'
import { isHostRestricted } from '../../auth/host-access.js'
import { recordTurn } from '../task-store.js'
import type { ProcessorContext } from './context.js'
import { settleRemoteQuota } from './remote-quota.js'
import { runAutoCommit } from './auto-commit.js'
import { sendResponseChunks } from './response-sender.js'
import { runCmdDirectives } from './cmd-directives.js'
import { dispatchCrossProjectTasks } from './cross-project-dispatch.js'

/**
 * How much a session must have grown past its own first-turn baseline before a
 * `status: done` is treated as a task boundary worth rotating at. Below this
 * the turn was cheap and the warm session is worth keeping.
 */
const TASK_ROTATE_GROWTH_TOKENS = 30_000

/** Every directive found in a reply, parsed from the text with @run lines removed. */
interface ReplyDirectives {
  readonly rawAfterRun: string
  readonly cmd: ReturnType<typeof parseCommandDirectives>
  readonly ai: ReturnType<typeof parseDirectives>
  readonly pipe: ReturnType<typeof parsePipeDirectives>
  readonly upload: ReturnType<typeof parseUploadDirectives>
  readonly page: ReturnType<typeof parsePageDirectives>
}

/** What the reply turned into after directives, output hooks and the [CTX] block. */
interface PreparedReply {
  readonly rawText: string
  readonly directives: ReplyDirectives
  readonly hookedText: string
  readonly digest: ContextDigest | null
  readonly digestCleaned: string
  /** The text the user sees. */
  readonly responseText: string
}

function recordRunStats(ctx: ProcessorContext, result: AIResult): void {
  recordCost({
    timestamp: Date.now(),
    costUsd: result.costUsd ?? 0,
    backend: result.backend,
    model: result.model,
    project: ctx.item.project.name,
    durationMs: result.durationMs,
    toolCount: ctx.toolCount,
  })

  recordActivity({
    timestamp: Date.now(),
    type: 'prompt_complete',
    project: ctx.item.project.name,
    backend: result.backend,
    model: result.model,
    durationMs: result.durationMs,
    costUsd: result.costUsd ?? 0,
    toolCount: ctx.toolCount,
    promptLength: ctx.item.prompt.length,
  })
}

// Parse directives BEFORE output hooks (e.g. mdfix) run,
// so filenames with underscores aren't escaped (REMOTE_SUCCESS → REMOTE\_SUCCESS)
function parseReplyDirectives(rawText: string): ReplyDirectives {
  const rawAfterRun = stripRunDirectives(rawText)
  return {
    rawAfterRun,
    cmd: parseCommandDirectives(rawAfterRun),
    ai: parseDirectives(rawAfterRun),
    pipe: parsePipeDirectives(rawAfterRun),
    upload: parseUploadDirectives(rawAfterRun),
    page: parsePageDirectives(rawAfterRun),
  }
}

/** The directives that act before the text is processed: @pipe, @upload, @page. */
async function runEarlyDirectives(ctx: ProcessorContext, d: ReplyDirectives): Promise<void> {
  // Execute @pipe directives (CloudPipe integration — before text processing)
  if (d.pipe.length > 0) {
    await executePipeDirectives(d.pipe, ctx.item.chatId, ctx.telegram)
  }

  // Execute @upload directives (file upload to upimg — before text processing)
  if (d.upload.length > 0) {
    await executeUploadDirectives(d.upload, ctx.item.chatId, ctx.telegram, ctx.item.project.path)
  }

  // Execute @page directives (publish a generated HTML page, send its URL)
  if (d.page.length > 0) {
    await executePageDirectives(d.page, ctx.item.chatId, ctx.telegram, ctx.item.project.path)
  }
}

// Strip all directives (@cmd + @file/@confirm/@notify + @upload + @page + @pipe) before output hooks.
// Each kind is stripped only when the parser found one.
function stripReplyDirectives(d: ReplyDirectives): string {
  const afterCmdStrip = d.cmd.length > 0 ? stripCommandDirectives(d.rawAfterRun) : d.rawAfterRun
  const afterAiStrip = d.ai.length > 0 ? stripDirectives(afterCmdStrip) : afterCmdStrip
  const afterUploadStrip = d.upload.length > 0 ? stripUploadDirectives(afterAiStrip) : afterAiStrip
  const afterPageStrip = d.page.length > 0 ? stripPageDirectives(afterUploadStrip) : afterUploadStrip
  return d.pipe.length > 0 ? stripPipeDirectives(afterPageStrip) : afterPageStrip
}

async function applyOutputHooks(ctx: ProcessorContext, textForHooks: string): Promise<string> {
  const hookResult = await dispatchOutputHooks(textForHooks, {
    projectPath: ctx.item.project.path,
    projectName: ctx.item.project.name,
    model: ctx.resolvedAI.model,
    backend: String(ctx.resolvedAI.backend),
    sessionId: ctx.item.sessionId ?? '',
  })

  if (hookResult.warnings.length > 0) {
    const warnText = hookResult.warnings.join('\n')
    ctx.telegram.sendMessage(ctx.item.chatId, `\u{26A0}\u{FE0F} ${warnText}`).catch(() => {})
  }
  return hookResult.text
}

/** Stats, quota, early directives, hooks and digest: everything before something is shown. */
async function prepareReply(ctx: ProcessorContext, result: AIResult): Promise<PreparedReply> {
  recordRunStats(ctx, result)

  // Settle remote quota (replace pre-reserve with actual turns)
  if (ctx.item.project.name === 'remote') {
    await settleRemoteQuota(ctx.item, ctx.toolCount + 1)
  }

  // Prefer resultText (clean final response from Claude CLI) over accumulated
  // (which includes intermediate text from ALL turns, including internal thinking)
  const rawText = result.resultText || ctx.accumulated || ''
  const directives = parseReplyDirectives(rawText)

  // NOTE: @file/@confirm/@notify are executed AFTER sendResponseChunks,
  // so button messages appear below the response text, not above.
  // @cmd is stripped here but executed AFTER the main text is sent.
  await runEarlyDirectives(ctx, directives)
  const hookedText = await applyOutputHooks(ctx, stripReplyDirectives(directives))

  // Extract [CTX] digest and strip from display text
  // NOTE: setContext() is deferred until AFTER @cmd execution,
  // so @cmd(/ctx) can still read the PREVIOUS digest, not this response's.
  const { digest, cleaned: digestCleaned } = hookedText
    ? extractDigest(hookedText)
    : { digest: null, cleaned: '' }

  if (hookedText) {
    setLastResponse(ctx.item.project.path, digestCleaned || hookedText)
  }

  // Always show the stripped text. extractDigest() returns digest: null when
  // a [CTX] block IS present but its status: is not one of the six valid
  // values — falling back to hookedText then dumped the raw [CTX]...[/CTX]
  // block into the chat while the stored copy was correctly stripped.
  const responseText = hookedText ? digestCleaned : hookedText
  return { rawText, directives, hookedText, digest, digestCleaned, responseText }
}

/**
 * Send the pictures the reply names, from the bot host's disk — not for
 * remote-only accounts or desktop clients (they could name any local picture).
 */
async function sendDetectedImages(ctx: ProcessorContext, responseText: string, hostRestricted: boolean): Promise<void> {
  const detectedImages = hostRestricted ? [] : detectImagePaths(responseText)
  const validImages = detectedImages.filter((p) => existsSync(p))

  const failedImages: string[] = []
  let imageChain = Promise.resolve()
  for (const imgPath of validImages) {
    imageChain = imageChain.then(() =>
      ctx.telegram.sendPhoto(ctx.item.chatId, Input.fromLocalFile(imgPath), {
        caption: imgPath,
      }).then(() => {})
    ).catch((err) => {
      console.error('[queue] sendPhoto error:', err)
      failedImages.push(imgPath)
    })
  }

  await imageChain

  if (failedImages.length > 0) {
    const names = failedImages.map((p) => p.split(/[\\/]/).pop()).join(', ')
    ctx.telegram.sendMessage(
      ctx.item.chatId,
      `\u{26A0}\u{FE0F} ${failedImages.length} \u{5F35}\u{5716}\u{7247}\u{50B3}\u{9001}\u{5931}\u{6557}: ${names}`,
    ).catch(() => {})
  }
}

/**
 * Store the digest AFTER @cmd execution, so @cmd(/ctx) reads the PREVIOUS
 * response's digest instead of the current one; then rotate at a task boundary.
 */
function storeDigest(ctx: ProcessorContext, reply: PreparedReply): void {
  const { hookedText, digestCleaned, digest } = reply
  if (hookedText) {
    setContext(ctx.item.project.path, digestCleaned || hookedText, digest)
  }
  if (!digest) return

  // Fold this turn into the task's append-only decision log on disk.
  recordTurn(ctx.item.project.path, digest)

  // Task boundary = the natural place to start a clean session, which is
  // the one idea worth taking from the phase-based spec-driven tools.
  //
  // But NOT on every `done`: the model marks most completed turns done,
  // and rotating each time would open a fresh session per turn — exactly
  // the bug that made this bot amnesiac in the first place, and it throws
  // away prompt-cache reuse too. Only rotate once the session has actually
  // accumulated, measured against its own first-turn baseline.
  if (digest.status !== 'done') return
  const backend = resolveBackend(ctx.item.ai.backend)
  const growth = getSessionGrowth(backend, ctx.item.project.path)
  if (growth >= TASK_ROTATE_GROWTH_TOKENS) {
    rotateSession(backend, ctx.item.project.path)
    console.error(
      `[task] done + grew ${Math.round(growth / 1000)}k — rotating so the next task starts clean`,
    )
  }
}

/**
 * Decide where the run stats go once the status send has settled.
 *
 * Run stats used to live in their own message, so every turn left a
 * "✅ 完成 …" line sitting next to the answer. When there IS a text answer
 * the stats ride along as its footer and the status message is removed, so
 * a turn leaves one message instead of two. With no text answer (images or
 * directives only) the status message is the sole feedback, so it stays.
 *
 * Returns the footer for the answer, or '' when the status message keeps the stats.
 */
async function placeRunStats(
  ctx: ProcessorContext,
  responseText: string,
  cost: string,
  totalTime: string,
): Promise<string> {
  const toolSummary = ctx.toolCount > 0
    ? ` | \u{1F527} ${ctx.toolCount} tools`
    : ''
  const statsFooter =
    `\n\n\u{2705} \`${ctx.aiLabel}\` \u{30FB} $${cost} \u{30FB} ${totalTime}\u{79D2}${toolSummary}`

  // The status send is fire-and-forget; wait for it before deciding what to
  // do with the message, or a fast turn would skip the cleanup entirely.
  await ctx.statusReady
  const foldStatsIntoAnswer = Boolean(responseText) && Boolean(ctx.statusMsg)

  if (ctx.statusMsg && !foldStatsIntoAnswer) {
    ctx.telegram.editMessageText(
      ctx.item.chatId, ctx.statusMsg.message_id, undefined,
      `\u{2705} *[${ctx.tag}]* \u{5B8C}\u{6210} | \`${ctx.aiLabel}\` | $${cost} | ${totalTime}\u{79D2}${toolSummary}`,
      { parse_mode: 'Markdown' }
    ).catch(() => {})
  }
  return foldStatsIntoAnswer ? statsFooter : ''
}

/** Send the text answer; a footer means the stats moved into it, so the status message goes. */
async function sendAnswer(ctx: ProcessorContext, reply: PreparedReply, statsFooter: string): Promise<void> {
  const hasConfirmDirective = reply.directives.ai.some((d) => d.type === 'confirm')
  await sendResponseChunks(ctx, reply.responseText, hasConfirmDirective, statsFooter)
  // Only now that the answer is actually out — a failed send must not leave
  // the user with no feedback at all.
  if (statsFooter && ctx.statusMsg) {
    ctx.telegram.deleteMessage(ctx.item.chatId, ctx.statusMsg.message_id).catch(() => {})
  }
}

/** Show the reply in the chat, then run what has to come after it. Order matters; see each step. */
async function deliverReply(
  ctx: ProcessorContext,
  reply: PreparedReply,
  cost: string,
  totalTime: string,
): Promise<void> {
  const { responseText, directives } = reply
  const statsFooter = await placeRunStats(ctx, responseText, cost, totalTime)

  const hostRestricted = isHostRestricted(ctx.item.chatId)
  await sendDetectedImages(ctx, responseText, hostRestricted)

  try {
    dispatchCrossProjectTasks(ctx.telegram, ctx.item, reply.rawText)
  } catch (err) {
    console.error('[queue] cross-project dispatch error:', err)
  }

  if (responseText) {
    await sendAnswer(ctx, reply, statsFooter)
  }

  // Commit and push only now that the answer is on the user's screen. This used
  // to run before the send, so every answer waited for git (two processes when
  // nothing changed; commit + merge + push, up to 30 s, when files did).
  // Still before @cmd (which may restart the bot) and before ctx.done(), so
  // the project lock covers the git work.
  await runAutoCommit(ctx)

  // Execute @file/@confirm/@notify AFTER finalize so buttons appear below response
  if (directives.ai.length > 0) {
    await executeDirectives(directives.ai, ctx.item.chatId, ctx.telegram, ctx.item.project.path)
  }

  // @cmd runs bot commands on the host with the owner's powers: never for a
  // remote-only account or a desktop client, confirmed or not.
  await runCmdDirectives(ctx, hostRestricted ? [] : directives.cmd)

  storeDigest(ctx, reply)

  // Trigger background memory consolidation (non-blocking)
  if (responseText) {
    recordResponse(ctx.item.project.path, responseText)
  }
}

/** End a turn that produced a result: prepare the reply, deliver it, finish. */
export async function handleRunnerResult(ctx: ProcessorContext, result: AIResult): Promise<void> {
  if (ctx.resolved) return
  clearTimeout(ctx.timer)
  try {
    const reply = await prepareReply(ctx, result)
    const totalTime = ((Date.now() - ctx.startTime) / 1000).toFixed(1)
    const cost = (result.costUsd ?? 0).toFixed(4)

    if (ctx.dashCmdId) {
      emitResponseComplete(
        ctx.dashCmdId,
        reply.responseText,
        deriveBotId(),
        result.costUsd ?? 0,
        Date.now() - ctx.startTime,
      )
    }

    if (ctx.isDashboard) {
      await runAutoCommit(ctx)
      ctx.done()
      return
    }

    await deliverReply(ctx, reply, cost, totalTime)
    ctx.done()
  } catch (err) {
    console.error('[queue] onResult error:', err)
    // A failed send must not leave the turn's file changes uncommitted
    // (a second run after a successful one finds nothing to do).
    await runAutoCommit(ctx)
    ctx.done()
  }
}
