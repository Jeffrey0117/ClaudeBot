/**
 * WebSocket relay server (A-side).
 *
 * Accepts two types of connections:
 * 1. Remote agents (N-side) — register with a pairing code
 * 2. MCP proxies — connect with a code to reach the paired agent
 *
 * The relay forwards tool_call/tool_result messages between proxy and agent.
 */

import { createServer, type Server } from 'node:http'
import { callerAddress, createGuessLimiter, firstMessageSchema } from './relay-guard.js'
import { relayListenHost, relayListeningLine, isLoopbackOnly } from './relay-host.js'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  findByCode,
  markConnected,
  markDisconnected,
  resetAllConnectedFlags,
  remoteProjectPath,
  notifyOwnerError,
  consumeBatCode,
} from './pairing-store.js'
import { env } from '../config/env.js'
import { handlePageRequest } from '../pages/page-route.js'
import { startTunnel, setPublicRelayUrl, getPublicRelayUrl, getRelayPasteId, publishRelayUrl } from './tunnel.js'
import type {
  RelayInbound,
  AgentRegistered,
  ProxyConnected,
  RelayError,
  ToolCallRequest,
  ToolCallResult,
  ToolCallError,
  AgentShutdown,
  ElectronChatRegister,
  ElectronChatRegistered,
  LicenseRegister,
  LicenseRegistered,
  LicenseError,
  ChatMessage,
  ChatCallback,
  ChatVoice,
  BatCredentials,
} from './protocol.js'
import { validateLicense } from './license-store.js'
import { getOrCreateVirtualChat, isCodeUsedByVirtualChat, getOrCreateVirtualChatWithLicense } from './virtual-chat-store.js'
import { registerVirtualChat, unregisterVirtualChat } from './telegram-proxy.js'
import { handleElectronChatMessage, handleElectronChatCallback, handleElectronChatVoice } from './electron-chat-bridge.js'
import { takePendingCommands, submitUserscriptResult } from './userscript-bridge.js'
import { setUserProject } from '../bot/state.js'

interface PairedAgent {
  readonly ws: WebSocket
  readonly code: string
  readonly connectedAt: number
  readonly baseDir?: string
  readonly hostname?: string
}

interface PairedProxy {
  readonly ws: WebSocket
  readonly code: string
}

/** Active agents keyed by pairing code */
const agents = new Map<string, PairedAgent>()

/** Active proxies keyed by pairing code */
const proxies = new Map<string, Set<PairedProxy>>()

/** Route tool results to the proxy that sent the request: code → (requestId → proxy ws) */
const requestOrigins = new Map<string, Map<number, WebSocket>>()

/** Agents that sent a graceful shutdown message: code → reason */
const gracefulShutdowns = new Map<string, string>()

/** Wrong-guess limiter, shared by every way of presenting a code or a license. */
const guesses = createGuessLimiter()

interface Caller { readonly ip: string; readonly local: boolean }

/** True (and the socket is told and closed) when this caller has run out of guesses. */
function refuseIfBlocked(ws: WebSocket, caller: Caller): boolean {
  if (caller.local || !guesses.isBlocked(caller.ip)) return false
  send(ws, { type: 'error', error: 'Too many attempts. Try again later.' })
  ws.close()
  return true
}

function noteFailure(caller: Caller): void {
  if (!caller.local) guesses.recordFailure(caller.ip)
}

/** 0 = not running in this process (bot2…bot5, or the listen failed) */
let relayPort = 0

export function getRelayPort(): number {
  return relayPort
}

/** Where the relay listens, from the settings: undefined = every interface (see relay-host.ts). */
function plannedRelayHost(): string | undefined {
  return relayListenHost({
    relayHost: env.RELAY_HOST,
    remoteEnabled: env.REMOTE_ENABLED,
    remoteChatIds: env.REMOTE_CHAT_IDS,
    relayTunnel: env.RELAY_TUNNEL,
    relayPublicUrl: env.RELAY_PUBLIC_URL,
  })
}

/**
 * True when only this computer can reach the relay (nothing set up for other machines).
 * Worked out from the settings, not from a running relay: bot2…bot5 never run one,
 * and their /pair must still say what the main bot's relay accepts.
 */
export function isRelayLoopbackOnly(): boolean {
  return isLoopbackOnly(plannedRelayHost())
}

function send(ws: WebSocket, msg: AgentRegistered | ProxyConnected | RelayError | ToolCallRequest | ToolCallResult | ToolCallError): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg))
  }
}

