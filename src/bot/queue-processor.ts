import type { Telegraf } from 'telegraf'
import type { BotContext } from '../types/context.js'
import type { QueueItem } from '../types/index.js'
import { setProcessor, setLockNotify, setSlotNotify, enqueue } from '../claude/queue.js'
import { getRunner, cancelAnyRunning } from '../ai/registry.js'
import { existsSync } from 'node:fs'
import { Input, Markup } from 'telegraf'
import { cleanupImage } from '../utils/image-downloader.js'
import { splitText } from '../utils/text-splitter.js'
import { detectImagePaths } from '../utils/image-detector.js'
import { parseCrossProjectTasks, stripRunDirectives } from '../utils/cross-project-parser.js'
import { parseCommandDirectives, stripCommandDirectives } from '../utils/command-executor.js'
import { parseDirectives, executeDirectives, stripDirectives } from '../utils/directives.js'
import { parsePipeDirectives, executePipeDirectives, stripPipeDirectives } from '../utils/pipe-executor.js'
import { parseUploadDirectives, executeUploadDirectives, stripUploadDirectives } from '../utils/upload-executor.js'
import { parsePageDirectives, executePageDirectives, stripPageDirectives } from '../utils/page-executor.js'
import { createFakeContext } from '../utils/fake-context.js'
import { isDangerousCmd, registerPendingCmd } from './cmd-guard.js'
import { dispatchPluginCommand, dispatchOutputHooks, isPluginCommand, getPluginModule } from '../plugins/loader.js'
import { getCoreCommandHandler } from './bot.js'
import { getRandomTidbit } from '../utils/idle-tidbits.js'
import { getAISessionId, shouldRotateSession, rotateSession, setSessionTokens, needsNewReminder, markNewReminded, consumeExpiryNotice, getReminderFacts, getSessionGrowth } from '../ai/session-store.js'
import { getActiveMachine } from './state.js'
import { detectChoices } from '../utils/choice-detector.js'
import { cleanMarkdown } from '../utils/markdown-cleaner.js'
import { generateSuggestions } from '../utils/suggestion-generator.js'
import { setSuggestions } from './suggestion-store.js'
import { setChoices } from './choice-store.js'
import { formatAILabel, resolveBackend } from '../ai/types.js'
import type { AIModelSelection, AIResult } from '../ai/types.js'
import { autoRoute } from '../ai/router.js'
import { setActiveRunner, updateRunnerTool, removeActiveRunner } from '../dashboard/runner-tracker.js'
import { deriveBotId } from '../config/bot-id.js'
import { recordCost } from '../plugins/cost/index.js'
import { recordActivity } from '../plugins/stats/activity-logger.js'
import { emitResponseChunk, emitResponseComplete, emitResponseError } from '../dashboard/response-broker.js'
import { setLastResponse } from './last-response-store.js'
import { extractDigest, setContext } from './context-digest-store.js'
import { recordResponse } from './memory-consolidator.js'
import { autoCommitAndPush } from '../utils/auto-commit.js'
import { reportCloudPipeDeploy } from './cloudpipe-deploy-report.js'
import { env } from '../config/env.js'
import { startDraft, updateDraft, finalizeDraft, cancelDraft, hasDraft, draftKeyFor } from './draft-sender.js'
import path from 'node:path'
import { isVirtualChat } from '../remote/virtual-chat-store.js'
import { isHostRestricted } from '../auth/host-access.js'
import { recordTurn } from './task-store.js'

const TIMEOUT_MS = 30 * 60 * 1000

/**
 * How much a session must have grown past its own first-turn baseline before a
 * `status: done` is treated as a task boundary worth rotating at. Below this
 * the turn was cheap and the warm session is worth keeping.
 */
const TASK_ROTATE_GROWTH_TOKENS = 30_000

// Track projects already warned about missing CLAUDE.md (once per bot lifetime)
const claudeMdWarned = new Set<string>()


interface ProcessorContext {
  readonly item: QueueItem
  readonly tag: string
  readonly isDashboard: boolean
  readonly dashCmdId: string | null
  readonly resolvedAI: Readonly<AIModelSelection>
  readonly aiLabel: string
  /** Live view of the status message — the send is fire-and-forget, so this is
   *  null until it resolves. Await statusReady before relying on it. */
  readonly statusMsg: { readonly message_id: number } | null
  /** Resolves when the status send has settled (immediately when there is none). */
  readonly statusReady: Promise<void>
  readonly startTime: number
  readonly telegram: Telegraf<BotContext>['telegram']
  accumulated: string
  /** Accumulates ALL text deltas across turns (never resets) for draft streaming */
  draftText: string
  toolCount: number
  resolved: boolean
  timer: ReturnType<typeof setTimeout>
  done: () => void
  draftActive: boolean
  draftStartPromise: Promise<number | null> | null
}

// --- Extracted result handler ---

