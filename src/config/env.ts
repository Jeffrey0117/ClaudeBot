import { z } from 'zod'
import dotenv from 'dotenv'
import { resolve } from 'node:path'

const envFileArg = process.argv.find((_, i, arr) => arr[i - 1] === '--env')
const envPath = envFileArg ? resolve(envFileArg) : undefined

// override: true — launcher's dotenv.config() sets BOT_TOKEN from .env in
// process.env, and child processes inherit it.  Without override, dotenv
// skips vars that already exist, so bot2/3/4 all end up with the main
// bot's token → 409 conflict on Telegram polling.
dotenv.config({ ...(envPath ? { path: envPath } : {}), override: true })

export const envSchema = z.object({
  BOT_TOKEN: z.string().min(1, 'BOT_TOKEN is required'),
  LOGIN_PASSWORD: z.string().default(''),
  LOGIN_PASSWORD_HASH: z.string().default(''),
  ALLOWED_CHAT_IDS: z
    .string()
    .min(1, 'ALLOWED_CHAT_IDS is required')
    .transform((val) => val.split(',').map((id) => parseInt(id.trim(), 10)))
    .pipe(z.array(z.number().int().positive())),
  PROJECTS_BASE_DIR: z
    .string()
    .min(1, 'PROJECTS_BASE_DIR is required')
    .transform((val) => val.split(',').map((d) => d.trim()).filter(Boolean)),
  DEFAULT_MODEL: z.enum(['haiku', 'sonnet', 'opus']).default('sonnet'),
  GEMINI_API_KEY: z.string().default(''),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  MAX_TURNS: z.coerce.number().int().positive().optional(),
  /** Rotate a session once its context-window occupancy (input + cache tokens)
   *  crosses this many tokens. Set below the model's auto-compact trigger
   *  (~95% of window) so OUR digest-seeded rotation fires first and Claude's
   *  lossy auto-compact rarely runs. Default 120k ≈ 60% of a 200k window. */
  ROTATE_AT_TOKENS: z.coerce.number().int().positive().default(120000),
  /** Idle "tidbit" fillers (單字/冷知識, sometimes audio) the bot pushes
   *  silently during long Claude waits. Set false to stop them entirely. */
  /** Default off: tidbits are sent during a wait and then deleted when the turn
   *  finishes, so a 5-minute task spends ~18 Telegram calls (some of them audio
   *  uploads) to deliver nothing the user keeps — while competing for the same
   *  per-chat rate budget as the draft edits that do matter. */
  TIDBITS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  PLUGINS: z
    .string()
    .default('')
    .transform((val) => val.split(',').map((s) => s.trim()).filter(Boolean)),
  SKIP_PERMISSIONS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((val) => val === 'true'),
  AUTO_AUTH: z
    .enum(['true', 'false'])
    .default('true')
    .transform((val) => val === 'true'),
  DASHBOARD: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  DASHBOARD_PORT: z.coerce.number().int().positive().default(3100),
  IG_WEB_PORT: z.coerce.number().int().positive().default(3105),
  IG_WEB_TOKEN: z.string().default(''),
  JARVIS_PORT: z.coerce.number().int().positive().default(3106),
  // Loopback port where the main bot serves its speech recogniser to the other bots
  ASR_SHARE_PORT: z.coerce.number().int().positive().default(3107),
  // Unload the speech model after this many idle minutes and load it again on the
  // next voice message. 0 = keep it loaded from startup (fastest first reply).
  ASR_IDLE_UNLOAD_MIN: z.coerce.number().min(0).default(0),
  JARVIS_TOKEN: z.string().default(''),
  ANTHROPIC_ADMIN_KEY: z.string().default(''),
  GITHUB_TOKEN: z.string().default(''),
  SHERPA_SERVER_PATH: z.string().default(''),
  /** Voice messages. auto: use Sherpa_ASR if it is already installed (SHERPA_SERVER_PATH or a
   *  Sherpa_ASR folder next to ClaudeBot), never download anything. true: also clone it there
   *  when missing (its speech model downloads on first start). false: voice off. */
  VOICE: z.enum(['auto', 'true', 'false']).default('auto'),
  MCP_BROWSER: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  MCP_AGENT_BROWSER: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  PLUGIN_REGISTRY_URL: z
    .string()
    .default('https://raw.githubusercontent.com/Jeffrey0117/claudebot-plugins/master/registry.json'),
  PREVENT_SLEEP: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  ADMIN_CHAT_ID: z.coerce.number().int().positive().optional(),
  AUTO_COMMIT: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  BIAODIAN_PATH: z.string().default(''),
  RELAY_PORT: z.coerce.number().int().positive().default(9877),
  /** Address the relay listens on. Empty: every interface once other machines are meant to
   *  connect (REMOTE_ENABLED, REMOTE_CHAT_IDS, RELAY_TUNNEL or RELAY_PUBLIC_URL), else 127.0.0.1.
   *  Only values that keep 127.0.0.1 served: the bot's own clients connect there. */
  RELAY_HOST: z.enum(['', '127.0.0.1', '0.0.0.0']).default(''),
  RELAY_PUBLIC_URL: z.string().default(''),
  RELAY_TUNNEL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  REMOTE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  TELEGRAM_PROXY: z.string().default(''),
  TELEGRAM_API_BASE: z.string().default(''),
  WORKTREE_BRANCH: z.string().default(''),
  WORKTREE_PROJECTS: z
    .string()
    .default('')
    .transform((val) => val.split(',').map((s) => s.trim()).filter(Boolean)),
  MAX_PARALLEL: z.coerce.number().int().min(2).max(10).default(3),
  REMOTE_CHAT_IDS: z
    .string()
    .default('')
    .transform((val) => val.split(',').map((id) => parseInt(id.trim(), 10)).filter((n) => !isNaN(n) && n > 0)),
  /** Shared secret for the CloudPipe webhook (X-CloudPipe-Token header).
   *  Empty disables the endpoint entirely (returns 503). */
  CLOUDPIPE_TOKEN: z.string().default(''),
  /** Image-host upload endpoint + API key (x-api-key) for @upload of images.
   *  Configure both in .env; left blank by default so no host is hardcoded. */
  DUK_API_KEY: z.string().default(''),
  DUK_UPLOAD_URL: z.string().default(''),
  /** Private infra hosts — configured in .env, never hardcoded in source. */
  RAWTXT_BASE: z.string().default(''),
  REELSCRIPT_BASE: z.string().default(''),
  /** Git URL of your Claude-config repo for /bootstrap (clone + run install.ps1
   *  on a paired machine). Configured in .env; empty disables /bootstrap. */
  BOOTSTRAP_REPO: z.string().default(''),
  /** Shared token for the Tampermonkey browser-bridge (/us/poll + /us/result).
   *  Empty disables the bridge endpoints. */
  USERSCRIPT_TOKEN: z.string().default(''),
  /** Set to "1" to allow channel routing for remote (paired) sessions.
   *  OFF by default — remote sessions fall back to the classic -p path. */
  CHANNEL_REMOTE: z.string().optional(),
  /** channel→chatId routing for CloudPipe events.
   *  Format: "alerts:12345,deploys:67890". Unknown/absent channel falls back
   *  to ADMIN_CHAT_ID. */
  CLOUDPIPE_ROUTES: z
    .string()
    .default('')
    .transform((val) => {
      const map: Record<string, number> = {}
      for (const pair of val.split(',')) {
        const [channel, id] = pair.split(':').map((s) => s.trim())
        const chatId = parseInt(id ?? '', 10)
        if (channel && !isNaN(chatId) && chatId > 0) map[channel] = chatId
      }
      return map
    }),
  /** Flaude's door on this machine (http://127.0.0.1:<port>). Empty leaves the Flaude bridge off.
   *  See docs/flaude-door.md. */
  FLAUDE_DOOR_URL: z.string().default(''),
  /** Flaude's data folder, where its door.token is. Empty means ~/.flaude. */
  FLAUDE_DATA_DIR: z.string().default(''),
  /** "true": a private chat that never chose goes to Flaude by itself while Flaude is running.
   *  Set it only in the env file of the bot that should behave so. */
  FLAUDE_DEFAULT: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  /** Better Agent Terminal (BAT) remote host, for the `bat-remote` AI backend.
   *  All optional — the backend errors clearly at run time if URL/token/
   *  fingerprint are unset. See docs/bat-remote-protocol.md. */
  BAT_REMOTE_URL: z.string().default(''),
  BAT_REMOTE_TOKEN: z.string().default(''),
  /** SHA-256 leaf-cert fingerprint to pin (uppercase hex, colon-separated). */
  BAT_REMOTE_FINGERPRINT: z.string().default(''),
  /** Working directory the host opens the agent session in. Falls back to the
   *  per-run projectPath when empty. */
  BAT_REMOTE_CWD: z.string().default(''),
  /** Agent preset id selecting the host-side agent flavor (e.g. claude-agent). */
  BAT_REMOTE_AGENT_PRESET: z.string().default('claude-agent'),
})

export type Env = z.infer<typeof envSchema>

function loadEnv(): Env {
  const result = envSchema.safeParse(process.env)
  if (!result.success) {
    const formatted = result.error.format()
    const messages = Object.entries(formatted)
      .filter(([key]) => key !== '_errors')
      .map(([key, val]) => {
        const errors = (val as { _errors: string[] })._errors
        return `  ${key}: ${errors.join(', ')}`
      })
      .join('\n')
    throw new Error(`Environment validation failed:\n${messages}`)
  }
  const data = result.data
  if (!data.AUTO_AUTH && !data.LOGIN_PASSWORD && !data.LOGIN_PASSWORD_HASH) {
    throw new Error('Either LOGIN_PASSWORD or LOGIN_PASSWORD_HASH must be set (or enable AUTO_AUTH)')
  }
  return data
}

export const env = loadEnv()
