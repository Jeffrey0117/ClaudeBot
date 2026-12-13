/**
 * Flaude in this bot: the `flaude` backend (registered in ai/registry.ts) and, when FLAUDE_DOOR_URL is
 * set, the /flaude and /today commands, the buttons, the notices and the gate that falls back to the
 * bot's own way when Flaude is not running. See docs/flaude-door.md.
 */
import { Markup, type Telegraf } from 'telegraf'
import type { BotContext } from '../types/context.js'
import { env } from '../config/env.js'
import { getUserState, setUserProject, setUserAI, clearUserState } from '../bot/state.js'
import { getThreadId } from '../utils/callback-helpers.js'
import { isRemoteOnly } from '../auth/auth-service.js'
import { routeKey, isFlaudePath } from './routes.js'
import { door, routes, flaudeRunner, flaudeEnabled, NOT_SET } from './backend.js'
import { createBridge, type Outgoing } from './bridge.js'

let bridge: ReturnType<typeof createBridge> | null = null

const keyboard = (out: Outgoing) => (out.buttons && out.buttons.length > 0
  ? Markup.inlineKeyboard(out.buttons.map((row) => row.map((button) => Markup.button.callback(button.text, button.data))))
  : undefined)

/** Commands, buttons, notices and the gate. Does nothing (beyond the commands saying so) without FLAUDE_DOOR_URL. */
export function registerFlaude(bot: Telegraf<BotContext>): void {
  if (!flaudeEnabled()) return
  const made = createBridge({
    door, routes, runner: flaudeRunner,
    notifyChat: env.ADMIN_CHAT_ID ?? null,
    // Flaude runs on this machine: an account limited to a paired machine does not reach it.
    allowed: (chatId) => !isRemoteOnly(chatId),
    sender: { send: async (chatId, out, threadId) => { await bot.telegram.sendMessage(chatId, out.text, { ...(threadId ? { message_thread_id: threadId } : {}), ...keyboard(out) }) } },
    select: (chatId, threadId) => {
      const key = routeKey(chatId, threadId)
      setUserProject(chatId, { name: 'Flaude', path: key }, threadId)
      setUserAI(chatId, { backend: 'flaude', model: 'door' }, threadId)
    },
    restore: (chatId, threadId, prev) => {
      if (prev?.project) setUserProject(chatId, prev.project, threadId)
      else clearUserState(chatId, threadId)
      if (prev) setUserAI(chatId, prev.ai, threadId)
    },
    current: (chatId, threadId) => { const state = getUserState(chatId, threadId); return { project: state.selectedProject, ai: state.ai } },
  })
  bridge = made
  made.start()

  // Before a message is handled: fall back when Flaude is not running, come back when it is.
  bot.use(async (ctx, next) => {
    const chatId = ctx.chat?.id
    const msg = ctx.message
    if (!chatId || !msg || ('text' in msg && msg.text.startsWith('/'))) return next()
    const threadId = msg.message_thread_id
    const selected = getUserState(chatId, threadId).selectedProject
    const defaultOn = env.FLAUDE_DEFAULT && ctx.chat?.type === 'private' && (!env.ADMIN_CHAT_ID || chatId === env.ADMIN_CHAT_ID)
    try {
      const result = await made.gate(chatId, threadId, { onFlaude: selected ? isFlaudePath(selected.path) : false, defaultOn })
      if (result === 'fallback') await ctx.reply('Flaude 沒在跑，這句先照原本的方式處理。它回來之後會自動接回去。')
      if (result === 'resumed') await ctx.reply('Flaude 回來了，接回去。')
      // Words for a question this chat's own turn is waiting on are answered here, not queued behind it.
      const answered = 'text' in msg ? await made.typed(chatId, threadId, msg.text) : null
      if (answered) { await ctx.reply(answered.text); return undefined }
    } catch (err) {
      console.error('[flaude] gate failed:', err instanceof Error ? err.message : err)
    }
    return next()
  })
}

async function show(ctx: BotContext, out: Outgoing): Promise<void> {
  await ctx.reply(out.text, keyboard(out))
}

/** /flaude: choose which Flaude conversation this chat talks to. */
export async function flaudeCommand(ctx: BotContext): Promise<void> {
  const chatId = ctx.chat?.id
  if (!chatId) return
  if (!bridge) { await ctx.reply(NOT_SET); return }
  await show(ctx, await bridge.picker(chatId))
}

/** /today [a line]: today's board in Flaude; with words, a line is added first. */
export async function todayCommand(ctx: BotContext): Promise<void> {
  if (!bridge) { await ctx.reply(NOT_SET); return }
  const typed = ctx.message && 'text' in ctx.message ? ctx.message.text.replace(/^\/\S+\s*/, '') : ''
  await show(ctx, await bridge.today(typed, ctx.chat?.id))
}

/** @returns whether the press was one of Flaude's buttons (and has been handled) */
export async function handleFlaudeCallback(ctx: BotContext, data: string): Promise<boolean> {
  if (!data.startsWith('fl:')) return false
  const chatId = ctx.chat?.id
  if (!chatId) return true
  if (!bridge) { await ctx.answerCbQuery(NOT_SET.slice(0, 190)).catch(() => {}); return true }
  const out = await bridge.onCallback(chatId, getThreadId(ctx), data)
  await ctx.answerCbQuery().catch(() => {})
  if (!out) return true
  // The answer takes the place of the buttons, so a second press has nothing to press.
  await ctx.editMessageText(out.text, keyboard(out)).catch(() => show(ctx, out))
  return true
}