async function handleRunnerResult(ctx: ProcessorContext, result: AIResult): Promise<void> {
  if (ctx.resolved) return
  clearTimeout(ctx.timer)
  try {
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

    // Settle remote quota (replace pre-reserve with actual turns)
    if (ctx.item.project.name === 'remote') {
      const turns = ctx.toolCount + 1
      // License settle (shared pool across devices)
      const { getVirtualChatLicenseKey } = await import('../remote/virtual-chat-store.js')
      const licKey = getVirtualChatLicenseKey(ctx.item.chatId)
      if (licKey) {
        const { settleLicense } = await import('../remote/license-store.js')
        settleLicense(licKey, turns)
      } else {
        // Allot settle (legacy remote quota)
        const allotMod = getPluginModule('allot') as Record<string, unknown> | undefined
        if (allotMod?.settle) {
          (allotMod.settle as (c: number, t: number | undefined, turns: number) => void)(
            ctx.item.chatId, ctx.item.threadId, turns,
          )
        }
      }
    }

    // Prefer resultText (clean final response from Claude CLI) over accumulated
    // (which includes intermediate text from ALL turns, including internal thinking)
    const rawText = result.resultText || ctx.accumulated || ''

    // Parse directives BEFORE output hooks (e.g. mdfix) run,
    // so filenames with underscores aren't escaped (REMOTE_SUCCESS → REMOTE\_SUCCESS)
    const rawAfterRun = stripRunDirectives(rawText)
    const cmdDirectives = parseCommandDirectives(rawAfterRun)
    const aiDirectives = parseDirectives(rawAfterRun)
    const pipeDirectives = parsePipeDirectives(rawAfterRun)
    const uploadDirectives = parseUploadDirectives(rawAfterRun)
    const pageDirectives = parsePageDirectives(rawAfterRun)

    // NOTE: @file/@confirm/@notify are executed AFTER sendResponseChunks (below)
    // so button messages appear below the response text, not above.

    // Execute @pipe directives (CloudPipe integration — before text processing)
    if (pipeDirectives.length > 0) {
      await executePipeDirectives(pipeDirectives, ctx.item.chatId, ctx.telegram)
    }

    // Execute @upload directives (file upload to upimg — before text processing)
    if (uploadDirectives.length > 0) {
      await executeUploadDirectives(uploadDirectives, ctx.item.chatId, ctx.telegram, ctx.item.project.path)
    }

    // Execute @page directives (publish a generated HTML page, send its URL)
    if (pageDirectives.length > 0) {
      await executePageDirectives(pageDirectives, ctx.item.chatId, ctx.telegram, ctx.item.project.path)
    }

    // Strip all directives (@cmd + @file/@confirm/@notify + @upload + @pipe) before output hooks
    // NOTE: @cmd is stripped here but executed AFTER main text is sent (below)
    const afterCmdStrip = cmdDirectives.length > 0
      ? stripCommandDirectives(rawAfterRun)
      : rawAfterRun
    const afterAiStrip = aiDirectives.length > 0
      ? stripDirectives(afterCmdStrip)
      : afterCmdStrip
    const afterUploadStrip = uploadDirectives.length > 0
      ? stripUploadDirectives(afterAiStrip)
      : afterAiStrip
    const afterPageStrip = pageDirectives.length > 0
      ? stripPageDirectives(afterUploadStrip)
      : afterUploadStrip
    const textForHooks = pipeDirectives.length > 0
      ? stripPipeDirectives(afterPageStrip)
      : afterPageStrip

    const hookResult = await dispatchOutputHooks(textForHooks, {
      projectPath: ctx.item.project.path,
      projectName: ctx.item.project.name,
      model: ctx.resolvedAI.model,
      backend: String(ctx.resolvedAI.backend),
      sessionId: ctx.item.sessionId ?? '',
    })
    const hookedText = hookResult.text

    if (hookResult.warnings.length > 0) {
      const warnText = hookResult.warnings.join('\n')
      ctx.telegram.sendMessage(ctx.item.chatId, `\u{26A0}\u{FE0F} ${warnText}`).catch(() => {})
    }

    // Extract [CTX] digest and strip from display text
    // NOTE: setContext() is deferred until AFTER @cmd execution (below),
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
    const totalTime = ((Date.now() - ctx.startTime) / 1000).toFixed(1)
    const cost = (result.costUsd ?? 0).toFixed(4)

    if (ctx.dashCmdId) {
      emitResponseComplete(
        ctx.dashCmdId,
        responseText,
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

    const toolSummary = ctx.toolCount > 0
      ? ` | \u{1F527} ${ctx.toolCount} tools`
      : ''

    // Run stats used to live in their own message, so every turn left a
    // "✅ 完成 …" line sitting next to the answer. When there IS a text answer
    // the stats ride along as its footer and the status message is removed, so
    // a turn leaves one message instead of two. With no text answer (images or
    // directives only) the status message is the sole feedback, so it stays.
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

    // Images named in the reply are sent from the bot host's disk — not for
    // remote-only accounts or desktop clients (they could name any local picture).
    const hostRestricted = isHostRestricted(ctx.item.chatId)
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

    try {
      dispatchCrossProjectTasks(ctx.telegram, ctx.item, rawText)
    } catch (err) {
      console.error('[queue] cross-project dispatch error:', err)
    }

    const hasConfirmDirective = aiDirectives.some((d) => d.type === 'confirm')

    if (responseText) {
      await sendResponseChunks(
        ctx,
        responseText,
        hasConfirmDirective,
        foldStatsIntoAnswer ? statsFooter : '',
      )
      // Only now that the answer is actually out — a failed send must not leave
      // the user with no feedback at all.
      if (foldStatsIntoAnswer && ctx.statusMsg) {
        ctx.telegram.deleteMessage(ctx.item.chatId, ctx.statusMsg.message_id).catch(() => {})
      }
    }

    // Commit and push only now that the answer is on the user's screen. This used
    // to run before the send, so every answer waited for git (two processes when
    // nothing changed; commit + merge + push, up to 30 s, when files did).
    // Still before @cmd (which may restart the bot) and before ctx.done(), so
    // the project lock covers the git work.
    await runAutoCommit(ctx)

    // Execute @file/@confirm/@notify AFTER finalize so buttons appear below response
    if (aiDirectives.length > 0) {
      await executeDirectives(aiDirectives, ctx.item.chatId, ctx.telegram, ctx.item.project.path)
    }

    // Execute @cmd directives AFTER main text is sent,
    // so restart confirmations etc. appear BELOW the response
    const CMD_TIMEOUT_MS = 60_000
    // @cmd runs bot commands on the host with the owner's powers: never for a
    // remote-only account or a desktop client, confirmed or not.
    for (const cmd of hostRestricted ? [] : cmdDirectives) {
      try {
        // Dangerous commands never auto-execute from AI output (prompt-injection
        // path via /bv, /sniff, browse) — ask the user with an inline confirm.
        if (isDangerousCmd(cmd.name)) {
          const guardId = registerPendingCmd(cmd.name, cmd.command, ctx.item.chatId)
          await ctx.telegram.sendMessage(
            ctx.item.chatId,
            `🛡️ AI 想執行 \`${cmd.command}\` — 需要你確認`,
            {
              parse_mode: 'Markdown',
              reply_markup: {
                inline_keyboard: [[
                  { text: '✅ 執行', callback_data: `cmdrun:${guardId}` },
                  { text: '❌ 略過', callback_data: `cmdskip:${guardId}` },
                ]],
              },
            }
          ).catch((err) => console.error('[queue] @cmd confirm send failed:', err))
          continue
        }

        const fakeCtx = createFakeContext({
          chatId: ctx.item.chatId,
          commandText: cmd.command,
          telegram: ctx.telegram,
        })
        const coreHandler = getCoreCommandHandler(cmd.name)
        const handler = coreHandler
          ?? (isPluginCommand(cmd.name) ? (c: BotContext) => dispatchPluginCommand(cmd.name, c) : null)

        if (handler) {
          await Promise.race([
            handler(fakeCtx),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`@cmd(${cmd.command}) 執行逾時 (${CMD_TIMEOUT_MS / 1000}s)`)), CMD_TIMEOUT_MS)
            ),
          ])
        } else {
          // AI 自己下了不存在的指令 — 不騷擾使用者，只記 log 方便除錯
          // 常見原因：該 bot 沒啟用對應 plugin（例如 bot2~bot6 沒啟用 vault）
          console.error(`[queue] @cmd skipped — unknown command: ${cmd.command} (plugin may not be enabled)`)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[queue] @cmd(${cmd.command}) failed:`, msg)
        ctx.telegram.sendMessage(ctx.item.chatId,
          `⚠️ @cmd(${cmd.command}) 失敗: ${msg}`
        ).catch(() => {})
      }
    }

    // Store context digest AFTER @cmd execution, so @cmd(/ctx) reads
    // the PREVIOUS response's digest instead of the current one
    if (hookedText) {
      setContext(ctx.item.project.path, digestCleaned || hookedText, digest)
    }

    if (digest) {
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
      if (digest.status === 'done') {
        const backend = resolveBackend(ctx.item.ai.backend)
        const growth = getSessionGrowth(backend, ctx.item.project.path)
        if (growth >= TASK_ROTATE_GROWTH_TOKENS) {
          rotateSession(backend, ctx.item.project.path)
          console.error(
            `[task] done + grew ${Math.round(growth / 1000)}k — rotating so the next task starts clean`,
          )
        }
      }
    }

    // Trigger background memory consolidation (non-blocking)
    if (responseText) {
      recordResponse(ctx.item.project.path, responseText)
    }

    ctx.done()
  } catch (err) {
    console.error('[queue] onResult error:', err)
    // A failed send must not leave the turn's file changes uncommitted
    // (a second run after a successful one finds nothing to do).
    await runAutoCommit(ctx)
    ctx.done()
  }
}

/** AUTO_COMMIT: commit what the turn changed, push, and say so. Never throws. */
async function runAutoCommit(ctx: ProcessorContext): Promise<void> {
  if (!env.AUTO_COMMIT) return
  try {
    const commitResult = await autoCommitAndPush(ctx.item.project.path, ctx.item.prompt)
    if (commitResult && !ctx.isDashboard) {
      const pushStatus = commitResult.pushed
        ? 'pushed \u2713'
        : commitResult.pushError
          ? 'push failed'
          : 'local only'
      ctx.telegram.sendMessage(
        ctx.item.chatId,
        `\u{1F4E6} *[${ctx.tag}]* Auto-commit: ${commitResult.filesChanged} files | ${pushStatus}\n\`${commitResult.commitMessage}\``,
        { parse_mode: 'Markdown' },
      ).catch(() => {})
      // If this is a CloudPipe project, track + report whether it actually
      // went LIVE (fire-and-forget — don't block the queue).
      void reportCloudPipeDeploy(
        ctx.item.project, commitResult, ctx.item.chatId, ctx.telegram, ctx.tag,
      )
    }
  } catch (err) {
    console.error('[queue] auto-commit error:', err)
  }
}

