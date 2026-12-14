import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getQueueLength, getActiveProjectPaths, isProcessing } from '../claude/queue.js'
import { getLockHolder } from '../claude/file-lock.js'
import { scanProjects } from '../config/projects.js'
import { getAnyElapsedMs } from '../ai/registry.js'
import { getActiveRunnerInfos } from './runner-tracker.js'
import { getBotConnectedPairings } from '../remote/pairing-store.js'
import type { BotHeartbeat, ConnectedMachine } from './types.js'
import { touchActivity, getLastActivityAt } from './activity.js'
import { deriveBotId } from '../config/bot-id.js'

const HEARTBEAT_INTERVAL_MS = 2_000
const HEARTBEAT_DIR = join(process.cwd(), 'data', 'heartbeat')

let timer: ReturnType<typeof setInterval> | null = null

// Stall diagnostics: when the event loop or a heartbeat write takes this long,
// log what the bot was doing so the cause of watchdog kills can be found.
const STALL_LOG_MS = 5_000
let lastTickAt = 0

function activitySummary(): string {
  const active = getActiveProjectPaths()
  return `執行中: ${active.length ? active.join(', ') : '無'}，佇列 ${getQueueLength()}`
}


async function writeHeartbeat(botId: string): Promise<void> {
  const startedAt = Date.now()
  const activeProjectPaths = getActiveProjectPaths()
  const projects = scanProjects()
  const scannedAt = Date.now()

  // Build queue-by-project map
  const queueByProject: Record<string, number> = {}
  for (const project of projects) {
    const len = getQueueLength(project.path)
    if (len > 0) {
      queueByProject[project.name] = len
    }
  }

  // Get locks held by this bot
  const locksHeld: string[] = []
  for (const projectPath of activeProjectPaths) {
    const holder = await getLockHolder(projectPath)
    // getLockHolder returns null if WE hold it (isOurLock), so active = we hold it
    if (holder === null) {
      locksHeld.push(projectPath)
    }
  }

  const lockedAt = Date.now()

  // Update elapsed times in runner infos
  const runners = getActiveRunnerInfos().map((r) => ({
    ...r,
    elapsedMs: getAnyElapsedMs(r.projectPath) || r.elapsedMs,
  }))

  // Snapshot remote machines currently paired+connected to this bot instance
  const machines: ConnectedMachine[] = getBotConnectedPairings().map((p) => ({
    label: p.label,
    code: p.code,
    hostname: p.hostname ?? null,
    connectedSince: p.createdAt,
  }))

  // Work in progress counts as activity, so a long task does not end in an
  // immediate sleep the moment it finishes.
  const queueLength = getQueueLength()
  if (queueLength > 0 || runners.length > 0 || isProcessing()) touchActivity()

  const heartbeat: BotHeartbeat = {
    botId,
    pid: process.pid,
    updatedAt: Date.now(),
    queueLength,
    queueByProject,
    activeRunners: runners,
    locksHeld,
    machines,
    lastActivityAt: getLastActivityAt(),
  }

  await mkdir(HEARTBEAT_DIR, { recursive: true })
  const filePath = join(HEARTBEAT_DIR, `${botId}.json`)
  await writeFile(filePath, JSON.stringify(heartbeat, null, 2), 'utf-8')

  const totalMs = Date.now() - startedAt
  if (totalMs > STALL_LOG_MS) {
    console.warn(`[heartbeat] 寫一次心跳花了 ${Math.round(totalMs / 1000)} 秒（掃專案 ${scannedAt - startedAt}ms、查鎖 ${lockedAt - scannedAt}ms、其餘 ${Date.now() - lockedAt}ms；${activitySummary()}）`)
  }
}

export function startHeartbeat(): void {
  if (timer) return
  const botId = deriveBotId()

  // Write immediately, then every 2s
  writeHeartbeat(botId).catch((err) => {
    console.error('[heartbeat] Initial write failed:', err)
  })
  lastTickAt = Date.now()
  timer = setInterval(() => {
    // A late tick means the event loop was blocked (sync work, huge JSON, etc.)
    const now = Date.now()
    const lagMs = now - lastTickAt - HEARTBEAT_INTERVAL_MS
    lastTickAt = now
    if (lagMs > STALL_LOG_MS) {
      console.warn(`[heartbeat] event loop 卡住 ${Math.round(lagMs / 1000)} 秒（${activitySummary()}）`)
    }
    writeHeartbeat(botId).catch((err) => {
      console.error('[heartbeat] Write failed:', err)
    })
  }, HEARTBEAT_INTERVAL_MS)
}

export function stopHeartbeat(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
