import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import type { AIBackend } from './types.js'
import { env } from '../config/env.js'
import { statePath } from '../config/paths.js'
import { createJsonFileStore } from '../utils/json-file-store.js'

/** Short bot identifier from token (last 6 chars) for session isolation. */
const BOT_ID = env.BOT_TOKEN.slice(-6)
const MY_PREFIX = `${BOT_ID}:`

const SESSION_FILE = statePath('.sessions.json')

/** Sessions auto-expire after 4 hours of inactivity */
const SESSION_TTL_MS = 4 * 60 * 60 * 1000

/** Track last activity time per session key (in-memory only) */
const lastActivity = new Map<string, number>()

/** Track prompt count per session key (in-memory only) */
const promptCounts = new Map<string, number>()

/** Track last-known context-window occupancy (tokens) per session key.
 *  Updated from each turn's result usage; primary rotation signal. */
const sessionTokens = new Map<string, number>()

/**
 * Occupancy observed on this session's FIRST turn — the fixed cost of asking
 * anything at all, before the conversation has accumulated a thing.
 *
 * On a real setup that baseline is large: global rules, the bot's own system
 * prompt, the project's CLAUDE.md files and every MCP tool definition are
 * re-sent every turn and easily total 25-35k tokens. Judging "this
 * conversation is getting long" on ABSOLUTE occupancy therefore declared a
 * brand-new conversation long after two or three turns of ordinary work, which
 * is exactly the "it nags immediately and nothing has accumulated" complaint.
 * Growth past the baseline is the honest signal.
 */
const baselineTokens = new Map<string, number>()

/** Session keys we've already nudged to use /new (one reminder per session). */
const remindedNew = new Set<string>()

/** Session keys that just auto-expired (idle > TTL) — consumed once by the
 *  queue processor to tell the user a fresh session was opened. */
const expiryNotices = new Set<string>()

/** When each session was first created (ms) — for /status session age. */
const sessionStartedAt = new Map<string, number>()

/**
 * How much the context must GROW past this session's own baseline before we
 * suggest /new. Deliberately a growth budget, not a fraction of
 * ROTATE_AT_TOKENS: the old `0.6 * ROTATE_AT_TOKENS` was an absolute 72k, which
 * the per-turn fixed overhead alone gets most of the way to.
 */
const REMIND_GROWTH_TOKENS = 45_000
/** Fallback trigger when token usage is unavailable: turns in THIS session. */
const REMIND_PROMPT_COUNT = 25

/** Auto-rotate session after this many prompts to prevent context bloat.
 *  Kept as a coarse backstop; the token-occupancy check (ROTATE_AT_TOKENS)
 *  is the primary, accurate signal and usually fires first.
 *  CTX digest provides continuity on rotation. */
const MAX_PROMPTS_PER_SESSION = 50

/** In-memory cache of THIS bot's sessions only */
const mySessions = new Map<string, string>()

/**
 * Per-session counters, persisted alongside the id.
 *
 * These used to be in-memory only while the session id was on disk, which had
 * two consequences. The "one reminder per session" promise was really "one per
 * process", so every bot restart re-armed the /new nag. And after a restart the
 * bot resumed a long session believing it had 0 tokens and 0 turns, so rotation
 * and the 4-hour idle expiry both mis-judged it — it could resume a session
 * already past the model's auto-compact point, which compacts lossily instead
 * of our digest-seeded rotation.
 */
interface PersistedStats {
  readonly tokens?: number
  readonly baseline?: number
  readonly prompts?: number
  readonly startedAt?: number
  readonly lastActivity?: number
  readonly reminded?: boolean
}

const statsStore = createJsonFileStore<Record<string, PersistedStats>>(
  statePath('data', 'session-stats.json'),
  () => ({}),
)

let statsTimer: ReturnType<typeof setTimeout> | null = null

function saveStats(): void {
  if (statsTimer) return
  statsTimer = setTimeout(() => {
    statsTimer = null
    try {
      const others = statsStore.load()
      const merged: Record<string, PersistedStats> = {}
      // keep other bots' rows untouched
      for (const k of Object.keys(others)) {
        if (!k.startsWith(MY_PREFIX)) merged[k] = others[k]
      }
      for (const key of mySessions.keys()) {
        merged[key] = {
          tokens: sessionTokens.get(key),
          baseline: baselineTokens.get(key),
          prompts: promptCounts.get(key),
          startedAt: sessionStartedAt.get(key),
          lastActivity: lastActivity.get(key),
          reminded: remindedNew.has(key) || undefined,
        }
      }
      statsStore.save(merged)
    } catch (err) {
      console.error('[ai-session-store] failed to save stats:', err)
    }
  }, 150)
}