/**
 * A pairing session that stands for a machine. A `bat` code is a one-time
 * credential token for something else: registering with it would mark it
 * connected, and a connected code never expires.
 */
function machineSession(code: string): ReturnType<typeof findByCode> {
  const session = findByCode(code)
  return session && session.purpose !== 'bat' ? session : null
}

function handleAgentRegister(ws: WebSocket, code: string, caller: Caller, baseDir?: string, agentHostname?: string): boolean {
  if (refuseIfBlocked(ws, caller)) return false
  const ip = caller.ip
  const session = machineSession(code)

  // Allow registration if code is in pairing-store, used by an Electron virtual chat,
  // or is a valid license key (Electron agents authenticate with license key as code).
  const licenseValid = code.startsWith('CB-') && validateLicense(code).valid
  if (!session && !isCodeUsedByVirtualChat(code) && !licenseValid) {
    noteFailure(caller)
    send(ws, { type: 'error', error: 'Invalid pairing code' })
    ws.close()
    return false
  }

  // Disconnect previous agent for this code if any
  const prev = agents.get(code)
  if (prev && prev.ws !== ws) {
    prev.ws.close()
  }

  agents.set(code, { ws, code, connectedAt: Date.now(), baseDir, hostname: agentHostname })

  // Only mark connected in pairing-store if the code exists there
  if (session) {
    markConnected(code, agentHostname || 'remote')
  }

  const pasteId = getRelayPasteId()
  send(ws, { type: 'agent_registered', ...(pasteId ? { relayPasteId: pasteId } : {}) })
  console.log(`[relay] Agent registered: code=${code.slice(0, 2)}… from=${ip}`)
  return true
}

function handleBatCredentialsRequest(ws: WebSocket, code: string, caller: Caller): void {
  if (refuseIfBlocked(ws, caller)) return
  const ip = caller.ip
  // The host serves the credential pack straight from its own env — the same
  // vars the bat-remote driver reads locally. Check config before consuming the
  // code so a misconfigured host doesn't burn the user's one-time code.
  if (!env.BAT_REMOTE_URL || !env.BAT_REMOTE_TOKEN || !env.BAT_REMOTE_FINGERPRINT) {
    send(ws, { type: 'error', error: 'Host has no BAT credentials configured (set BAT_REMOTE_URL / BAT_REMOTE_TOKEN / BAT_REMOTE_FINGERPRINT)' })
    return
  }

  const session = consumeBatCode(code)
  if (!session) {
    noteFailure(caller)
    send(ws, { type: 'error', error: 'Invalid or expired pairing code' })
    return
  }

  const pack: BatCredentials = {
    type: 'bat_credentials',
    url: env.BAT_REMOTE_URL,
    token: env.BAT_REMOTE_TOKEN,
    fingerprint: env.BAT_REMOTE_FINGERPRINT,
    ...(env.BAT_REMOTE_CWD ? { cwdDefault: env.BAT_REMOTE_CWD } : {}),
  }
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(pack))
  }
  console.log(`[relay] BAT credentials issued: code=${code.slice(0, 2)}… from=${ip}`)
}

function handleProxyConnect(ws: WebSocket, code: string, caller: Caller): boolean {
  // A proxy can run tools on the paired machine, so a wrong code here counts
  // as a guess like anywhere else (it used to be unlimited and unlogged).
  if (refuseIfBlocked(ws, caller)) return false
  const agent = agents.get(code)
  if (!agent || agent.ws.readyState !== agent.ws.OPEN) {
    noteFailure(caller)
    send(ws, { type: 'error', error: 'No agent connected for this code' })
    ws.close()
    return false
  }

  const proxyEntry: PairedProxy = { ws, code }
  if (!proxies.has(code)) {
    proxies.set(code, new Set())
  }
  proxies.get(code)!.add(proxyEntry)

  // Ensure request origin tracking map exists
  if (!requestOrigins.has(code)) {
    requestOrigins.set(code, new Map())
  }

  send(ws, { type: 'proxy_connected' })
  console.log(`[relay] Proxy connected: code=${code.slice(0, 2)}…`)

  // Forward messages from proxy → agent (with origin tracking)
  // Parse only to extract type + id for routing, then forward raw to avoid re-serialization
  ws.on('message', (raw) => {
    try {
      const rawStr = typeof raw === 'string' ? raw : raw.toString()
      const msg = JSON.parse(rawStr) as RelayInbound
      if (msg.type === 'tool_call') {
        const origins = requestOrigins.get(code)
        if (origins) {
          origins.set((msg as ToolCallRequest).id, ws)
        }
        if (agent.ws.readyState === agent.ws.OPEN) {
          agent.ws.send(rawStr)
        }
      }
    } catch {
      // ignore malformed
    }
  })

  ws.on('close', () => {
    proxies.get(code)?.delete(proxyEntry)
  })
  return true
}

