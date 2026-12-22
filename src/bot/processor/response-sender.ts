import { Markup } from 'telegraf'
import { splitText } from '../../utils/text-splitter.js'
import { stripRunDirectives } from '../../utils/cross-project-parser.js'
import { stripCommandDirectives } from '../../utils/command-executor.js'
import { stripDirectives } from '../../utils/directives.js'
import { stripPipeDirectives } from '../../utils/pipe-executor.js'
import { stripUploadDirectives } from '../../utils/upload-executor.js'
import { stripPageDirectives } from '../../utils/page-executor.js'
import { detectChoices } from '../../utils/choice-detector.js'
import type { ChoiceResult } from '../../utils/choice-detector.js'
import { cleanMarkdown } from '../../utils/markdown-cleaner.js'
import { generateSuggestions } from '../../utils/suggestion-generator.js'
import { setSuggestions } from '../suggestion-store.js'
import { setChoices } from '../choice-store.js'
import { deriveBotId } from '../../config/bot-id.js'
import { extractDigest } from '../context-digest-store.js'
import { finalizeDraft, draftKeyFor } from '../draft-sender.js'
import type { ProcessorContext } from './context.js'

type ReplyButtons = ReturnType<typeof Markup.inlineKeyboard>

/** Buttons for a yes/no or numbered-options answer; options are remembered for the callback. */
function buildChoiceButtons(ctx: ProcessorContext, choiceResult: ChoiceResult): ReplyButtons | undefined {
  if (choiceResult.type === 'yesno') {
    return Markup.inlineKeyboard([
      choiceResult.choices.map((c, i) =>
        Markup.button.callback(c.label, `confirm:${i === 0 ? 'yes' : 'no'}`)
      ),
    ])
  }
  if (choiceResult.type === 'options') {
    const choiceValues = choiceResult.choices.map((c) => c.value)
    setChoices(ctx.item.chatId, ctx.item.project.path, choiceValues)
    return Markup.inlineKeyboard(
      choiceResult.choices.map((c, i) => [
        Markup.button.callback(c.label, `choice:${i}`),
      ])
    )
  }
  return undefined
}

/** Finalize the streamed draft with the full accumulated text (not just the last turn). */
async function finalizeDraftAnswer(
  ctx: ProcessorContext,
  cleaned: string,
  footer: string,
  replyButtons: ReplyButtons | undefined,
): Promise<void> {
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
}

/** No draft: send the answer as message chunks, buttons on the last one. */
async function sendAnswerChunks(
  ctx: ProcessorContext,
  cleaned: string,
  footer: string,
  replyButtons: ReplyButtons | undefined,
): Promise<void> {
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

/** Generate smart follow-up suggestions (async, non-blocking). */
function offerSuggestions(ctx: ProcessorContext, responseText: string): void {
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

/** Put the answer on the user's screen: through the streamed draft when there is one, as chunks otherwise. */
export async function sendResponseChunks(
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
  const choiceResult: ChoiceResult = hasConfirmDirective
    ? { type: 'none' as const, choices: [] }
    : detectChoices(responseText)
  const replyButtons = buildChoiceButtons(ctx, choiceResult)
  const cleaned = cleanMarkdown(responseText)

  if (ctx.draftActive) {
    await finalizeDraftAnswer(ctx, cleaned, footer, replyButtons)
  } else {
    await sendAnswerChunks(ctx, cleaned, footer, replyButtons)
  }

  if (choiceResult.type === 'none') {
    offerSuggestions(ctx, responseText)
  }
}