/** Restore a session's counters from disk at startup. */
function rehydrateStats(key: string): void {
  try {
    const row = statsStore.load()[key]
    if (!row) return
    if (row.tokens !== undefined) sessionTokens.set(key, row.tokens)
    if (row.baseline !== undefined) baselineTokens.set(key, row.baseline)
    if (row.prompts !== undefined) promptCounts.set(key, row.prompts)
    if (row.startedAt !== undefined) sessionStartedAt.set(key, row.startedAt)
    if (row.lastActivity !== undefined) lastActivity.set(key, row.lastActivity)
    if (row.reminded) remindedNew.add(key)
  } catch {
    // stats are an optimisation — never block startup on them
  }
}

/** Drop every counter for a session key (clear / rotate / expiry). */
function forgetStats(key: string): void {
  sessionTokens.delete(key)
  baselineTokens.delete(key)
  promptCounts.delete(key)
  remindedNew.delete(key)
  sessionStartedAt.delete(key)
  lastActivity.delete(key)
  saveStats()
}

// Known AI backends for key format validation
const KNOWN_BACKENDS = new Set(['claude', 'gemini', 'codex', 'channel', 'bat-remote', 'flaude'])

/**
 * Canonical spelling of the project part of a session key.
 *
 * The same project reaches us spelled two different ways depending on the
 * caller: `git worktree list --porcelain` reports forward slashes
 * (C:/Users/.../proj--bot1), while path.resolve()/join() produce backslashes
 * (C:\Users\...\proj--bot1). claude-runner wrote the id with the resolved
 * (backslash) form while every reader looked it up with project.path (the
 * forward-slash form git handed back for an existing worktree), so the lookup
 * always missed, `--resume` was never passed, and every turn silently began a
 * brand-new Claude conversation.
 *
 * Normalising inside makeKey() makes readers and writers agree regardless of
 * which spelling they hold. Non-path keys (e.g. `remote:<label>`) contain no
 * separators or drive letter and pass through unchanged.
 */
export function normalizeProjectKey(projectPath: string): string {
  let p = projectPath.trim().replace(/\\/g, '/')
  // Windows drive letters are case-insensitive — pin them to upper case
  p = p.replace(/^([a-z]):/, (_full, drive: string) => `${drive.toUpperCase()}:`)
  // Drop a trailing separator, but keep a bare root like "C:/"
  if (p.length > 3 && p.endsWith('/')) p = p.slice(0, -1)
  return p
}

/** Rewrite a whole `BOT_ID:backend:path` key with a canonical path part. */
function normalizeFullKey(key: string): string {
  const firstColon = key.indexOf(':')
  const afterBotId = key.substring(firstColon + 1)
  const secondColon = afterBotId.indexOf(':')
  const botId = key.substring(0, firstColon)
  const backend = afterBotId.substring(0, secondColon)
  const projectPath = afterBotId.substring(secondColon + 1)
  return `${botId}:${backend}:${normalizeProjectKey(projectPath)}`
}

/** Check if a key is the valid new format: BOT_ID:backend:path */
function isNewFormatKey(key: string): boolean {
  const firstColon = key.indexOf(':')
  if (firstColon === -1) return false
  const afterBotId = key.substring(firstColon + 1)
  const secondColon = afterBotId.indexOf(':')
  if (secondColon === -1) return false
  const backend = afterBotId.substring(0, secondColon)
  return KNOWN_BACKENDS.has(backend)
}

/** Read the full session file from disk (all bots' data). */
function readDiskSessions(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(SESSION_FILE, 'utf-8')) as Record<string, string>
  } catch {
    return {}
  }
}

/**
 * Read-modify-write: merge this bot's in-memory sessions into the disk file.
 * Other bots' keys are preserved untouched.
 */
function persistToDisk(): void {
  try {
    // 1. Read latest from disk (includes other bots' sessions)
    const disk = readDiskSessions()

    // 2. Remove all keys belonging to THIS bot from disk copy
    for (const key of Object.keys(disk)) {
      if (key.startsWith(MY_PREFIX)) {
        delete disk[key]
      }
    }

    // 3. Merge this bot's current in-memory sessions
    for (const [key, sid] of mySessions) {
      disk[key] = sid
    }

    // 4. Atomic write
    const tmp = `${SESSION_FILE}.tmp`
    writeFileSync(tmp, JSON.stringify(disk, null, 2))
    renameSync(tmp, SESSION_FILE)
  } catch (err) {
    console.error('[ai-session-store] failed to save:', err)
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

function saveSessions(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    persistToDisk()
  }, 100)
}