function handleAgentMessage(_ws: WebSocket, code: string, msg: RelayInbound, rawStr: string): void {
  // Graceful shutdown notification from agent
  if (msg.type === 'agent_shutdown') {
    const reason = (msg as AgentShutdown).reason || '手動關閉'
    gracefulShutdowns.set(code, reason)
    console.log(`[relay] Agent graceful shutdown: code=${code} reason=${reason}`)
    return
  }

  // Client-side error report — forward to the pairing owner so failures on
  // the remote/desktop client aren't invisible on the host.
  if (msg.type === 'client_error') {
    const m = (msg as { message?: unknown }).message
    if (typeof m === 'string' && m.trim()) {
      console.log(`[relay] client_error from code=${code}: ${m.slice(0, 120)}`)
      notifyOwnerError(code, m)
    }
    return
  }

  // Route tool_result / tool_error to the ORIGINATING proxy only.
  // Forward raw string to avoid re-serialization overhead.
  // INVARIANT: msg must not be modified between parse and forward.
  // If any transformation is needed in the future, switch back to send(ws, msg).
  if (msg.type === 'tool_result' || msg.type === 'tool_error') {
    // Check if this is a bot-initiated call first
    if (tryRouteBotResult(msg as ToolCallResult | ToolCallError)) return

    const origins = requestOrigins.get(code)
    if (origins) {
      const originProxy = origins.get(msg.id)
      if (originProxy) {
        if (originProxy.readyState === originProxy.OPEN) {
          originProxy.send(rawStr)
        }
        origins.delete(msg.id)
      }
    }
  }
}

/** Next request ID for bot-initiated tool calls */
let nextBotRequestId = 900_000

/** Pending bot-initiated tool call resolvers: requestId → resolve */
const botPendingCalls = new Map<number, { code: string; resolve: (result: string) => void; timer: ReturnType<typeof setTimeout> }>()

/**
 * Call a tool on a remote agent directly from the bot (not via MCP proxy).
 * Used for /projects, /chat, etc. on remote-only users.
 */
function callAgentToolOnce(
  code: string,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const agent = agents.get(code)
    if (!agent || agent.ws.readyState !== agent.ws.OPEN) {
      reject(new Error('Agent not connected'))
      return
    }

    const id = nextBotRequestId++
    const timer = setTimeout(() => {
      botPendingCalls.delete(id)
      reject(new Error('Agent tool call timeout'))
    }, timeoutMs)

    botPendingCalls.set(id, { code, resolve, timer })

    send(agent.ws, { type: 'tool_call', id, tool, args })
  })
}

/**
 * Tools that are safe to re-send after a timeout.
 *
 * A timeout only drops OUR resolver — the agent is still executing and its
 * reply is simply discarded. So retrying a tool that changes state runs it
 * twice: a cold app launch past the 15s Jarvis budget opened two windows while
 * the user was told "好" once, and a write, an install or a `git push` could
 * genuinely execute twice. Read-only tools are the only ones where a duplicate
 * is harmless.
 */
const RETRYABLE_TOOLS: ReadonlySet<string> = new Set([
  'remote_read_file',
  'remote_list_directory',
  'remote_search_files',
  'remote_grep',
  'remote_system_info',
  'remote_project_overview',
  'remote_list_projects',
  'remote_fetch_file',
])
// Deliberately absent: remote_write_file, remote_delete, remote_move_file,
// remote_push_file, remote_write_archive, remote_fetch_archive,
// remote_execute_command, remote_spawn_detached, remote_notify,
// remote_ig_post, remote_userscript_run, remote_browser_eval — all change
// state. remote_clipboard and remote_browse are excluded too: the former can
// write the clipboard, the latter navigates a live page.

