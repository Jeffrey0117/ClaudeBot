import { autoCommitAndPush } from '../../utils/auto-commit.js'
import { reportCloudPipeDeploy } from '../cloudpipe-deploy-report.js'
import { env } from '../../config/env.js'
import type { ProcessorContext } from './context.js'

/** AUTO_COMMIT: commit what the turn changed, push, and say so. Never throws. */
export async function runAutoCommit(ctx: ProcessorContext): Promise<void> {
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
