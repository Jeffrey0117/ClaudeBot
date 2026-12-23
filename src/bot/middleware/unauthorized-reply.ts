/**
 * The answer to a chat that is not on the whitelist.
 *
 * Someone setting the bot up for the first time usually lands here because
 * ALLOWED_CHAT_IDS holds the wrong number, and used to get only "⛔ 未授權的聊天。"
 * with no way to find the right one. A private chat is now told its own ID and
 * where it goes. Group IDs are negative and ALLOWED_CHAT_IDS takes positive IDs
 * only, so a group is told that instead of an ID it could not use. The text is in
 * both languages: nobody is known yet at this point.
 */
export function unauthorizedReply(chatId: number, chatType: string | undefined): string {
  if (chatType === 'private') {
    return (
      `⛔ 未授權。你的 chat ID 是 ${chatId}：把它加進 .env 的 ALLOWED_CHAT_IDS，再重啟 bot。\n` +
      `⛔ Not authorized. Your chat ID is ${chatId}: add it to ALLOWED_CHAT_IDS in .env, then restart the bot.`
    )
  }
  return (
    '⛔ 未授權。這個 bot 只回應 ALLOWED_CHAT_IDS 裡的私人對話。\n' +
    '⛔ Not authorized. This bot only answers private chats listed in ALLOWED_CHAT_IDS.'
  )
}
