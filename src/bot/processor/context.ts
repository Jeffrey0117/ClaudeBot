import type { Telegraf } from 'telegraf'
import type { BotContext } from '../../types/context.js'
import type { QueueItem } from '../../types/index.js'
import type { AIModelSelection } from '../../ai/types.js'

export type Telegram = Telegraf<BotContext>['telegram']

/** State of one turn, shared by the steps that start it, answer it and end it. */
export interface ProcessorContext {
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
  readonly telegram: Telegram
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
