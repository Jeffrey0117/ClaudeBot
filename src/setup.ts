#!/usr/bin/env tsx
/**
 * Interactive setup wizard for ClaudeBot.
 * Run with: npm run setup
 *
 * Guides the user through creating a .env file with all required values.
 * The deciding parts live in setup-steps.ts (tested); this file only asks.
 */

import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
import bcrypt from 'bcrypt'
import { checkBotToken, isBotTokenShaped } from './config/token-check.js'
import {
  buildEnvLines,
  missingDirs,
  normalizeProjectsDirs,
  parseChatIds,
  GEMINI_INSTALL_HINT,
} from './setup-steps.js'

const rl = createInterface({ input: process.stdin, output: process.stdout })

function ask(question: string, defaultValue?: string): Promise<string> {
  const suffix = defaultValue ? ` (${defaultValue})` : ''
  return new Promise((resolve) => {
    rl.question(`${question}${suffix}: `, (answer) => {
      resolve(answer.trim() || defaultValue || '')
    })
  })
}

function checkCli(name: string): boolean {
  try {
    const cmd = process.platform === 'win32' ? `where ${name}` : `which ${name}`
    execSync(cmd, { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

/** Step 0. Returns false when the user stops because the Claude CLI is missing. */
async function checkCliTools(): Promise<boolean> {
  console.log('  Step 0: Checking CLI tools...')
  console.log('')
  const hasClaude = checkCli('claude')
  if (hasClaude) {
    console.log('  [v] Claude CLI found')
  } else {
    console.log('  [x] Claude CLI not found')
    console.log('      Install: npm install -g @anthropic-ai/claude-code')
    console.log('      Then run: claude     (to login)')
  }
  if (checkCli('gemini')) {
    console.log('  [v] Gemini CLI found')
  } else {
    console.log('  [ ] Gemini CLI not found (optional)')
    console.log(`      Install: ${GEMINI_INSTALL_HINT}`)
  }
  if (hasClaude) return true

  console.log('')
  console.log('  Claude CLI is required. Install it first, then re-run setup.')
  console.log('  You can continue anyway if you plan to install it later.')
  console.log('')
  const proceed = await ask('  Continue without Claude CLI? (y/N)', 'N')
  return proceed.toLowerCase() === 'y'
}

/** Step 1. Asks again until Telegram accepts the token (or cannot be reached). */
async function askBotToken(): Promise<string> {
  console.log('  Step 1: Telegram Bot Token')
  console.log('  Open Telegram, search @BotFather, send /newbot, copy the token')
  console.log('')
  for (;;) {
    const token = await ask('  Paste your BOT_TOKEN')
    if (!isBotTokenShaped(token)) {
      console.log('  Invalid format. Should look like: 123456789:ABCdefGHIjklMNO')
      continue
    }
    console.log('  Verifying token...')
    const check = await checkBotToken(token)
    if (check.kind === 'rejected') {
      console.log('  Telegram does not accept this token. Copy it again from @BotFather and paste it.')
      continue
    }
    console.log(check.kind === 'ok'
      ? `  Bot found: @${check.username}`
      : '  Could not reach Telegram to check it (network); continuing with this token.')
    return token
  }
}

/** Step 2. */
async function askChatIds(): Promise<string> {
  console.log('  Step 2: Your Telegram Chat ID')
  console.log('  Open Telegram, search @userinfobot, send any message, copy "Id"')
  console.log('  (A wrong ID is easy to fix later: the bot answers an unknown chat with its ID.)')
  console.log('')
  for (;;) {
    const chatIds = parseChatIds(await ask('  Your ALLOWED_CHAT_IDS (comma-separated)'))
    if (chatIds) return chatIds
    console.log('  Should be positive numbers separated by commas, e.g.: 123456789 or 123456789,987654321')
  }
}

/** Step 3. A folder that does not exist is created on request, or asked for again. */
async function askProjectsDir(): Promise<string> {
  console.log('  Step 3: Projects Directory')
  console.log('  Where are your code projects located? (comma-separated for several)')
  console.log('')
  const defaultDir = path.join(homedir(), 'code')
  for (;;) {
    const answer = normalizeProjectsDirs(await ask('  PROJECTS_BASE_DIR', defaultDir), homedir())
    if (!answer) continue
    const missing = missingDirs(answer, existsSync)
    if (missing.length === 0) return answer
    const create = await ask(`  Not found: ${missing.join(', ')}. Create ${missing.length > 1 ? 'them' : 'it'}? (Y/n)`)
    if (create.toLowerCase() === 'n') continue
    try {
      for (const dir of missing) mkdirSync(dir, { recursive: true })
      return answer
    } catch (err) {
      console.log(`  Could not create it: ${err instanceof Error ? err.message : err}`)
    }
  }
}

/** Step 4. Empty = no password; a password is stored as a bcrypt hash. */
async function askPasswordHash(): Promise<string> {
  console.log('  Step 4: Login Password (optional)')
  console.log('  Whitelisted chats can use the bot right away. A password adds /login on top.')
  console.log('')
  const password = await ask('  LOGIN_PASSWORD (Enter to skip; shown as you type)')
  return password ? bcrypt.hashSync(password, 10) : ''
}

/** Step 5. */
async function askModel(): Promise<string> {
  console.log('  Step 5: Default AI Model')
  console.log('  haiku = fast & cheap | sonnet = balanced | opus = powerful')
  console.log('')
  const model = await ask('  DEFAULT_MODEL (haiku/sonnet/opus)', 'sonnet')
  if (['haiku', 'sonnet', 'opus'].includes(model)) return model
  console.log(`  Unknown model "${model}", defaulting to sonnet`)
  return 'sonnet'
}

/** Step 6. */
async function askPlugins(): Promise<string> {
  console.log('  Step 6: Plugins')
  console.log('  Available: screenshot, dice, reminder, sysinfo, browse, cost (21 in src/plugins)')
  console.log('')
  return ask('  PLUGINS (comma-separated)', 'screenshot,dice,reminder,sysinfo,browse,cost')
}

function printNextSteps(): void {
  console.log('---')
  console.log('')
  console.log('  .env created!')
  console.log('')
  console.log('  Next steps:')
  console.log('    npm run dev        Start the bot')
  console.log('    Open Telegram      Find your bot')
  console.log('    Send /start        Begin!')
  console.log('')
  console.log('  Add more bots later with /newbot <token> from Telegram')
  console.log('  Voice messages: add VOICE=true to .env to install the local recogniser (needs Python)')
  console.log('')
  console.log('  Tip: Windows users can auto-install Node.js, ffmpeg, and')
  console.log('  dependencies in one step with: npx zerosetup')
  console.log('')
}

async function main(): Promise<void> {
  const envPath = path.join(process.cwd(), '.env')

  console.log('')
  console.log('╔══════════════════════════════════════╗')
  console.log('║       ClaudeBot Setup Wizard         ║')
  console.log('╚══════════════════════════════════════╝')
  console.log('')

  if (existsSync(envPath)) {
    const overwrite = await ask('  .env already exists. Overwrite? (y/N)', 'N')
    if (overwrite.toLowerCase() !== 'y') {
      console.log('Cancelled.')
      rl.close()
      return
    }
    console.log('')
  }

  if (!(await checkCliTools())) {
    rl.close()
    return
  }
  console.log('')

  const botToken = await askBotToken()
  console.log('')
  const chatIds = await askChatIds()
  console.log('')
  const projectsDir = await askProjectsDir()
  console.log('')
  const passwordHash = await askPasswordHash()
  console.log('')
  const model = await askModel()
  console.log('')
  const plugins = await askPlugins()
  console.log('')

  const lines = buildEnvLines({ botToken, chatIds, projectsDir, passwordHash, model, plugins })
  writeFileSync(envPath, lines.join('\n') + '\n', 'utf-8')

  printNextSteps()
  rl.close()
}

main().catch((err) => {
  console.error('Setup failed:', err)
  rl.close()
  process.exit(1)
})