// --- Initialization: load only this bot's sessions from disk ---
{
  const disk = readDiskSessions()
  let migrationNeeded = false
  const cleaned: Record<string, string> = {}

  for (const [key, sid] of Object.entries(disk)) {
    // Skip legacy keys (no backend segment)
    if (!isNewFormatKey(key)) {
      migrationNeeded = true
      continue
    }
    // Fold the two path spellings onto one canonical key. Insertion order is
    // roughly chronological, so when a project was stored under both spellings
    // the later (newer) entry wins.
    const canonical = normalizeFullKey(key)
    if (canonical !== key) migrationNeeded = true
    cleaned[canonical] = sid

    // Only load keys belonging to THIS bot
    if (canonical.startsWith(MY_PREFIX)) {
      mySessions.set(canonical, sid)
      rehydrateStats(canonical)
    }
  }

  // Rewrite the file once: drops legacy keys and collapses duplicate spellings
  if (migrationNeeded) {
    try {
      const tmp = `${SESSION_FILE}.tmp`
      writeFileSync(tmp, JSON.stringify(cleaned, null, 2))
      renameSync(tmp, SESSION_FILE)
    } catch (err) {
      console.error('[ai-session] migration save failed:', err)
    }
  }
}

function makeKey(backend: AIBackend, projectPath: string): string {
  return `${BOT_ID}:${backend}:${normalizeProjectKey(projectPath)}`
}

function isExpired(key: string): boolean {
  const last = lastActivity.get(key)
  if (!last) return false // No activity tracked yet → treat as fresh
  return Date.now() - last > SESSION_TTL_MS
}

export function getAISessionId(backend: AIBackend, projectPath: string): string | null {
  const key = makeKey(backend, projectPath)

  // Auto-expire: if idle too long, clear session and start fresh
  if (isExpired(key)) {
    const hours = Math.round(SESSION_TTL_MS / 3600000)
    console.log(`[ai-session] auto-expired session for ${projectPath} (idle > ${hours}h)`)
    mySessions.delete(key)
    forgetStats(key)
    expiryNotices.add(key) // so the UI can say "opened a fresh session"
    saveSessions()
    return null
  }

  const sid = mySessions.get(key)
  if (sid) {
    lastActivity.set(key, Date.now())
    return sid
  }

  // Fallback: re-read disk in case another process wrote for this bot
  // (e.g. after restart, in-memory is empty but disk has the session)
  const disk = readDiskSessions()
  const diskSid = disk[key]
  if (diskSid) {
    mySessions.set(key, diskSid)
    lastActivity.set(key, Date.now())
    return diskSid
  }

  return null
}

export function setAISessionId(backend: AIBackend, projectPath: string, sessionId: string): void {
  const key = makeKey(backend, projectPath)
  const isNew = !mySessions.has(key)
  mySessions.set(key, sessionId)
  lastActivity.set(key, Date.now())
  promptCounts.set(key, (promptCounts.get(key) ?? 0) + 1)
  if (isNew && !sessionStartedAt.has(key)) sessionStartedAt.set(key, Date.now())
  saveSessions()
  saveStats()
}

/** Consume the one-shot "this session just auto-expired" flag. */
export function consumeExpiryNotice(backend: AIBackend, projectPath: string): boolean {
  const key = makeKey(backend, projectPath)
  return expiryNotices.delete(key)
}

export interface SessionInfo {
  readonly exists: boolean
  readonly ageMs: number
  readonly idleMs: number
  readonly promptCount: number
  readonly tokens: number
  /** Occupancy fraction of ROTATE_AT_TOKENS (0–1+), or 0 if unknown. */
  readonly tokenFraction: number
}

/** Snapshot of the current session for /status. */
export function getSessionInfo(backend: AIBackend, projectPath: string): SessionInfo {
  const key = makeKey(backend, projectPath)
  const exists = mySessions.has(key)
  const started = sessionStartedAt.get(key) ?? 0
  const last = lastActivity.get(key) ?? 0
  const tokens = sessionTokens.get(key) ?? 0
  return {
    exists,
    ageMs: started ? Date.now() - started : 0,
    idleMs: last ? Date.now() - last : 0,
    promptCount: promptCounts.get(key) ?? 0,
    tokens,
    tokenFraction: tokens > 0 ? tokens / env.ROTATE_AT_TOKENS : 0,
  }
}

