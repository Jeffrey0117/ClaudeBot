# src/remote — Remote Pairing

## Architecture

```
Telegram → Bot (A-side) → relay-server.ts → WebSocket → agent.ts (N-side)
                                                          └── tool-handlers.ts (10 MCP tools)
```

## Components
- `relay-server.ts` — WebSocket relay, handles pairing handshake + `callAgentTool()` for bot-initiated tool calls
- `relay-host.ts` — where the relay listens: 127.0.0.1 until `REMOTE_ENABLED`, `REMOTE_CHAT_IDS`, `RELAY_TUNNEL` or `RELAY_PUBLIC_URL` is set (then every interface); `RELAY_HOST` overrides with `127.0.0.1` or `0.0.0.0` only (env.ts refuses anything that would stop serving 127.0.0.1). Local clients, the tunnels included, connect to 127.0.0.1, never `localhost`. A listen failure is logged and the bot keeps running without the relay
- `agent.ts` — runs on remote machine, connects back to relay
- `protocol.ts` — message types and serialization
- `tool-handlers.ts` — 11 tools: read, write, list, search, grep, execute, sysinfo, overview, fetch, push, list_projects

## Commands
- `/pair code@ip:port` — connect to remote agent
- `/unpair` — disconnect
- `/rpair` — restart remote agent
- `/projects` — remote-only users: list project folders on agent's machine
- `/grab /path` — download file from remote
- Doc push: send any file to bot while paired → lands on remote

## Remote-Only Users
- `REMOTE_CHAT_IDS` env var — users can only access bot through pairing
- Whitelisted commands: `/start`, `/login`, `/help`, `/status`, `/cancel`, `/new`, `/pair`, `/unpair`, `/machines`, `/model`, `/projects`, `/select` (list lives in `src/auth/host-access.ts`)
- All other commands blocked with "🚫 遠端帳號無法使用此指令" — including `/chat` (general mode runs in a folder on the bot host)
- **One rule, one place**: `isHostRestricted(chatId)` in `src/auth/host-access.ts` decides who may touch the bot host (remote-only accounts and desktop clients may not; an admin licence may). The queue (`enqueue`), the AI directives (`@file` `@upload` `@page` `@pipe` `@cmd`, auto-sent images), the Electron button bridge and the CLI isolation flags all ask it. New host-side features must ask it too.

## Bot-Initiated Tool Calls
- `callAgentTool(code, tool, args)` — bot calls agent tools directly (not via MCP proxy)
- Uses request IDs starting at 900,000 to avoid collision with proxy requests
- Used by `/projects` to list remote directories

## State
- `pairings.json` — per-bot pairing state
- Fallback: `state.selectedProject ?? (getPairing(...)?.connected ? remote : null)`
- Per-instance isolation via BOT_ID
- Remote project path convention: `remote:${folderName}`
