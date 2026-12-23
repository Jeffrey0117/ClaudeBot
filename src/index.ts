import { createBot } from './bot/bot.js'
import { env } from './config/env.js'
import { isSecondaryBot } from './config/bot-id.js'
import { scanProjects } from './config/projects.js'
import { startDashboardServer } from './dashboard/server.js'
import { startRelayServer } from './remote/relay-server.js'
import { syncWorktreeOnStartup } from './git/worktree-sync.js'
import {
  checkBotToken,
  isTelegramUnauthorized,
  tokenRejectedMessage,
  CONFIG_ERROR_EXIT_CODE,
} from './config/token-check.js'

/** The env file this bot was started with (the launcher passes `--env .env.bot2`). */
function envFileName(): string {
  const i = process.argv.indexOf('--env')
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : '.env'
}

/** One plain sentence instead of a stack trace; the launcher does not restart on this code. */
function exitForRejectedToken(): never {
  console.error(tokenRejectedMessage(envFileName()))
  process.exit(CONFIG_ERROR_EXIT_CODE)
}

// P0: Catch unhandled errors — heartbeat keeps writing so watchdog can decide
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled rejection:', reason)
  // Don't exit — may be recoverable. If bot is truly dead, heartbeat stalls
  // and launcher watchdog will kill + respawn.
})

process.on('uncaughtException', (error) => {
  const msg = error instanceof Error ? error.message : String(error)
  console.error('[fatal] Uncaught exception:', error)

  // Playwright browser crashes are recoverable — don't kill the bot
  const isPlaywrightCrash = msg.includes('Target closed') ||
    msg.includes('browser has been closed') ||
    msg.includes('Browser closed') ||
    msg.includes('Protocol error') ||
    msg.includes('Target page, context or browser has been closed') ||
    msg.includes('Page crashed') ||
    msg.includes('Execution context was destroyed') ||
    msg.includes('Navigation failed') ||
    msg.includes('frame was detached') ||
    msg.includes('Frame was detached') ||
    msg.includes('net::ERR_') ||
    msg.includes('Session closed') ||
    msg.includes('Connection closed') ||
    // Playwright-shaped timeouts only ("Timeout 30000ms exceeded", TimeoutError) —
    // a bare includes('Timeout') used to swallow unrelated fatal errors.
    /\bTimeout\s+\d+\s*ms\b/i.test(msg) ||
    /\bTimeoutError\b/.test(msg) ||
    msg.includes('截圖逾時')
  if (isPlaywrightCrash) {
    console.error('[fatal] Playwright crash — suppressed, bot continues')
    return
  }

  // Other exceptions: stack may be corrupted — exit, let launcher respawn
  process.exit(1)
})

const MAX_RETRIES = 5

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function main(): Promise<void> {
  console.log('Starting ClaudeBot...')

  // Before anything starts: a token Telegram refuses gets one plain sentence.
  // An unanswered check (offline) lets the start go on as before.
  const tokenCheck = await checkBotToken(env.BOT_TOKEN, { apiBase: env.TELEGRAM_API_BASE })
  if (tokenCheck.kind === 'rejected') exitForRejectedToken()

  // Auto-sync worktree branch with master on startup
  syncWorktreeOnStartup()

  const projects = scanProjects()
  console.log(`Found ${projects.length} projects in ${env.PROJECTS_BASE_DIR.join(', ')}`)

  const bot = await createBot()

  // Start dashboard server in-process (main bot only) for response broker events
  const isMainBot = !isSecondaryBot()
  if (env.DASHBOARD && isMainBot) {
    startDashboardServer(env.DASHBOARD_PORT, async (chatId, text, opts) => {
      await bot.telegram.sendMessage(chatId, text, {
        parse_mode: 'Markdown',
        disable_notification: opts?.silent ?? false,
      })
    })
  }

  // Start relay server for remote vibe-coding pairing
  if (isMainBot) {
    startRelayServer(env.RELAY_PORT)
  }

  // One speech recogniser for every bot: the main bot serves it on loopback
  if (isMainBot) {
    const { isSherpaAvailable, transcribeLocal } = await import('./asr/sherpa-client.js')
    if (isSherpaAvailable()) {
      const { startSharedAsrServer } = await import('./asr/shared-asr.js')
      try {
        await startSharedAsrServer(env.ASR_SHARE_PORT, transcribeLocal)
        console.log(`[asr-share] serving the recogniser to other bots on 127.0.0.1:${env.ASR_SHARE_PORT}`)
      } catch (error) {
        console.error(
          '[asr-share] could not start — other bots will load their own model:',
          error instanceof Error ? error.message : error,
        )
      }
    }
  }

  // IG quick-post web (tunnel-exposed; refuses to start without a token)
  if (isMainBot && env.IG_WEB_TOKEN) {
    const { startIgWebServer } = await import('./dashboard/ig-web.js')
    startIgWebServer(env.IG_WEB_PORT, env.IG_WEB_TOKEN)
  }

  // Jarvis voice UI (red-dot page; needs a token and an admin chat to talk to)
  if (isMainBot && env.JARVIS_TOKEN && env.ADMIN_CHAT_ID) {
    const { startJarvisServer } = await import('./jarvis/server.js')
    startJarvisServer(env.JARVIS_PORT, env.JARVIS_TOKEN)
  }

  const shutdown = (signal: string) => {
    console.log(`\n${signal} received. Shutting down...`)
    bot.stop(signal)
    process.exit(0)
  }

  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))

  // Keep event loop alive (polling HTTP requests alone may not suffice)
  setInterval(() => {}, 60_000)

  // Launch with retry on 409
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    console.log(`Launching bot (attempt ${attempt})...`)

    let launchFailed = false
    let launchError: Error | null = null

    // Fire-and-forget: bot.launch() never resolves (infinite polling loop)
    let launched = false
    // Normally a restart drops whatever queued up while the bot was down, so
    // a backlog is never replayed. A bot the launcher woke from sleep is the
    // exception: the pending update is the very message that woke it.
    const dropPendingUpdates = process.env.CLAUDEBOT_KEEP_PENDING !== '1'
    bot.launch({ dropPendingUpdates }).catch((error: Error) => {
      if (launched) {
        // Error AFTER the 3s check window — wait for Telegram to release
        // the polling session before exiting (prevents cascading 409 on respawn)
        const is409 = error.message.includes('409')
        const delay = is409 ? 10_000 : 0
        console.error(`Polling crashed after startup: ${error.message}${is409 ? ' (waiting 10s for session release)' : ''}`)
        setTimeout(() => process.exit(1), delay)
        return
      }
      launchFailed = true
      launchError = error
    })

    // Wait to detect immediate failures (409, auth errors)
    await sleep(3000)

    if (!launchFailed) {
      launched = true
      console.log('ClaudeBot is running! Press Ctrl+C to stop.')
      return
    }

    // Handle failure
    const is409 = (launchError as Error | null)?.message.includes('409')
    if (is409 && attempt < MAX_RETRIES) {
      const delay = attempt * 3
      console.log(`409 conflict (attempt ${attempt}/${MAX_RETRIES}), retrying in ${delay}s...`)
      await sleep(delay * 1000)
      continue
    }

    throw launchError
  }
}

main().catch((error) => {
  // The start-up check could not reach Telegram, but polling then got a 401
  if (isTelegramUnauthorized(error)) exitForRejectedToken()
  console.error('Fatal error:', error)
  process.exit(1)
})
