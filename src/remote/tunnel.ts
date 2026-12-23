/**
 * Auto-tunnel for relay server.
 *
 * When RELAY_TUNNEL=true, creates a public URL so remote agents
 * can connect from any network without port forwarding.
 *
 * Priority: RELAY_PUBLIC_URL (manual) > cloudflared (auto) > localtunnel (fallback) > LAN IP
 *
 * The public URL is also written to data/.relay-url so non-main bot
 * processes (e.g. bot5) can read the tunnel URL for /pair display.
 */

import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { env } from '../config/env.js'

let publicUrl = ''
const sharedUrlFile = join(process.cwd(), 'data', '.relay-url')

/** When true, suppress reconnect on intentional close */
let shuttingDown = false

/** Which tunnel backend is active */
let activeBackend: 'cloudflared' | 'localtunnel' | null = null

/** Cloudflared child process */
let cfProcess: ChildProcess | null = null

/** Localtunnel instance */
let ltTunnel: { close: () => void; url: string; on: (event: string, cb: (...args: unknown[]) => void) => void } | null = null

/** Reconnect state */
let reconnectAttempt = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
const MAX_RECONNECT_ATTEMPTS = 15
const BASE_DELAY_MS = 3_000
const MAX_DELAY_MS = 60_000

/** Port being tunneled (saved for reconnect) */
let tunnelPort = 0

/** Health check timer — detects stale tunnels where process is alive but URL expired */
let healthCheckTimer: ReturnType<typeof setInterval> | null = null
const HEALTH_CHECK_INTERVAL_MS = 120_000 // 2 minutes

function writeSharedUrl(url: string): void {
  try {
    writeFileSync(sharedUrlFile, url, 'utf-8')
  } catch {
    // data/ dir may not exist in tests — ignore
  }
}

function clearSharedUrl(): void {
  try {
    unlinkSync(sharedUrlFile)
  } catch {
    // file may not exist — ignore
  }
}

export function getPublicRelayUrl(): string {
  if (publicUrl) return publicUrl
  // Fallback: read from shared file (for non-main bot processes)
  try {
    return readFileSync(sharedUrlFile, 'utf-8').trim()
  } catch {
    return ''
  }
}

export function setPublicRelayUrl(url: string): void {
  publicUrl = url
  writeSharedUrl(url)
}

/** Gracefully close tunnel and prevent reconnect. */
export function closeTunnel(): void {
  shuttingDown = true
  stopHealthCheck()
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  killActiveBackend()
  publicUrl = ''
  clearSharedUrl()
}

function killActiveBackend(): void {
  if (cfProcess) {
    cfProcess.kill('SIGTERM')
    cfProcess = null
  }
  if (ltTunnel) {
    ltTunnel.close()
    ltTunnel = null
  }
  activeBackend = null
}

const RAWTXT_BASE = env.RAWTXT_BASE
const RELAY_PASTE_ID_FILE = join(process.cwd(), 'data', '.relay-paste-id')

/** Publish relay URL to rawtxt so Electron clients can discover it after tunnel rotation.
 *
 * Old paste is kept alive (not deleted) so Electron clients with stale paste IDs
 * can still reach rawtxt (even though the URL in the old paste is dead).
 * The scan-based discovery in Electron will find the newest paste containing wss://.
 */
