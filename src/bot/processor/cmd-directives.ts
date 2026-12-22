import type { BotContext } from '../../types/context.js'
import type { parseCommandDirectives } from '../../utils/command-executor.js'
import { createFakeContext } from '../../utils/fake-context.js'
import { isDangerousCmd, registerPendingCmd } from '../cmd-guard.js'
import { dispatchPluginCommand, isPluginCommand } from '../../plugins/loader.js'
import { getCoreCommandHandler } from '../bot.js'
import type { ProcessorContext } from './context.js'

type CommandDirective = ReturnType<typeof parseCommandDirectives>[number]

const CMD_TIMEOUT_MS = 60_000

/**
 * Dangerous commands never auto-execute from AI output (prompt-injection
 * path via /bv, /sniff, browse) — ask the user with an inline confirm.
 */
async function askBeforeRunning(ctx: ProcessorContext, cmd: CommandDirective): Promise<void> {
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
}

async function runOne(ctx: ProcessorContext, cmd: CommandDirective): Promise<void> {
  if (isDangerousCmd(cmd.name)) {
    await askBeforeRunning(ctx, cmd)
    return
  }

  const fakeCtx = createFakeContext({
    chatId: ctx.item.chatId,
    commandText: cmd.command,
    telegram: ctx.telegram,
  })
  const coreHandler = getCoreCommandHandler(cmd.name)
  const handler = coreHandler
    ?? (isPluginCommand(cmd.name) ? (c: BotContext) => dispatchPluginCommand(cmd.name, c) : null)

  if (!handler) {
    // AI 自己下了不存在的指令 — 不騷擾使用者，只記 log 方便除錯
    // 常見原因：該 bot 沒啟用對應 plugin（例如 bot2~bot6 沒啟用 vault）
    console.error(`[queue] @cmd skipped — unknown command: ${cmd.command} (plugin may not be enabled)`)
    return
  }

  await Promise.race([
    handler(fakeCtx),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`@cmd(${cmd.command}) 執行逾時 (${CMD_TIMEOUT_MS / 1000}s)`)), CMD_TIMEOUT_MS)
    ),
  ])
}

/**
 * Execute @cmd directives, one after another. Runs AFTER the main text is
 * sent, so restart confirmations etc. appear BELOW the response.
 */
export async function runCmdDirectives(
  ctx: ProcessorContext,
  cmdDirectives: readonly CommandDirective[],
): Promise<void> {
  for (const cmd of cmdDirectives) {
    try {
      await runOne(ctx, cmd)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[queue] @cmd(${cmd.command}) failed:`, msg)
      ctx.telegram.sendMessage(ctx.item.chatId,
        `⚠️ @cmd(${cmd.command}) 失敗: ${msg}`
      ).catch(() => {})
    }
  }
}