export function clearAISession(backend: AIBackend, projectPath: string): boolean {
  const key = makeKey(backend, projectPath)
  const deleted = mySessions.delete(key)
  // Reset occupancy so the fresh session doesn't inherit a stale token count
  // and rotate immediately on its first turn.
  forgetStats(key)
  if (deleted) saveSessions()
  return deleted
}

export function clearAllAISessions(): void {
  mySessions.clear()
  promptCounts.clear()
  saveSessions()
}

/** Get the number of prompts processed in the current session. */
export function getSessionPromptCount(backend: AIBackend, projectPath: string): number {
  return promptCounts.get(makeKey(backend, projectPath)) ?? 0
}

/** Record the context-window occupancy (tokens) reported by the latest turn. */
export function setSessionTokens(backend: AIBackend, projectPath: string, tokens: number): void {
  if (!Number.isFinite(tokens) || tokens <= 0) return
  const key = makeKey(backend, projectPath)
  // First observation for this session is its baseline: the fixed cost of
  // asking anything at all, which is not accumulation.
  if (!baselineTokens.has(key)) baselineTokens.set(key, tokens)
  sessionTokens.set(key, tokens)
  saveStats()
}

/** Get the last-known context-window occupancy (tokens) for the session. */
export function getSessionTokens(backend: AIBackend, projectPath: string): number {
  return sessionTokens.get(makeKey(backend, projectPath)) ?? 0
}

/**
 * How much context this session has accumulated beyond the fixed cost of its
 * first turn. 0 when we have no baseline yet.
 */
export function getSessionGrowth(backend: AIBackend, projectPath: string): number {
  const key = makeKey(backend, projectPath)
  const base = baselineTokens.get(key)
  const now = sessionTokens.get(key)
  if (base === undefined || now === undefined) return 0
  return Math.max(0, now - base)
}

/** Numbers for the /new suggestion, so it can say WHY instead of just nagging. */
export function getReminderFacts(
  backend: AIBackend,
  projectPath: string,
): { readonly turns: number; readonly growth: number; readonly occupancy: number } {
  return {
    turns: getSessionPromptCount(backend, projectPath),
    growth: getSessionGrowth(backend, projectPath),
    occupancy: getSessionTokens(backend, projectPath),
  }
}

/**
 * True once a session has genuinely grown — at most once per session, and that
 * promise now survives a restart because the flag is persisted.
 *
 * Judged on growth past this session's own first turn, not absolute occupancy:
 * the fixed per-turn overhead (global rules + system prompt + CLAUDE.md files +
 * MCP tool definitions) is 25-35k tokens before the user says anything, so the
 * old absolute 72k threshold fired on brand-new conversations.
 */
export function needsNewReminder(backend: AIBackend, projectPath: string): boolean {
  const key = makeKey(backend, projectPath)
  if (remindedNew.has(key)) return false
  if (getSessionGrowth(backend, projectPath) >= REMIND_GROWTH_TOKENS) return true
  return getSessionPromptCount(backend, projectPath) >= REMIND_PROMPT_COUNT
}

/** Mark that we've shown the /new reminder for this session. */
export function markNewReminded(backend: AIBackend, projectPath: string): void {
  remindedNew.add(makeKey(backend, projectPath))
  saveStats()
}

/** Check if session should be rotated. Primary signal: context-window occupancy
 *  crossed ROTATE_AT_TOKENS (rotate before the model's lossy auto-compact fires).
 *  Backstop: prompt count, in case usage data is unavailable. */
export function shouldRotateSession(backend: AIBackend, projectPath: string): boolean {
  if (getSessionTokens(backend, projectPath) >= env.ROTATE_AT_TOKENS) return true
  return getSessionPromptCount(backend, projectPath) >= MAX_PROMPTS_PER_SESSION
}

/** Rotate session: clear session + prompt count so next run starts fresh.
 *  CTX digest injection handles context continuity automatically. */
export function rotateSession(backend: AIBackend, projectPath: string): number {
  const key = makeKey(backend, projectPath)
  const count = promptCounts.get(key) ?? 0
  mySessions.delete(key)
  forgetStats(key)
  saveSessions()
  return count
}

/** Periodic cleanup: remove orphaned tracking entries for expired/deleted sessions. */
function cleanupOrphanedEntries(): void {
  for (const key of [...lastActivity.keys()]) {
    if (!mySessions.has(key)) {
      lastActivity.delete(key)
      promptCounts.delete(key)
      sessionTokens.delete(key)
      remindedNew.delete(key)
    }
  }
}

const cleanupTimer = setInterval(cleanupOrphanedEntries, 30 * 60 * 1000)
cleanupTimer.unref()
