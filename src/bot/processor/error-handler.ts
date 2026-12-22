import { getPluginModule } from '../../plugins/loader.js'
import { emitResponseError } from '../../dashboard/response-broker.js'
import type { ProcessorContext } from './context.js'
import { settleRemoteQuota } from './remote-quota.js'

/** Write the error into the status message; plain text if the Markdown edit is rejected. */
function showErrorInStatus(ctx: ProcessorContext, messageId: number, error: string): void {
  ctx.telegram.editMessageText(
    ctx.item.chatId, messageId, undefined,
    `\u{274C} *[${ctx.tag}]* \u{932F}\u{8AA4}\n\n\`${error}\``,
    { parse_mode: 'Markdown' }
  )
    .then(() => ctx.done())
    .catch(() => {
      ctx.telegram.editMessageText(
        ctx.item.chatId, messageId, undefined,
        `Error: ${error}`
      )
        .then(() => ctx.done())
        .catch(() => ctx.done())
    })
}

/** End a turn that failed: release quota, tell the dashboard or the chat, finish. */
export function handleRunnerError(ctx: ProcessorContext, error: string): void {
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
    void settleRemoteQuota(ctx.item, 0)
  }

  if (ctx.dashCmdId) {
    emitResponseError(ctx.dashCmdId, error)
  }
  if (ctx.isDashboard) {
    ctx.done()
    return
  }
  if (ctx.statusMsg) {
    showErrorInStatus(ctx, ctx.statusMsg.message_id, error)
  } else {
    ctx.done()
  }
}
