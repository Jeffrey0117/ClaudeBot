import type { ProjectInfo, QueueItem } from '../../types/index.js'
import { enqueue } from '../../claude/queue.js'
import { parseCrossProjectTasks } from '../../utils/cross-project-parser.js'
import { getAISessionId } from '../../ai/session-store.js'
import type { Telegram } from './context.js'

const clip = (text: string, max: number): string =>
  `${text.slice(0, max)}${text.length > max ? '...' : ''}`

/** Hand every `@run(project) task` in the reply to that project's queue. */
export function dispatchCrossProjectTasks(
  telegram: Telegram,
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
          `\u{4EFB}\u{52D9}\u{672A}\u{57F7}\u{884C}：${clip(task.prompt, 150)}\n` +
          `\u{540D}\u{7A31}\u{53EF}\u{80FD}\u{6253}\u{932F}\u{3001}\u{4E0D}\u{5728} PROJECTS_BASE_DIR \u{7BC4}\u{570D}\u{5185}，\u{6216}\u{7B26}\u{5408}\u{591A}\u{500B}\u{5C08}\u{6848}\u{800C}\u{7121}\u{6CD5}\u{5224}\u{5225}\u{3002}`,
        { parse_mode: 'Markdown' },
      ).catch(() => {})
      continue
    }

    if (task.project.path === sourceItem.project.path) {
      telegram.sendMessage(
        sourceItem.chatId,
        `\u{26A0}\u{FE0F} *\u{8DF3}\u{904E}\u{59D4}\u{6D3E}* \u{2014} \`${task.projectName}\` \u{5C31}\u{662F}\u{76EE}\u{524D}\u{5C08}\u{6848}，\u{4E0D}\u{80FD}\u{59D4}\u{6D3E}\u{7D66}\u{81EA}\u{5DF1}\u{3002}\n` +
          `\u{4EFB}\u{52D9}\u{672A}\u{57F7}\u{884C}：${clip(task.prompt, 150)}`,
        { parse_mode: 'Markdown' },
      ).catch(() => {})
      continue
    }

    delegate(telegram, sourceItem, task.project, task.prompt)
  }
}

/** Put the task on the other project's queue, in that project's current session, and say so. */
function delegate(telegram: Telegram, sourceItem: QueueItem, project: ProjectInfo, prompt: string): void {
  const sessionId = getAISessionId(
    sourceItem.ai.backend === 'auto' ? 'claude' : sourceItem.ai.backend,
    project.path,
  )

  enqueue({
    chatId: sourceItem.chatId,
    prompt,
    project,
    ai: sourceItem.ai,
    sessionId,
    imagePaths: [],
  })

  telegram.sendMessage(
    sourceItem.chatId,
    `\u{1F916} *[${sourceItem.project.name}]* \u{81EA}\u{52D5}\u{59D4}\u{6D3E}\u{8DE8}\u{5C08}\u{6848}\u{4EFB}\u{52D9}\n\u{27A1}\u{FE0F} [${project.name}] ${clip(prompt, 100)}`,
    { parse_mode: 'Markdown' }
  ).catch(() => {})
}