/** Retry wrapper: retries once on timeout, and only for read-only tools. */
export async function callAgentTool(
  code: string,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<string> {
  try {
    return await callAgentToolOnce(code, tool, args, timeoutMs)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // Only retry on timeout — disconnect errors won't succeed on retry — and
    // only when re-running the tool cannot duplicate side effects.
    if (msg.includes('timeout') && RETRYABLE_TOOLS.has(tool)) {
      return callAgentToolOnce(code, tool, args, timeoutMs)
    }
    throw err
  }
}

/** Route bot-initiated tool results (called from handleAgentMessage) */
function tryRouteBotResult(msg: ToolCallResult | ToolCallError): boolean {
  const pending = botPendingCalls.get(msg.id)
  if (!pending) return false
  clearTimeout(pending.timer)
  botPendingCalls.delete(msg.id)
  if (msg.type === 'tool_result') {
    pending.resolve(msg.result)
  } else {
    pending.resolve(`Error: ${msg.error}`)
  }
  return true
}

/** Get the base directory reported by a connected agent. */
export function getAgentBaseDir(code: string): string | undefined {
  return agents.get(code)?.baseDir
}

/** Get the public URL for remote agents (tunnel or manual override). */
export { getPublicRelayUrl } from './tunnel.js'

export function startRelayServer(port: number): Server {
  relayPort = port

  // Clear stale connected flags from previous run — process may have
  // been killed without graceful close, leaving pairings.json lying.
  // Agents will reconnect and markConnected() restores them.
  const cleared = resetAllConnectedFlags()
  if (cleared > 0) {
    console.log(`[relay] Cleared ${cleared} stale connected flag(s) from previous run`)
  }

  // HTTP server with /relay-url endpoint for Electron auto-discovery
  const httpServer = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/relay-url') {
      const url = getPublicRelayUrl()
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' })
      res.end(url)
      return
    }
    // Userscript bridge: poll for queued JS, post results back.
    if (req.url?.startsWith('/us/poll') && req.method === 'GET') {
      const token = new URL(req.url, 'http://x').searchParams.get('token')
      if (!env.USERSCRIPT_TOKEN || token !== env.USERSCRIPT_TOKEN) {
        res.writeHead(401, { 'Access-Control-Allow-Origin': '*' }); res.end('unauthorized'); return
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify(takePendingCommands()))
      return
    }
    if (req.url === '/us/result' && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => { body += c; if (body.length > 2_000_000) req.destroy() })
      req.on('end', () => {
        try {
          const d = JSON.parse(body) as { id?: number; result?: string; error?: string; token?: string }
          if (env.USERSCRIPT_TOKEN && d.token === env.USERSCRIPT_TOKEN && typeof d.id === 'number') {
            submitUserscriptResult(d.id, d.result, d.error)
          }
        } catch { /* ignore */ }
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }); res.end('ok')
      })
      return
    }
    // Generated web pages (@page directive)
    if (handlePageRequest(req, res)) return
    // Cloudflare Tunnel health-check and browser requests
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('ClaudeBot Relay')
  })
  const relayHost = plannedRelayHost()
  const onListening = (): void => console.log(relayListeningLine(port, relayHost))
  if (relayHost) httpServer.listen(port, relayHost, onListening)
  else httpServer.listen(port, onListening)

  // Stated, not lowered: an agent returns several downloaded files as base64
  // in one message, so the ws default of 100 MiB stays.
  const wss = new WebSocketServer({ server: httpServer, maxPayload: 100 * 1024 * 1024 })

  // ws re-emits the HTTP server's errors here. Without a listener Node throws them, so a
  // port already taken (EADDRINUSE) used to end the main bot, and the launcher gave up
  // on it after three tries. The bot keeps running without the relay instead.
  wss.on('error', (err: NodeJS.ErrnoException) => {
    if (httpServer.listening) {
      console.error(`[relay] server error: ${err.message}`)
      return
    }
    relayPort = 0
    console.error(
      `[relay] could not listen on ${relayHost ?? 'all interfaces'}:${port} (${err.code ?? err.message}). ` +
      'Pairing, the desktop client and generated pages are off until the bot restarts with the port free.',
    )
  })

  // Ping all connected agents every 25s to keep WebSocket alive
  // (Cloudflare Tunnel, NAT routers, and proxies drop idle connections)
  const PING_INTERVAL_MS = 25_000
  setInterval(() => {
    for (const [, agent] of agents) {
      if (agent.ws.readyState === agent.ws.OPEN) {
        agent.ws.ping()
      }
    }
  }, PING_INTERVAL_MS)

  // Setup public URL: manual override > auto-tunnel > none (LAN fallback)
  if (env.RELAY_PUBLIC_URL) {
    setPublicRelayUrl(env.RELAY_PUBLIC_URL)
    console.log(`[relay] Public URL (manual): ${env.RELAY_PUBLIC_URL}`)
    // Even with a FIXED public URL we must publish it to rawtxt: Electron
    // clients discover the relay by scanning rawtxt for the newest wss:// paste.
    // Without this, clients keep resolving the stale (dead) auto-tunnel paste
    // from a previous run and never connect back. Republishing each start keeps
    // the fixed URL as the newest paste, beating any old trycloudflare paste.
    publishRelayUrl(env.RELAY_PUBLIC_URL).catch(() => {})
  } else if (env.RELAY_TUNNEL) {
    startTunnel(port).catch((err) => {
      console.error(`[relay] Failed to start tunnel: ${err instanceof Error ? err.message : err}`)
    })
  }

  wss.on('connection', (ws, req) => {
    let role: 'unknown' | 'agent' | 'proxy' | 'electron_chat' = 'unknown'
    let assignedCode = ''
    let assignedVirtualChatId = 0
    let rejected = false
    const caller = callerAddress(req)

    ws.on('message', (raw) => {
      const rawStr = typeof raw === 'string' ? raw : raw.toString()
      let msg: RelayInbound
      try {
        msg = JSON.parse(rawStr) as RelayInbound
      } catch {
        send(ws, { type: 'error', error: 'Invalid JSON' })
        return
      }
      // `null`, a number or a string is valid JSON but not a message: reading
      // `.type` off it would throw in this listener and take the bot down.
      if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
        send(ws, { type: 'error', error: 'Invalid message' })
        return
      }

      // First message determines role. The role is only taken once the
      // credential has been accepted: a refused socket can still deliver
      // frames it had already sent, and must not be treated as an agent or chat.
      if (role === 'unknown') {
        if (rejected) return
        const parsed = firstMessageSchema.safeParse(msg)
        if (!parsed.success) {
          rejected = true
          noteFailure(caller)
          const isLicense = (msg as { type?: unknown } | null)?.type === 'license_register'
          if (isLicense && ws.readyState === ws.OPEN) {
            const err: LicenseError = { type: 'license_error', error: '序號無效' }
            ws.send(JSON.stringify(err))
          } else {
            send(ws, { type: 'error', error: 'First message must be a valid agent_register, proxy_connect, electron_chat_register, license_register, or bat_credentials_request' })
          }
          ws.close()
          return
        }
        const first = parsed.data
        let accepted = false
        if (first.type === 'agent_register') {
          accepted = handleAgentRegister(ws, first.code, caller, first.baseDir, first.hostname)
          if (accepted) { role = 'agent'; assignedCode = first.code }
        } else if (first.type === 'proxy_connect') {
          accepted = handleProxyConnect(ws, first.code, caller)
          if (accepted) { role = 'proxy'; assignedCode = first.code }
        } else if (first.type === 'electron_chat_register') {
          accepted = handleElectronChatRegister(ws, first.code, first.clientId)
          if (accepted) role = 'electron_chat'
        } else if (first.type === 'license_register') {
          accepted = handleLicenseRegister(ws, first.licenseKey, first.clientId)
          if (accepted) role = 'electron_chat'
        } else {
          // Short-lived request/response: hand back the BAT credential pack for a
          // valid one-time code, then close. Never becomes a long-lived role.
          handleBatCredentialsRequest(ws, first.code, caller)
          ws.close()
        }
        if (!accepted) rejected = true
        return
      }

      // Subsequent messages — proxy handled by its own listener
      if (role === 'proxy') return

      if (role === 'agent') {
        handleAgentMessage(ws, assignedCode, msg, rawStr)
      }

      if (role === 'electron_chat') {
        if (msg.type === 'chat_message') {
          handleElectronChatMessage(ws, assignedVirtualChatId, msg as ChatMessage).catch((err) => {
            console.error(`[relay] Chat message error:`, err instanceof Error ? err.message : err)
          })
        } else if (msg.type === 'chat_callback') {
          handleElectronChatCallback(ws, assignedVirtualChatId, msg as ChatCallback).catch((err) => {
            console.error(`[relay] Chat callback error:`, err instanceof Error ? err.message : err)
          })
        } else if (msg.type === 'chat_voice') {
          handleElectronChatVoice(ws, assignedVirtualChatId, msg as ChatVoice).catch((err) => {
            console.error(`[relay] Chat voice error:`, err instanceof Error ? err.message : err)
          })
        }
      }
    })

    function handleElectronChatRegister(chatWs: WebSocket, code: string, clientId: string): boolean {
      if (refuseIfBlocked(chatWs, caller)) return false
      const chatIp = caller.ip
      const session = machineSession(code)
      // Allow reconnection if code exists in pairing-store OR is a known Electron code
      // (pairing-store codes get recycled on /pair re-run, but virtual-chat-store retains them)
      if (!session && !isCodeUsedByVirtualChat(code)) {
        noteFailure(caller)
        send(chatWs, { type: 'error', error: 'Invalid pairing code' })
        chatWs.close()
        return false
      }

      const virtualChatId = getOrCreateVirtualChat(clientId, code)
      assignedCode = code
      assignedVirtualChatId = virtualChatId

      registerVirtualChat(virtualChatId, chatWs, code)

      // Auto-set to remote mode so Claude has remote tools (MCP) for the Electron user's machine
      setUserProject(virtualChatId, { name: 'remote', path: remoteProjectPath(code) })

      const resp: ElectronChatRegistered = {
        type: 'electron_chat_registered',
        virtualChatId,
      }
      chatWs.send(JSON.stringify(resp))
      console.log(`[relay] Electron chat registered: clientId=${clientId.slice(0, 8)}... chatId=${virtualChatId} from=${chatIp}`)
      return true
    }

    function handleLicenseRegister(licWs: WebSocket, licenseKey: string, clientId: string): boolean {
      const licIp = caller.ip
      if (!caller.local && guesses.isBlocked(caller.ip)) {
        const err: LicenseError = { type: 'license_error', error: 'Too many attempts. Try again later.' }
        licWs.send(JSON.stringify(err))
        licWs.close()
        return false
      }
      const result = validateLicense(licenseKey)
      if (!result.valid) {
        noteFailure(caller)
        const err: LicenseError = { type: 'license_error', error: result.reason ?? '序號無效' }
        licWs.send(JSON.stringify(err))
        licWs.close()
        return false
      }

      const virtualChatId = getOrCreateVirtualChatWithLicense(clientId, licenseKey)
      assignedCode = licenseKey
      assignedVirtualChatId = virtualChatId

      registerVirtualChat(virtualChatId, licWs, licenseKey)

      setUserProject(virtualChatId, { name: 'remote', path: remoteProjectPath(licenseKey) })

      const resp: LicenseRegistered = {
        type: 'license_registered',
        virtualChatId,
        plan: result.license!.plan,
      }
      licWs.send(JSON.stringify(resp))
      console.log(`[relay] License registered: key=${licenseKey.slice(0, 7)}... plan=${result.license!.plan} chatId=${virtualChatId} from=${licIp}`)
      return true
    }

    ws.on('close', () => {
      if (role === 'agent' && assignedCode) {
        const current = agents.get(assignedCode)
        if (current?.ws === ws) {
          agents.delete(assignedCode)

          // Check if this was a graceful shutdown
          const gracefulReason = gracefulShutdowns.get(assignedCode)
          gracefulShutdowns.delete(assignedCode)
          markDisconnected(assignedCode, gracefulReason)

          // Reject all pending proxy requests for this agent
          const origins = requestOrigins.get(assignedCode)
          if (origins) {
            for (const [id, proxyWs] of origins) {
              send(proxyWs, { type: 'tool_error', id, error: 'Agent disconnected' })
            }
            requestOrigins.delete(assignedCode)
          }

          // Reject only THIS agent's pending bot-initiated calls. Previously
          // this rejected EVERY pending call, so one agent dropping aborted
          // other connected agents' in-flight /projects, /chat, etc.
          for (const [id, pending] of botPendingCalls) {
            if (pending.code !== assignedCode) continue
            clearTimeout(pending.timer)
            pending.resolve('Error: Agent disconnected')
            botPendingCalls.delete(id)
          }

          console.log(`[relay] Agent disconnected: code=${assignedCode} reason=${gracefulReason ?? '連線中斷'}`)
        }
      }

      if (role === 'electron_chat' && assignedVirtualChatId) {
        unregisterVirtualChat(assignedVirtualChatId)
        console.log(`[relay] Electron chat disconnected: chatId=${assignedVirtualChatId}`)
      }
    })

    ws.on('error', (err) => {
      console.error(`[relay] WebSocket error (${role}):`, err.message)
    })
  })

  return httpServer
}
