import type { BotContext } from '../../types/context.js'
import { autoAuth, isAuthenticated, isChatAllowed, isRemoteOnly } from '../../auth/auth-service.js'
import { env } from '../../config/env.js'
import { commandOf, isCommandAllowedFor, isRemoteCallbackAllowed } from '../../auth/host-access.js'
import { unauthorizedReply } from './unauthorized-reply.js'

const PUBLIC_COMMANDS = new Set(['/start', '/login', '/help'])

export function authMiddleware() {
  return async (ctx: BotContext, next: () => Promise<void>) => {
    const chatId = ctx.chat?.id
    if (!chatId) return

    if (!isChatAllowed(chatId)) {
      await ctx.reply(unauthorizedReply(chatId, ctx.chat?.type))
      return
    }

    if (env.AUTO_AUTH && !isAuthenticated(chatId)) {
      autoAuth(chatId)
    }

    // The command as the dispatcher will read it (invisible characters and the
    // fullwidth slash normalised), taken from the text OR the media caption.
    const msg = ctx.message as { text?: string; caption?: string } | undefined
    const text = msg?.text ?? msg?.caption ?? ''
    const command = commandOf(text)

    // Public commands are judged on typed text only: a photo captioned
    // `/help …` is media for the AI, not a public command, and must not skip
    // the login check below.
    if (msg?.text !== undefined && PUBLIC_COMMANDS.has(command)) {
      return next()
    }

    // Remote-only users: block non-whitelisted commands, allow text/voice/photo
    if (isRemoteOnly(chatId)) {
      if (!isCommandAllowedFor(chatId, text)) {
        await ctx.reply('\u{1F6AB} \u{9060}\u{7AEF}\u{5E33}\u{865F}\u{7121}\u{6CD5}\u{4F7F}\u{7528}\u{6B64}\u{6307}\u{4EE4}')
        return
      }
    }

    if (ctx.callbackQuery) {
      if (!isAuthenticated(chatId)) {
        await ctx.answerCbQuery('\u{8ACB}\u{5148} /login \u{767B}\u{5165}\u{3002}')
        return
      }
      // Remote-only users (incl. Electron virtual chats) may only drive the
      // same surface their command whitelist allows — never restart, CloudPipe
      // ops, parallel jobs, directive confirms, or AI-initiated @cmd buttons.
      if (isRemoteOnly(chatId)) {
        const data = 'data' in ctx.callbackQuery ? ctx.callbackQuery.data ?? '' : ''
        const allowed = isRemoteCallbackAllowed(data)
        if (!allowed) {
          await ctx.answerCbQuery('\u{1F6AB} \u{9060}\u{7AEF}\u{5E33}\u{865F}\u{7121}\u{6CD5}\u{4F7F}\u{7528}\u{6B64}\u{64CD}\u{4F5C}')
          return
        }
      }
      return next()
    }

    if (!isAuthenticated(chatId)) {
      await ctx.reply('\u{1F512} \u{8ACB}\u{5148} /login \u{767B}\u{5165}\u{3002}')
      return
    }

    return next()
  }
}