async function sendResponseChunks(
  ctx: ProcessorContext,
  responseText: string,
  hasConfirmDirective = false,
  /** Appended to the final message so the run stats need no message of their own. */
  footer = '',
): Promise<void> {
  // Wait for any pending startDraft to resolve before checking draftActive.
  // Without this, fast responses cause a race: onResult fires before startDraft
  // resolves, so draftActive is still false → sends a duplicate message.
  if (ctx.draftStartPromise) {
    const draftId = await ctx.draftStartPromise
    if (draftId !== null) {
      ctx.draftActive = true
    }
    ctx.draftStartPromise = null
  }

  // Skip auto choice detection when @confirm directive exists (avoids duplicate buttons)
  const choiceResult = hasConfirmDirective
    ? { type: 'none' as const, choices: [] }
    : detectChoices(responseText)
  let replyButtons: ReturnType<typeof Markup.inlineKeyboard> | undefined

  if (choiceResult.type === 'yesno') {
    replyButtons = Markup.inlineKeyboard([
      choiceResult.choices.map((c, i) =>
        Markup.button.callback(c.label, `confirm:${i === 0 ? 'yes' : 'no'}`)
      ),
    ])
  } else if (choiceResult.type === 'options') {
    const choiceValues = choiceResult.choices.map((c) => c.value)
    setChoices(ctx.item.chatId, ctx.item.project.path, choiceValues)
    replyButtons = Markup.inlineKeyboard(
      choiceResult.choices.map((c, i) => [
        Markup.button.callback(c.label, `choice:${i}`),
      ])
    )
  }

  const cleaned = cleanMarkdown(responseText)

  // If draft was active, finalize with full accumulated text (not just last turn)
  const hadDraft = ctx.draftActive
  if (hadDraft) {
    // draftText has ALL turns — strip directives + CTX so user sees full process
    const draftStripped = stripPipeDirectives(stripPageDirectives(stripUploadDirectives(
      stripDirectives(stripCommandDirectives(stripRunDirectives(ctx.draftText))),
    )))
    const { cleaned: draftDigestCleaned } = extractDigest(draftStripped)
    const draftCleaned = cleanMarkdown(draftDigestCleaned || draftStripped)
    const botLabel = `\`[${deriveBotId()}]\` `
    await finalizeDraft(
      ctx.telegram,
      ctx.item.chatId,
      draftKeyFor(ctx.item.chatId, ctx.item.project.path, ctx.item.threadId),
      botLabel + (draftCleaned || cleaned) + footer,
    )
    ctx.draftActive = false

    // If there are choice buttons, send them separately (draft can't attach buttons)
    if (replyButtons) {
      try {
        await ctx.telegram.sendMessage(
          ctx.item.chatId,
          '\u200B', // invisible character — question is already in the response above
          { ...replyButtons }
        )
      } catch {
        // Ignore button send error
      }
    }
  } else {
    // No draft: send message chunks as usual
    const botLabel = `\`[${deriveBotId()}]\` `
    const chunks = splitText(botLabel + cleaned + footer, 4096)
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]
      const isLast = i === chunks.length - 1
      const extra = isLast && replyButtons ? { ...replyButtons } : {}
      try {
        await ctx.telegram.sendMessage(ctx.item.chatId, chunk, { parse_mode: 'Markdown', ...extra })
      } catch {
        // Plain-text fallback for broken Markdown — but a hard failure here
        // (429, network) must not abort the remaining chunks.
        try {
          await ctx.telegram.sendMessage(ctx.item.chatId, chunk, Object.keys(extra).length > 0 ? extra : undefined)
        } catch (err) {
          console.error('[queue] chunk send failed:', err instanceof Error ? err.message : err)
        }
      }
    }
  }

  // Generate smart follow-up suggestions (async, non-blocking)
  if (choiceResult.type === 'none') {
    generateSuggestions(responseText, ctx.item.project.name)
      .then(async (suggestions) => {
        if (suggestions.length === 0) return

        setSuggestions(ctx.item.chatId, ctx.item.project.path, suggestions)

        const buttons = Markup.inlineKeyboard(
          suggestions.map((s, i) => [
            Markup.button.callback(`${s}`, `suggest:${i}`),
          ])
        )

        await ctx.telegram.sendMessage(
          ctx.item.chatId,
          '\u{1F4A1} *\u{5EFA}\u{8B70}\u{4E0B}\u{4E00}\u{6B65}*',
          { parse_mode: 'Markdown', ...buttons },
        )
      })
      .catch(() => { /* silent fail */ })
  }
}