export async function publishRelayUrl(wsUrl: string): Promise<void> {
  if (!RAWTXT_BASE) return // no paste host configured — skip discovery publish
  try {
    // Electron clients discover the relay by scanning rawtxt and only consider
    // pastes with sizeBytes in [30,120] (a filter tuned for long auto-tunnel
    // URLs). A short FIXED URL like wss://relay.<domain> can be <30 bytes and
    // get silently skipped. Pad with trailing spaces to clear the floor — the
    // client trim()s the raw content before use, so padding is invisible.
    const content = wsUrl.length >= 40 ? wsUrl : wsUrl + ' '.repeat(40 - wsUrl.length)
    // Create new paste (30d expiry) — don't delete old one so stale clients can still hit rawtxt
    const res = await fetch(`${RAWTXT_BASE}/api/paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, expiresIn: '30d' }),
    })
    if (!res.ok) {
      console.error(`[tunnel] rawtxt publish failed: ${res.status}`)
      return
    }
    const json = await res.json() as { data?: { id?: string } }
    const newId = json.data?.id
    if (newId) {
      writePasteId(newId)
      console.log(`[tunnel] Published relay URL to rawtxt (id: ${newId})`)
    }
  } catch (err) {
    console.error(`[tunnel] rawtxt publish error: ${err instanceof Error ? err.message : err}`)
  }
}

function readPasteId(): string {
  try {
    return readFileSync(RELAY_PASTE_ID_FILE, 'utf-8').trim()
  } catch {
    return ''
  }
}

function writePasteId(id: string): void {
  try {
    writeFileSync(RELAY_PASTE_ID_FILE, id, 'utf-8')
  } catch { /* best effort */ }
}

/** Read the last published paste ID (for Electron discovery). */
export function getRelayPasteId(): string {
  return readPasteId()
}

function setTunnelUrl(url: string): void {
  // Convert https:// to wss:// for WebSocket
  const wsUrl = url.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')
  publicUrl = wsUrl
  writeSharedUrl(wsUrl)
  reconnectAttempt = 0
  startHealthCheck()
  console.log(`[tunnel] Public relay URL: ${wsUrl}`)
  // Best-effort publish to rawtxt for Electron auto-discovery
  publishRelayUrl(wsUrl).catch(() => {})
}

function startHealthCheck(): void {
  stopHealthCheck()
  healthCheckTimer = setInterval(checkTunnelHealth, HEALTH_CHECK_INTERVAL_MS)
  healthCheckTimer.unref()
}

function stopHealthCheck(): void {
  if (healthCheckTimer) {
    clearInterval(healthCheckTimer)
    healthCheckTimer = null
  }
}

async function checkTunnelHealth(): Promise<void> {
  if (!publicUrl || shuttingDown) return
  const httpUrl = publicUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10_000)
    const res = await fetch(httpUrl, { signal: controller.signal })
    clearTimeout(timeout)
    // 404 = tunnel URL expired, 502/503 = cloudflare can't reach backend
    if (res.status === 404 || res.status >= 502) {
      throw new Error(`tunnel returned ${res.status}`)
    }
  } catch (err) {
    if (shuttingDown || reconnectTimer) return
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[tunnel] Health check failed: ${msg}, forcing reconnect...`)
    stopHealthCheck()
    killActiveBackend()
    publicUrl = ''
    clearSharedUrl()
    reconnectAttempt = 0
    scheduleReconnect()
  }
}

