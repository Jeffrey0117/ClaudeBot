import type { AIBackend, AIResult } from '../../ai/types.js'
import {
  getAISessionId, shouldRotateSession, rotateSession, setSessionTokens,
  needsNewReminder, markNewReminded, consumeExpiryNotice, getReminderFacts,
} from '../../ai/session-store.js'
import { isVirtualChat } from '../../remote/virtual-chat-store.js'
import type { ProcessorContext } from './context.js'

/**
 * Decide which session this turn runs in, rotating or announcing as needed.
 * Returns the session id to resume, or null for a fresh one.
 */
export function prepareSession(ctx: ProcessorContext, resolvedBackend: AIBackend): string | null {
  const { item, telegram, tag } = ctx

  // Auto-rotate bloated sessions BEFORE the model's lossy auto-compact fires
  // (primary trigger: context-window occupancy crossed ROTATE_AT_TOKENS).
  // On rotation we seed the fresh session with the stored [CTX] digest so the
  // conversation keeps continuity regardless of this message's length —
  // claude-runner only auto-injects the digest for short/affirmative replies.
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
  if (!ctx.isDashboard && freshSessionId === null && consumeExpiryNotice(resolvedBackend, item.project.path)) {
    telegram.sendMessage(
      item.chatId,
      `\u{1F9E0} *[${tag}]* \u{8DDD}\u{4E0A}\u{6B21}\u{5C0D}\u{8A71}\u{8D85}\u{904E} 4 \u{5C0F}\u{6642}\u{FF0C}\u{5DF2}\u{958B}\u{65B0} session\u{FF08}\u{7528}\u{4E0A}\u{6B21}\u{6458}\u{8981}\u{63A5}\u{7E8C}\u{FF09}\u{3002}\u{8981}\u{5F9E}\u{982D}\u{958B}\u{5C31}\u{6253} /new`,
      { parse_mode: 'Markdown', disable_notification: true },
    ).catch(() => {})
  }
  return freshSessionId
}

/** Record how full the session is and, once, suggest /new when it has grown long. */
export function noteSessionSize(ctx: ProcessorContext, resolvedBackend: AIBackend, result: AIResult): void {
  const { item, telegram } = ctx
  if (result.contextTokens) {
    setSessionTokens(resolvedBackend, item.project.path, result.contextTokens)
  }
  // One-time heads-up once the conversation grows long, so the user
  // knows they can start fresh with /new (auto-rotation still happens
  // later at the token threshold). Real chats only.
  if (ctx.isDashboard || isVirtualChat(item.chatId) ||
      !needsNewReminder(resolvedBackend, item.project.path)) return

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