// --- Extracted error handler ---

function handleRunnerError(ctx: ProcessorContext, error: string): void {
  if (ctx.resolved) return
  clearTimeout(ctx.timer)

  // Allot: 429 detection — trigger adaptive budget decrease
  if (error.includes('429') || error.toLowerCase().includes('rate limit')) {
    const allotMod = getPluginModule('allot') as Record<string, unknown> | undefined
    if (allotMod?.on429Detected) {
      (allotMod.on429Detected as () => void)()
    }
  }

  // Release pre-reserve on error (0 actual turns)
  if (ctx.item.project.name === 'remote') {
    void import('../remote/virtual-chat-store.js').then(({ getVirtualChatLicenseKey }) => {
      const licKey = getVirtualChatLicenseKey(ctx.item.chatId)
      if (licKey) {
        void import('../remote/license-store.js').then(({ settleLicense }) => {
          settleLicense(licKey, 0)
        })
      } else {
        const allotMod = getPluginModule('allot') as Record<string, unknown> | undefined
        if (allotMod?.settle) {
          (allotMod.settle as (c: number, t: number | undefined, turns: number) => void)(
            ctx.item.chatId, ctx.item.threadId, 0,
          )
        }
      }
    })
  }

  if (ctx.dashCmdId) {
    emitResponseError(ctx.dashCmdId, error)
  }
  if (ctx.isDashboard) {
    ctx.done()
    return
  }
  if (ctx.statusMsg) {
    ctx.telegram.editMessageText(
      ctx.item.chatId, ctx.statusMsg.message_id, undefined,
      `\u{274C} *[${ctx.tag}]* \u{932F}\u{8AA4}\n\n\`${error}\``,
      { parse_mode: 'Markdown' }
    )
      .then(() => ctx.done())
      .catch(() => {
        ctx.telegram.editMessageText(
          ctx.item.chatId, ctx.statusMsg!.message_id, undefined,
          `Error: ${error}`
        )
          .then(() => ctx.done())
          .catch(() => ctx.done())
      })
  } else {
    ctx.done()
  }
}