/** Alert the admin (via the main bot token) that the relay tunnel is fully down. */
function notifyTunnelGaveUp(): void {
  const token = env.BOT_TOKEN
  const chatId = env.ADMIN_CHAT_ID
  if (!token || !chatId) return
  const base = env.TELEGRAM_API_BASE || 'https://api.telegram.org'
  fetch(`${base}/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: `⚠️ Relay tunnel 在 ${MAX_RECONNECT_ATTEMPTS} 次重試後放棄 — 遠端配對與 Electron 客戶端目前全部失聯。請檢查網路 / cloudflared,再重啟 bot。`,
    }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {})
}

function scheduleReconnect(): void {
  if (shuttingDown || tunnelPort === 0) return
  // Clear any existing reconnect timer before scheduling new one
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
    console.error(`[tunnel] Gave up after ${MAX_RECONNECT_ATTEMPTS} reconnect attempts`)
    publicUrl = ''
    clearSharedUrl()
    // Don't fail silently: clearing the URL means every remote pairing + Electron
    // client is now cut off. Tell the operator so it isn't an invisible outage.
    notifyTunnelGaveUp()
    return
  }

  const delay = Math.min(BASE_DELAY_MS * 2 ** reconnectAttempt, MAX_DELAY_MS)
  reconnectAttempt++
  console.error(`[tunnel] Reconnecting in ${(delay / 1000).toFixed(0)}s (attempt ${reconnectAttempt}/${MAX_RECONNECT_ATTEMPTS})...`)

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    startTunnel(tunnelPort).catch((err) => {
      console.error(`[tunnel] Reconnect failed: ${err instanceof Error ? err.message : err}`)
      scheduleReconnect()
    })
  }, delay)
}

// ---------------------------------------------------------------------------
// Cloudflare Tunnel (primary — more stable)
// ---------------------------------------------------------------------------

function findCloudflared(): string {
  // Check local binary first (project root), then PATH
  const localBin = join(process.cwd(), 'cloudflared.exe')
  if (existsSync(localBin)) return localBin
  return 'cloudflared'
}

function startCloudflared(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const bin = findCloudflared()
    // --config NUL: override default ~/.cloudflared/config.yml which may have
    // ingress rules (e.g. catch-all http_status:404) that interfere with quick tunnels.
    // 127.0.0.1, not localhost: the relay always serves 127.0.0.1 (relay-host.ts).
    const proc = spawn(bin, ['tunnel', '--config', 'NUL', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    })

    cfProcess = proc
    activeBackend = 'cloudflared'
    let resolved = false
    let gotUrl = false

    // cloudflared prints the URL in stderr
    const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/

    function handleOutput(data: Buffer): void {
      const line = data.toString()
      if (resolved) return
      const match = line.match(urlRegex)
      if (match) {
        resolved = true
        gotUrl = true
        resolve(match[0])
      }
    }

    proc.stdout?.on('data', handleOutput)
    proc.stderr?.on('data', handleOutput)

    proc.on('error', (err) => {
      if (!resolved) {
        resolved = true
        cfProcess = null
        activeBackend = null
        reject(err)
      }
    })

    proc.on('close', (code) => {
      cfProcess = null
      if (!resolved) {
        resolved = true
        activeBackend = null
        reject(new Error(`cloudflared exited with code ${code}`))
        return
      }
      // Only reconnect if cloudflared was actually working (got a URL)
      // If it failed with ENOENT, the fallback to localtunnel handles it
      if (!gotUrl) return
      if (!shuttingDown) {
        console.error(`[tunnel] cloudflared process exited (code ${code}), scheduling reconnect...`)
        publicUrl = ''
        clearSharedUrl()
        scheduleReconnect()
      }
    })

    // Timeout: if no URL parsed within 15s, reject and clean up
    setTimeout(() => {
      if (!resolved) {
        resolved = true
        proc.stdout?.removeAllListeners()
        proc.stderr?.removeAllListeners()
        proc.removeAllListeners()
        proc.kill('SIGTERM')
        cfProcess = null
        activeBackend = null
        reject(new Error('cloudflared timeout — no URL received within 15s'))
      }
    }, 15_000)
  })
}

// ---------------------------------------------------------------------------
// Localtunnel (fallback)
// ---------------------------------------------------------------------------

async function startLocaltunnel(port: number): Promise<string> {
  const localtunnel = (await import('localtunnel')).default
  const tunnel = await localtunnel({ port, local_host: '127.0.0.1' })
  ltTunnel = tunnel
  activeBackend = 'localtunnel'

  tunnel.on('close', () => {
    ltTunnel = null
    if (shuttingDown) return
    console.error('[tunnel] localtunnel closed unexpectedly, scheduling reconnect...')
    publicUrl = ''
    clearSharedUrl()
    scheduleReconnect()
  })

  tunnel.on('error', (err: Error) => {
    console.error('[tunnel] localtunnel error:', err.message)
    // Force reconnect on error — tunnel may be in zombie state (502)
    if (!shuttingDown && ltTunnel) {
      console.error('[tunnel] Error detected, forcing reconnect...')
      ltTunnel.close()
    }
  })

  return tunnel.url
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function startTunnel(port: number): Promise<string> {
  tunnelPort = port
  killActiveBackend()

  // Try cloudflared first (more stable)
  try {
    const url = await startCloudflared(port)
    setTunnelUrl(url)
    console.log('[tunnel] Using cloudflared (Cloudflare Tunnel)')
    return publicUrl
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // ENOENT = binary not found, other errors = binary exists but failed
    if (msg.includes('ENOENT') || msg.includes('not found') || msg.includes('not recognized')) {
      console.log('[tunnel] cloudflared not installed, falling back to localtunnel')
    } else {
      console.error(`[tunnel] cloudflared failed: ${msg}, falling back to localtunnel`)
    }
  }

  // Fallback to localtunnel
  const url = await startLocaltunnel(port)
  setTunnelUrl(url)
  console.log('[tunnel] Using localtunnel (fallback)')
  return publicUrl
}