// --- Main processor setup ---

export function setupQueueProcessor(bot: Telegraf<BotContext>): void {
  const { telegram } = bot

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

  setProcessor(async (item: QueueItem) => {
    const { telegram } = bot
    const tag = item.project.name
    const isDashboard = item.chatId === 0
    const dashCmdId = item.dashboardCommandId ?? null
    const resolvedAI: AIModelSelection = item.ai.backend === 'auto'
      ? autoRoute(item.prompt, true)
      : item.ai
    const aiLabel = formatAILabel(resolvedAI)
    const backend = resolvedAI.backend

    // A failed status send (e.g. 429) must not throw the whole prompt away —
    // run without the status message instead.
    // Deliberately NOT awaited. This is a progress message, and blocking on a
    // Telegram round-trip here delayed spawning the CLI by ~250ms on every
    // single turn (worse under 429 or a slow link) — pure dead time before any
    // work started. Every consumer already guards on statusMsg being null, and
    // the completion/error paths await statusReady before touching it, so a
    // fast turn cannot leave an orphaned "處理中" behind.
    let statusMsg: { readonly message_id: number } | null = null
    const statusReady: Promise<void> = isDashboard
      ? Promise.resolve()
      : telegram.sendMessage(
          item.chatId,
          `\u{1F680} *[${tag}]* \u{8655}\u{7406}\u{4E2D}...\n\`${aiLabel}\``,
          { parse_mode: 'Markdown' }
        ).then((m) => { statusMsg = m }).catch((err) => {
          console.error('[queue] status message send failed:', err instanceof Error ? err.message : err)
        })

    // One-time warning if project has no CLAUDE.md (slows down Claude significantly)
    // Skip for remote paths (remote:label) — CLAUDE.md is on the remote machine
    const isRemote = item.project.path.startsWith('remote:') || item.project.path.startsWith('flaude:')
    if (!isDashboard && !isRemote && !claudeMdWarned.has(item.project.path)) {
      claudeMdWarned.add(item.project.path)
      const hasClaude = existsSync(path.join(item.project.path, 'CLAUDE.md'))
      if (!hasClaude) {
        telegram.sendMessage(
          item.chatId,
          `\u{1F4A1} *[${tag}]* \u{6B64}\u{5C08}\u{6848}\u{6C92}\u{6709} CLAUDE.md\u{FF0C}\u{53EF}\u{80FD}\u{6703}\u{8B93} Claude \u{8655}\u{7406}\u{8F03}\u{6162}\u{3002}\u{5EFA}\u{8B70}\u{7528} /claudemd \u{751F}\u{6210}\u{3002}`,
          { parse_mode: 'Markdown', disable_notification: true },
        ).catch(() => {})
      }
    }

    return new Promise<void>((resolve) => {
      const toolNames: string[] = []
      const startTime = Date.now()

      const typingInterval = isDashboard
        ? null
        : setInterval(() => {
            telegram.sendChatAction(item.chatId, 'typing').catch(() => {})
          }, 5000)
      if (!isDashboard) {
        telegram.sendChatAction(item.chatId, 'typing').catch(() => {})
      }

      const cleanupImages = () => {
        for (const imagePath of item.imagePaths) {
          cleanupImage(imagePath)
        }
      }

      let tidbitTimer: ReturnType<typeof setTimeout> | null = null
      const tidbitMsgIds: number[] = []

      // Build processor context (shared state for result/error handlers)
      const ctx: ProcessorContext = {
        item, tag, isDashboard, dashCmdId, resolvedAI, aiLabel,
        get statusMsg() { return statusMsg },
        statusReady, startTime, telegram,
        accumulated: '',
        draftText: '',
        toolCount: 0,
        resolved: false,
        timer: undefined as unknown as ReturnType<typeof setTimeout>,
        done: undefined as unknown as () => void,
        draftActive: false,
        draftStartPromise: null,
      }

      ctx.done = () => {
        if (ctx.resolved) return
        ctx.resolved = true
        removeActiveRunner(item.project.path)
        if (typingInterval) clearInterval(typingInterval)
        clearInterval(tickInterval)
        clearTimeout(longRunTimer)
        if (tidbitTimer) clearTimeout(tidbitTimer)
        if (!isDashboard) {
          for (const msgId of tidbitMsgIds) {
            telegram.deleteMessage(item.chatId, msgId).catch(() => {})
          }
        }
        // Cancel any active draft
        if (ctx.draftActive) {
          cancelDraft(draftKeyFor(item.chatId, item.project.path, item.threadId))
        }
        cleanupImages()
        resolve()
      }

      ctx.timer = setTimeout(() => {
        if (ctx.resolved) return
        cancelAnyRunning(item.project.path)
        if (dashCmdId) {
          emitResponseError(dashCmdId, 'Timeout (30 min)')
        }
        if (statusMsg) {
          telegram.editMessageText(
            item.chatId, statusMsg.message_id, undefined,
            `\u{23F0} *[${tag}]* \u{903E}\u{6642} (30 \u{5206}\u{9418})`,
            { parse_mode: 'Markdown' }
          ).catch(() => {})
        }
        ctx.done()
      }, TIMEOUT_MS)

      // Update status message with elapsed time + tool progress.
      //
      // The 5s floor is unconditional. It used to be bypassed whenever the tool
      // count changed, so a turn that read 20 files fired 20 editMessageText
      // calls in a few seconds — on top of the 5s tick, sendChatAction, and the
      // draft edits on another message in the same chat. Telegram's per-chat
      // budget is roughly one message a second, so this reliably earned 429s;
      // and because this path swallows errors without honouring retry_after
      // (unlike draft-sender), the throwaway status edits kept hammering while
      // the actual content draft sat in a multi-second cooldown. The tool count
      // is still shown, just coalesced onto the next tick.
      let lastUpdateTime = 0
      const updateStatus = (): void => {
        if (ctx.resolved || !statusMsg) return
        const now = Date.now()
        if (now - lastUpdateTime < 5_000) return
        lastUpdateTime = now
        const elapsed = ((now - startTime) / 1000).toFixed(0)
        const toolInfo = ctx.toolCount > 0
          ? `\n\u{1F527} Tools: ${ctx.toolCount} (${[...new Set(toolNames)].slice(-4).join(', ')})`
          : ''
        telegram.editMessageText(
          item.chatId, statusMsg.message_id, undefined,
          `\u{1F680} *[${tag}]* ${elapsed}s | \`${aiLabel}\`${toolInfo}`,
          { parse_mode: 'Markdown' }
        ).catch(() => {})
      }

      const tickInterval = setInterval(updateStatus, 5000)

      // Long-running task reminder (120s)
      const LONG_RUN_MS = 120_000
      const longRunTimer = setTimeout(() => {
        if (ctx.resolved || isDashboard) return
        telegram.sendMessage(
          item.chatId,
          `\u{23F3} *[${tag}]* 還在處理中。如果要取消任務，傳 /cancel`,
          { parse_mode: 'Markdown', disable_notification: true },
        ).catch(() => {})
      }, LONG_RUN_MS)

      // Idle entertainment: send fun tidbits during long waits (silent — no notification)
      // Skip for dashboard and Electron virtual chats (annoying in desktop app).
      // Disabled entirely when TIDBITS_ENABLED=false.
      if (env.TIDBITS_ENABLED && !isDashboard && !isVirtualChat(item.chatId)) {
        const TIDBIT_DELAY_MS = 15_000
        const TIDBIT_INTERVAL_MS = 30_000 + Math.random() * 15_000

        tidbitTimer = setTimeout(async function sendTidbit() {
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
      }

      // Track active runner for dashboard heartbeat. For remote sessions, tag
      // which machine this runner is acting on so the dashboard can group
      // activity by machine.
      const runnerMachine = item.project.path.startsWith('remote:')
        ? getActiveMachine(item.chatId, item.threadId)
        : undefined
      setActiveRunner(item.project.path, {
        projectPath: item.project.path,
        projectName: item.project.name,
        backend: String(backend),
        model: resolvedAI.model,
        elapsedMs: 0,
        toolCount: 0,
        lastTool: null,
        machine: runnerMachine,
      })

      // Auto-rotate bloated sessions BEFORE the model's lossy auto-compact fires
      // (primary trigger: context-window occupancy crossed ROTATE_AT_TOKENS).
      // On rotation we seed the fresh session with the stored [CTX] digest so the
      // conversation keeps continuity regardless of this message's length —
      // claude-runner only auto-injects the digest for short/affirmative replies.
      const resolvedBackend = resolveBackend(resolvedAI.backend)
      if (shouldRotateSession(resolvedBackend, item.project.path)) {
        const count = rotateSession(resolvedBackend, item.project.path)
        // No prepend here — rotation clears the session, so freshSessionId below
        // comes back null and claude-runner injects the [CTX] digest itself
        // (single injection path; previously this double-injected on short replies).
        // Not announced in the chat: it is routine housekeeping that continues
        // from the digest, and the notice was showing up constantly. Log only.
        console.error(`[session] ${tag}: auto-rotated after ${count} turns (context near limit) — continuing from digest`)
      }

      // Re-fetch session ID at execution time (not the stale one from enqueue time)
      // This ensures we use the latest session after previous tasks complete.
      const freshSessionId = getAISessionId(resolvedBackend, item.project.path)

      // TTL expiry: getAISessionId just auto-expired an idle (>4h) session and
      // opened a fresh one. Tell the user so "amnesia" is never silent — the
      // runner is seeding the stored digest, so continuity is preserved.
      if (!isDashboard && freshSessionId === null && consumeExpiryNotice(resolvedBackend, item.project.path)) {
        telegram.sendMessage(
          item.chatId,
          `\u{1F9E0} *[${tag}]* \u{8DDD}\u{4E0A}\u{6B21}\u{5C0D}\u{8A71}\u{8D85}\u{904E} 4 \u{5C0F}\u{6642}\u{FF0C}\u{5DF2}\u{958B}\u{65B0} session\u{FF08}\u{7528}\u{4E0A}\u{6B21}\u{6458}\u{8981}\u{63A5}\u{7E8C}\u{FF09}\u{3002}\u{8981}\u{5F9E}\u{982D}\u{958B}\u{5C31}\u{6253} /new`,
          { parse_mode: 'Markdown', disable_notification: true },
        ).catch(() => {})
      }

      const runner = getRunner(backend)
      runner.run({
        prompt: item.prompt,
        projectPath: item.project.path,
        projectName: item.project.name,
        model: resolvedAI.model,
        sessionId: freshSessionId,
        imagePaths: item.imagePaths,
        chatId: item.chatId,
        maxTurns: item.maxTurns,
        yolo: item.yolo,
        onTextDelta: async (delta, acc) => {
          ctx.accumulated = acc
          ctx.draftText += delta
          if (dashCmdId) {
            emitResponseChunk(dashCmdId, delta, acc)
          }

          // Stream to Telegram draft (private chat only)
          // Uses draftText (never resets) so text grows across tool-use turns
          if (!isDashboard) {
            if (!ctx.draftActive && !ctx.draftStartPromise) {
              ctx.draftStartPromise = startDraft(
                telegram,
                item.chatId,
                draftKeyFor(item.chatId, item.project.path, item.threadId),
                ctx.draftText,
              )
              const draftId = await ctx.draftStartPromise
              if (draftId !== null) {
                ctx.draftActive = true
              }
              ctx.draftStartPromise = null
            } else if (ctx.draftActive) {
              await updateDraft(
                telegram,
                item.chatId,
                draftKeyFor(item.chatId, item.project.path, item.threadId),
                ctx.draftText,
              )
            }
          }
        },
        onToolUse: (toolName) => {
          ctx.toolCount++
          toolNames.push(toolName)
          updateRunnerTool(item.project.path, toolName)
          updateStatus()
        },
        onResult: (result) => {
          if (result.contextTokens) {
            setSessionTokens(resolvedBackend, item.project.path, result.contextTokens)
          }
          // One-time heads-up once the conversation grows long, so the user
          // knows they can start fresh with /new (auto-rotation still happens
          // later at the token threshold). Real chats only.
          if (!isDashboard && !isVirtualChat(item.chatId) &&
              needsNewReminder(resolvedBackend, item.project.path)) {
            markNewReminded(resolvedBackend, item.project.path)
            // Say what actually accumulated. The old wording asserted "有點長"
            // with no number behind it, and fired on brand-new conversations.
            const facts = getReminderFacts(resolvedBackend, item.project.path)
            const growthK = Math.round(facts.growth / 1000)
            const detail = growthK > 0
              ? `\u{5DF2}\u{7D2F}\u{7A4D} ${facts.turns} \u{8F2A}\u{FF0C}\u{8108}\u{7D61}\u{6210}\u{9577}\u{7D04} ${growthK}k tokens\u{3002}`
              : `\u{5DF2}\u{7D2F}\u{7A4D} ${facts.turns} \u{8F2A}\u{3002}`
            telegram.sendMessage(
              item.chatId,
              `\u{1F4AC} ${detail}\u{5982}\u{679C}\u{89BA}\u{5F97}\u{6211}\u{958B}\u{59CB}\u{5FD8}\u{6771}\u{5FD8}\u{897F}，\u{53EF}\u{4EE5}\u{7528} /new \u{958B}\u{4E58}\u{6DE8}\u{7684}\u{65B0}\u{5C0D}\u{8A71}（\u{91CD}\u{9EDE}\u{6703}\u{81EA}\u{52D5}\u{6458}\u{8981}\u{63A5}\u{7E8C}）\u{3002}`,
              { disable_notification: true },
            ).catch(() => {})
          }
          handleRunnerResult(ctx, result)
        },
        onError: (error) => { handleRunnerError(ctx, error) },
        onStaleRetry: () => {
          // Claude CLI 那邊的 session 檔過期了 — 已自動清 session 重跑，
          // 這裡通知使用者「剛剛真的忘了」，避免莫名其妙的失憶感。
          if (!isDashboard) {
            telegram.sendMessage(
              item.chatId,
              '🧠 Claude session 過期，已自動重啟新對話（上下文可能不完整）',
              { disable_notification: true },
            ).catch(() => {})
          }
        },
      })
    })
  })
}

function dispatchCrossProjectTasks(
  telegram: Telegraf<BotContext>['telegram'],
  sourceItem: QueueItem,
  responseText: string
): void {
  const tasks = parseCrossProjectTasks(responseText)
  if (tasks.length === 0) return

  for (const task of tasks) {
    // A delegation that cannot be delivered must be reported, never dropped:
    // the @run line is stripped from the reply either way, so staying silent
    // leaves the user believing the work was handed off.
    if (!task.project) {
      telegram.sendMessage(
        sourceItem.chatId,
        `\u{26A0}\u{FE0F} *\u{7121}\u{6CD5}\u{59D4}\u{6D3E}* \u{2014} \u{627E}\u{4E0D}\u{5230}\u{5C08}\u{6848} \`${task.projectName}\`\n` +
          `\u{4EFB}\u{52D9}\u{672A}\u{57F7}\u{884C}：${task.prompt.slice(0, 150)}${task.prompt.length > 150 ? '...' : ''}\n` +
          `\u{540D}\u{7A31}\u{53EF}\u{80FD}\u{6253}\u{932F}\u{3001}\u{4E0D}\u{5728} PROJECTS_BASE_DIR \u{7BC4}\u{570D}\u{5185}，\u{6216}\u{7B26}\u{5408}\u{591A}\u{500B}\u{5C08}\u{6848}\u{800C}\u{7121}\u{6CD5}\u{5224}\u{5225}\u{3002}`,
        { parse_mode: 'Markdown' },
      ).catch(() => {})
      continue
    }

    if (task.project.path === sourceItem.project.path) {
      telegram.sendMessage(
        sourceItem.chatId,
        `\u{26A0}\u{FE0F} *\u{8DF3}\u{904E}\u{59D4}\u{6D3E}* \u{2014} \`${task.projectName}\` \u{5C31}\u{662F}\u{76EE}\u{524D}\u{5C08}\u{6848}，\u{4E0D}\u{80FD}\u{59D4}\u{6D3E}\u{7D66}\u{81EA}\u{5DF1}\u{3002}\n` +
          `\u{4EFB}\u{52D9}\u{672A}\u{57F7}\u{884C}：${task.prompt.slice(0, 150)}${task.prompt.length > 150 ? '...' : ''}`,
        { parse_mode: 'Markdown' },
      ).catch(() => {})
      continue
    }

    const sessionId = getAISessionId(
      sourceItem.ai.backend === 'auto' ? 'claude' : sourceItem.ai.backend,
      task.project.path,
    )

    enqueue({
      chatId: sourceItem.chatId,
      prompt: task.prompt,
      project: task.project,
      ai: sourceItem.ai,
      sessionId,
      imagePaths: [],
    })

    telegram.sendMessage(
      sourceItem.chatId,
      `\u{1F916} *[${sourceItem.project.name}]* \u{81EA}\u{52D5}\u{59D4}\u{6D3E}\u{8DE8}\u{5C08}\u{6848}\u{4EFB}\u{52D9}\n\u{27A1}\u{FE0F} [${task.project.name}] ${task.prompt.slice(0, 100)}${task.prompt.length > 100 ? '...' : ''}`,
      { parse_mode: 'Markdown' }
    ).catch(() => {})
  }
}
