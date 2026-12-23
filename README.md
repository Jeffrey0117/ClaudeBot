<p align="center">
  <img src="claudebot-logo.png" alt="ClaudeBot" width="160" />
</p>

<h1 align="center">ClaudeBot</h1>

<p align="center">
  <strong>Not a pipe to Claude. A command center on your phone.</strong>
</p>

<p align="center">
  <a href="README.zh-TW.md">繁體中文</a> | English
</p>

<p align="center">
  <a href="https://jeffrey0117.github.io/ClaudeBot/">Documentation</a> ·
  <a href="https://jeffrey0117.github.io/ClaudeBot/guide.html">Guide</a> ·
  <a href="https://github.com/Jeffrey0117/claudebot-plugins">Plugin Store</a>
</p>

---

Send a Telegram message. Claude edits the code in your project folder and streams what it is doing into the chat. Add to a running task by just typing, switch projects, hand work to another machine. All from your phone.

ClaudeBot drives the Claude Code CLI already logged in on your machine, so the core needs no AI API key — only a Telegram bot token. A few optional features use their own keys (see [Configuration](#configuration)).

## Why ClaudeBot?

Most "Telegram + AI" projects are thin wrappers — paste a prompt, get a response. ClaudeBot is a **platform**:

- **You send a message, AI edits your code** — real files, real git repos, the project's own context
- **Live streaming** — in a private chat the reply is written into one Telegram message as it arrives (edits at most every 300ms)
- **A session that stays open** — each local project keeps one running Claude session; a message sent mid-task interrupts the turn and continues with your addition, `/cancel` stops the turn without losing the session
- **Per-project queue** — work is queued per project; different projects run side by side (up to `MAX_PARALLEL`, default 3), and a cross-bot lock file keeps two bots out of the same folder
- **Session memory** — conversations resume per project via `--resume`; when a session expires or is rotated, the next one starts from a stored digest
- **Model choice** — `/model` switches between Claude Haiku / Sonnet / Opus, Gemini, or Auto (see [AI backends](#ai-backends) for what each really does)
- **Plugins** — screenshots, dice, timers, system info, web search and more, run by the bot itself without an AI turn
- **Multi-bot from one codebase** — one launcher starts a bot per `.env`, `.env.bot2`, … file; `/newbot` adds one from Telegram
- **Voice** — speak into Telegram, a local Sherpa-ONNX recogniser transcribes, AI executes
- **Remote pairing** — `/pair` another machine and the AI reads, writes and runs things there over WebSocket + MCP
- **AI directives** — Claude can trigger bot commands, send files, publish pages and ask with buttons
- **Memory** — bookmarks, context pins, AI memory, and a message index
- **Git worktree isolation** — bots can work on the same project on separate branches
- **`/deep`** — Opus, a doubled turn limit and a prompt that asks for subagents
- **`/parallel`** — several tasks at once, each in its own worktree
- **Cross-project delegation** — `@run(project)` queues a task on another project

## How It Compares

| | ClaudeBot | tmux bridge | API wrapper |
|---|---|---|---|
| Output | Streamed into the message (private chats) | After completion | N/A |
| Concurrency | Per-project queue + cross-bot file lock | Single request | N/A |
| Auth | Chat ID whitelist, optional password (bcrypt hash supported), rate limit | None | API key |
| Multi-project | Session per project, auto-resume | Single session | N/A |
| UI | Buttons, voice, optional follow-up suggestions | Plain text | Web form |
| Extensibility | Plugin system + Plugin Store | Shell scripts | YAML config |
| Memory | Bookmarks / pins / AI memory / message index | None | Stateless |
| Remote | WebSocket pairing, 25 MCP tools for the AI | SSH only | N/A |

## Architecture

```
Telegram ──> ClaudeBot ──> Claude Code CLI (default) / Gemini CLI
  (you)          │              │
              Plugins       Projects ──> @run(other-project)
         (no AI turn)          │
                          Paired machines (WebSocket relay)
```

## Features

### AI backends

| Backend | What it is | How you get it |
|---------|-----------|----------------|
| `channel` | A persistent Claude Code session per project. Typing while it runs interrupts the turn and carries on with your message. | Default for local projects. `/channel off` per project to go back to one CLI run per message; `/channel status` to check. |
| `claude` | One Claude Code CLI run per message (`--resume` keeps the conversation). | `/channel off`, and always used for paired (remote) sessions unless `CHANNEL_REMOTE=1`. |
| `gemini` | Gemini CLI (Flash-Lite / Flash / Pro). | `/model`, with the Gemini CLI installed. Text messages use it only where `channel` is off. Photos are not passed to Gemini. |
| `auto` | Keyword router: architecture/design words → Opus, coding words → Sonnet, otherwise `DEFAULT_MODEL`. | `/model` → Auto. |
| `flaude` | Hands the conversation to [Flaude](docs/flaude-door.md) running on the same machine. | Set `FLAUDE_DOOR_URL`; then `/flaude` and `/today`. |
| `bat-remote` | Runs the turn on a Better Agent Terminal host. | `BAT_REMOTE_*` settings, see [docs/bat-remote-protocol.md](docs/bat-remote-protocol.md). |

A `codex` backend is registered but is a placeholder that replies "not yet available".

### AI Directive System

Claude can put directives in its reply, each on its own line; the bot removes them from the text and carries them out:

| Directive | What It Does | Example |
|-----------|-------------|---------|
| `@cmd(/command)` | Run a bot command | `@cmd(/schedule bitcoin 09:00)` |
| `@file(path)` | Send a file from the project to you | `@file(report.md)` |
| `@confirm(q\|a\|b)` | Show inline buttons | `@confirm(Which DB?\|PostgreSQL\|SQLite)` |
| `@notify(msg)` | Send a separate notification | `@notify(Build complete, 0 errors)` |
| `@upload(path)` | Upload a file and return its URL (needs `DUK_UPLOAD_URL` / `DUK_API_KEY` for images) | `@upload(chart.png)` |
| `@page(path\|title)` | Publish a generated HTML page on the relay and send its URL | `@page(report.html\|Weekly report)` |
| `@run(project) task` | Queue a task on another project | `@run(CloudPipe) update the endpoint` |
| `@pipe(service.action)` | Call CloudPipe | `@pipe(monitor.status)` |
| `@pin(text)` / `@unpin(N)` / `@pin_update(N, text)` | Manage context pins | `@pin(We use Prisma)` |
| `@learn(rule)` | Store a rule for later turns | |

Commands that change things — `/restart`, `/deploy`, `/land`, `/sync`, `/install`, `/uninstall`, the remote-control commands and others — are not run on Claude's say-so: you get a ✅/❌ button first. `@file` and `@upload` only hand out files inside the project, and never credential files (`.env*`, keys, session and pairing stores).

### Memory

| Layer | Command | Where it lives | Use Case |
|-------|---------|----------------|----------|
| **Bookmarks** | reply to a message with `/save` → 📌 | `data/clips.json`, per chat (20 max); `/recall`, `/unsave` | Quick recall of snippets |
| **Context Pins** | `/save` → 📎, or `/context pin` | Per project (10 max), added to every prompt sent to Claude | "We use Prisma, not Sequelize" |
| **AI Memory** | `/save` → 🧠 | Asks the AI to store it with the separate `claude-mem` tool | Long-term notes |
| **Vault** | `/vault` | Index of the text messages you send (100-character preview each) | Search, `/vault inject`, `/vault summary` |

`/save`, `/recall` and `/unsave` come from the `clip` plugin and `/vault` from the `vault` plugin; both must be listed in `PLUGINS`. `/vault inject`, `/vault summary` and 🧠 each spend an AI turn.

**Context Digest** — Claude ends each reply with a `[CTX]` block (status, summary, pending, next, files). The bot strips it from what you see and stores it per project. It is put back in front of your message when you answer briefly ("OK", "好") and when a new session starts. `/ctx` shows it, `/ctx clear` resets it, `/ctx reload` re-reads the spec files.

### Smart UI

- **Choice detection** — a numbered list with a "pick one" prompt becomes inline buttons
- **Yes/No detection** — a closing yes/no question gets confirmation buttons
- **Parallel task detection** — a list of tasks in a git project gets a `/parallel` suggestion
- **Follow-up suggestions** — up to 3 next-step buttons after a reply; off unless `SUGGESTIONS_ENABLED=1`

### Multi-Bot & Git Worktree

The launcher (`npm run dev`) starts one bot per env file: `.env`, `.env.bot2`, `.env.bot3`, … `/newbot <BOT_TOKEN>` writes the next one; the launcher reads the list of env files when it starts, so run the launcher again to bring the new bot online. With `BOT_SLEEP_AFTER_MIN` set in the main `.env`, idle secondary bots are stopped and started again on their next message.

Set `WORKTREE_BRANCH` in a bot's env file and that bot works in its own git worktree:

```
ProjectName/           ← master
ProjectName--bot1/     ← WORKTREE_BRANCH=bot1
ProjectName--bot2/     ← WORKTREE_BRANCH=bot2
```

- `WORKTREE_PROJECTS` limits this to the named projects
- Queue, lock and session are keyed on the worktree path
- `/deploy <commit message>` — commit → merge into `master` → push (and sync the other worktrees)
- `/land` — merge this bot's branch into `master` and push, nothing else
- `/sync` — merge `master` into every worktree, rolled back on conflict or type error
- The base branch is `master`; a repository whose main branch has another name is not supported

### Remote Pairing

Pair another machine and the AI works there:

```
Telegram → Bot (your PC) ← WebSocket relay ← Agent (remote machine)
                                              └── tools the AI can call:
                                                  16 remote_* (read, write, list, search, grep,
                                                  execute, system info, project overview, fetch,
                                                  push, delete, move, clipboard, notify,
                                                  spawn detached, fetch archive)
                                                  9 ab_* browser tools
```

1. Set `REMOTE_ENABLED=true`. The main bot serves the relay on `RELAY_PORT` (default 9877). On the same network that is enough; otherwise set `RELAY_TUNNEL=true` (a cloudflared or localtunnel tunnel) or `RELAY_PUBLIC_URL`. Until one of these (or `REMOTE_CHAT_IDS`) is set, the relay listens on 127.0.0.1 only, so a fresh install opens no port to the network; `RELAY_HOST=0.0.0.0` or `RELAY_HOST=127.0.0.1` decides it yourself.
2. Send `/pair`. The bot answers with the relay URL and a one-time code, valid for 5 minutes.
3. On the other machine, enter them in the desktop client (Windows installer on [Releases](https://github.com/Jeffrey0117/ClaudeBot/releases), or build it with `npm run pack`), or run the agent directly:

```bash
npm run remote -- <relay-url> <code> [base-dir]
```

- `/machines` — list paired machines and switch between them; `/unpair` — disconnect
- `/grab <path>` — download a file from the remote; `/rstatus`, `/rlog` — system state and logs
- `/rx`, `/rls`, `/rshot`, `/ropen`, `/ron`, `/rkill`, `/rclip`, `/rnotify`, `/rpull`, `/rpower` — run a command, list a folder, take a screenshot, open a URL or app, and so on
- `/js` — run JavaScript in the remote machine's Chrome over the DevTools Protocol
- **File push** — send a non-image file to the bot while paired and it lands in the remote's `~/Downloads` (the caption sets another path)
- **Remote-only users** — chat IDs listed in `REMOTE_CHAT_IDS` and not in `ALLOWED_CHAT_IDS` may only use a paired machine, never this host
- **Quota** — the `allot` plugin gives each paired chat a rate limit and a weekly budget
- A blacklist on the agent refuses destructive shell commands (`rm -rf`, `format`, killing every Node process, …)

More: [docs/remote-pairing.md](docs/remote-pairing.md).

### Voice Pipeline

```
Telegram voice → OGG → ffmpeg 16kHz mono WAV → Sherpa-ONNX (local, Python)
     → punctuation fallback (biaodian) → Gemini CLI tidies the shown text (⚡ until done)
```

- Off until a recogniser is installed: the bot uses one it finds (`SHERPA_SERVER_PATH`, or a `Sherpa_ASR` folder next to ClaudeBot) and downloads nothing by itself. `VOICE=true` installs it there (git clone, then the speech model on first start); `VOICE=false` turns voice off
- Recognition runs locally; with several bots, only the main bot loads the model and the others ask it over a loopback port
- The ordered message buffer holds later messages until a voice note is transcribed, so voice and text normally reach the AI in the order you sent them
- `/asr` — transcribe the next voice message only, without sending it to the AI; `/asr on` keeps that mode for 5 minutes; `/asr off` ends it

### Ordered Message Buffer

Messages can reach the bot out of order (network, transcription delay). The buffer puts them back:

- Sorted by Telegram `message_id` per chat
- A voice entry is `pending` and holds the flush until it is transcribed
- A lone text waits 350ms, 1 second when more is arriving; anything older than 30 seconds is swept
- Flushed on project switch

### Plugins

21 plugins ship in `src/plugins/`. A plugin runs only if it is named in `PLUGINS` (the setup wizard suggests `screenshot,dice,reminder,sysinfo,browse,cost`); the command of a disabled plugin answers that it is not enabled.

| Plugin | Commands | What it does |
|--------|----------|--------------|
| allot | `/allot` | Rate limit and weekly budget for paired chats |
| browse | `/browse` | Interactive browser (PinchTab if `PINCHTAB_URL` is set, else Playwright) |
| calc | `/calc` | Calculator |
| chain | `/chain` | Chain steps (`bv`, `pipe`, `notify`, `wait`, `/command`) into a workflow; `{{prev}}` / `{{step.N}}`; daily schedule |
| clip | `/save` `/recall` `/unsave` | Bookmark / pin / AI memory |
| cost | `/cost` `/usage` | Spend panel; `/usage` needs `ANTHROPIC_ADMIN_KEY` |
| dice | `/dice` `/coin` | Dice and coin flip |
| github | `/star` `/follow` | Star a repo, follow a user (`GITHUB_TOKEN`) |
| map | `/map` | Saved places as Google Maps links |
| mcp | `/mcp` | List and call tools of MCP servers |
| mdfix | `/mdfix` | Converts GitHub Markdown to what Telegram renders |
| reminder | `/remind` | Timers: `/remind 5m tea` (seconds, minutes, hours; lost on restart) |
| remote | `/desktop` `/downloads` `/ls` `/rcat` `/rwrite` `/rinfo` `/rexec` `/find` | File and command panel for a paired machine |
| scheduler | `/schedule` | Daily Bitcoin price push: `/schedule bitcoin 09:00` |
| screenshot | `/screenshot` | Screenshot of the desktop or a URL |
| search | `/search` | DuckDuckGo search |
| stats | `/stats` | Activity statistics |
| sysinfo | `/sysinfo` | CPU, memory, disk |
| task | `/task` | Daily plan with time slots and notifications |
| vault | `/vault` | Message index: search, inject, summary |
| write | `/write` `/writenote` | AI-written article or note — calls the Anthropic API with `ANTHROPIC_API_KEY` |

**Plugin Store** — install more from the [registry](https://github.com/Jeffrey0117/claudebot-plugins):

```
/store          — browse the registry
/install name   — install a plugin from the registry
/uninstall name — remove a plugin (deletes its folder under src/plugins)
/reload         — reload plugins without restarting
```

The registry lists 14 of the 21 plugins above and nothing beyond them yet (last updated March 2026). For a plugin that already ships, `/install` just enables it.

### Productivity Tools

- **Todos** (`/todo`, `/todos`) — per-project lists, `/todos all` across projects
- **Ideas** (`/idea`, `/ideas`) — tagged idea log; `#dev`, `#biz`, `#life` get their own icons
- **Task planner** (`/task`, plugin) — daily schedule with time slots (✅🔔⏰⬜) and notifications
- **Chains** (`/chain`, plugin) — saved multi-step workflows, optionally daily at `HH:MM`
- **Reminders** (`/remind`, plugin) — one-off timers
- **Project shortcuts** (`/fav`, `/1`–`/9`) — jump to a bookmarked project
- **`/run <project> <prompt>`** — one prompt on another project without switching
- **`/last`** — send a recent message again

### Web tools

- **`/bv <url> [instruction]`** — Browser Vision: Playwright opens the page, Gemini looks at the screenshot and, given an instruction, clicks and types until done. `/bv save` / `/bv play` keep and replay a run as a playbook. Needs `GEMINI_API_KEY`. Sites behind CAPTCHAs or heavy bot protection may refuse.
- **`/sniff <url> [seconds]`** — opens the page in Chrome and lists the JSON APIs it called
- **`/us`** — keep userscripts (`/us add`) and run one on a page (`/us run <name> <url>`), with downloads captured
- **`/igdl <link>`** — download an Instagram post or reel
- **`/ig`** — post to Instagram now or on a schedule, through a logged-in Chrome

`/sniff`, `/us`, `/js` and `/ig` drive Chrome over the DevTools Protocol (port 9222) with a dedicated browser profile.

### Cross-Project Delegation

```
You: "Update the API format and make ClaudeBot use the new format"
Claude: fixes ClaudeBot code, then writes:
  @run(CloudPipe) update the API endpoint to accept the new format
```

The bot queues that task on the named project and tells you if it cannot find it.

### CloudPipe Integration

If you run CloudPipe, the author's self-hosted deploy server (set `CLOUDPIPE_URL`, or keep it in a sibling `CloudPipe` folder), Claude can call it with `@pipe`:

```
@pipe(monitor.status)         ← all monitored URLs
@pipe(monitor.add, URL)       ← add a health check
@pipe(gateway.tools)          ← list gateway tools
@pipe(health)                 ← is CloudPipe running?
```

Also `monitor.check` / `monitor.remove`, `gateway.call` / `gateway.pipelines` / `gateway.refresh`. `/x1 <what you want to do>` asks CloudPipe's index which project can do it, and `/repo` shows the current project's `.repo` file.

### Live Draft Streaming

- **Throttled edits** — at most one edit every 300ms; small changes wait longer, and the bot backs off when Telegram rate-limits
- **`[CTX]` blocks are stripped** while streaming
- **Fallback** — Markdown edit, then plain-text edit, then the draft is deleted and the text sent as a new message
- **Private chats only** — groups get the final message

### Deep Analysis Mode

```
/deep analyze the auth module's security vulnerabilities
```

- **Opus**
- **Twice the turn limit** — 2 × `MAX_TURNS`, or 30 when it is unset
- **A prompt that asks Claude to split the question across subagents.** An optional `data/subagent-spec.md` adds your own protocol; the repository does not ship one.

### Parallel Execution

```
/parallel
1. Add login page to frontend
2. Create user table in database
3. Write API auth endpoints
```

After you confirm with a button, each task runs in its own git worktree, side by side. At most `MAX_PARALLEL` tasks (default 3, up to 10).

- `/parallel status` — progress
- `/parallel cancel` — drop the job and its worktrees
- When a task finishes, its branch's commits are merged back into `master`; a branch that conflicts is kept for you to resolve

### Other faces

- **Jarvis** — a full-screen red-dot web page: tap, speak, hear the answer. The browser does the listening and the speaking (the local recogniser steps in when the browser hears nothing), and the page shares the admin chat's session and selected project. Starts on `JARVIS_PORT` (3106) when `JARVIS_TOKEN` and `ADMIN_CHAT_ID` are set.
- **Web dashboard** — bot heartbeats, running tasks, a chat panel and a dispatch panel for paired machines on `127.0.0.1:3100`. Set `DASHBOARD=true` and build the page once with `npm run build:dashboard`; until then that address says so.
- **Desktop client** — an Electron app for pairing and chatting from another computer. The Windows installer is on [Releases](https://github.com/Jeffrey0117/ClaudeBot/releases); it is signed with a self-signed certificate, so import the attached `codesign.cer` once (`scripts/trust-cert.ps1`) or Windows may block it. From a clone: `npm run pack` builds it, `npm run chat` runs it.
- **Flaude** — with `FLAUDE_DOOR_URL` set, `/flaude` connects a chat to a Flaude conversation and `/today` shows its result board. See [docs/flaude-door.md](docs/flaude-door.md).

### Additional Features

- **Auto-commit** — with `AUTO_COMMIT=true`, the bot commits **and pushes** after the AI changes files (`bot: auto-sync <timestamp>`); from a worktree it also merges into `master`
- **`/claudemd`** — have the AI write or update the project's `CLAUDE.md`
- **Bot description** — the bot's Telegram description shows the selected project
- **Image analysis** — send a photo and Claude reads it
- **Idle tidbits** — small fillers during long waits, with `TIDBITS_ENABLED=true`
- **`/restart`** — restart this bot, or `/restart all`; every allowed chat is told when it is back
- **Plain-text shortcuts** — short messages such as "部署 …" or "重啟 …" are handled without an AI turn
- **Launcher notifications** — crashes, respawns and startups are sent to `ADMIN_CHAT_ID`
- **`/chat`** — talk without selecting a project; `/new` starts a fresh conversation; `/status` shows the queue

`/help` in the bot lists every command.

## Security

- **Chat ID whitelist** — only `ALLOWED_CHAT_IDS` get an answer
- **Password login** — optional: with `AUTO_AUTH=true` (the default) whitelisted chats skip `/login`; set `AUTO_AUTH=false` to require the password. `LOGIN_PASSWORD_HASH` is checked with bcrypt, `LOGIN_PASSWORD` is compared as plain text
- **Rate limiting** per chat (`RATE_LIMIT_MAX` per `RATE_LIMIT_WINDOW_MS`, default 10 per minute)
- **AI CLIs are spawned with `shell: false`**
- **Settings validated with zod** at startup
- **Confirm before dangerous `@cmd`** — the AI cannot restart, deploy or control a remote machine without your tap
- **Credential files stay put** — `@file` / `@upload` refuse `.env*`, keys, session and pairing stores, and anything outside the project
- **Remote command blacklist** — the agent on a paired machine refuses destructive commands
- **Cross-bot file lock** — `.claudebot.lock` keeps two bots from working in the same local project folder at once

Note: by default (`SKIP_PERMISSIONS`) the Claude CLI runs without its permission prompts, so the AI can change any file your user account can. Point `PROJECTS_BASE_DIR` only at folders you are willing to let it edit.

Found a security problem? Please report it privately: [SECURITY.md](SECURITY.md).

## Quick Start

```bash
git clone https://github.com/Jeffrey0117/ClaudeBot.git
cd ClaudeBot
npm install
npm run setup    # interactive wizard — writes .env
npm run dev      # or double-click start.bat on Windows
```

The wizard asks for the bot token (and checks it with Telegram), your chat ID, the projects folder, an optional password, the default model and the plugins to enable. If the bot later answers "Not authorized", the same message tells you the chat ID to put in `ALLOWED_CHAT_IDS`.

> **Prerequisites:** Node.js 20.18+, git, [Claude CLI](https://docs.anthropic.com/en/docs/claude-code) (logged in), a Telegram bot token from @BotFather.
>
> **Language:** the bot's own messages (welcome, buttons, errors, plugin output) are in Traditional Chinese. There is no English interface yet.
>
> Optional:
> - **Gemini CLI** — the Gemini backend and tidying of voice transcripts
> - **Voice** — Python and [Sherpa_ASR](https://github.com/Jeffrey0117/Sherpa_ASR) (built on [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)) with its requirements and model installed. The bot uses `SHERPA_SERVER_PATH`, else a `Sherpa_ASR` folder next to ClaudeBot. With `VOICE=true` it clones that repository there when neither exists; without it, nothing is downloaded.
> - **Browser features** (`/screenshot`, `/browse`, `/bv`) — `npx playwright install chromium`
>
> ffmpeg comes with the install (`ffmpeg-static`).

<details>
<summary>Guided install script</summary>

`node bin/cli.mjs` (from a clone) does the same steps for you: it asks for an install folder (default `~/claudebot`), downloads the repository from GitHub, runs `npm install` and the setup wizard, and offers to start the bot. Where an install already exists it shows a menu instead: start, update, re-run setup, show path. `package.json` names it `claudebot-app` for `npx`, but that package is not on npm yet.

</details>

| Script | What it does |
|--------|--------------|
| `npm run dev` | Launcher: one bot per env file |
| `npm run dev:single` | A single bot, no launcher |
| `npm run setup` | Setup wizard |
| `npm test` | Tests (vitest) |
| `npm run build` | Compile to `dist/` |
| `npm start` | One bot from the compiled code, without the launcher |
| `npm run remote -- <relay-url> <code>` | Remote agent on a machine to be paired |
| `npm run dashboard` | Dashboard server on its own |
| `npm run build:dashboard` | Build the dashboard's web page (once) |
| `npm run pack` | Build the desktop client (Windows; `pack:mac`, `pack:linux`) |

## Configuration

Settings live in `.env` (see [.env.example](.env.example)); additional bots use `.env.bot2`, `.env.bot3`, ….

| Variable | Default | Purpose |
|----------|---------|---------|
| `BOT_TOKEN` | required | Telegram bot token |
| `ALLOWED_CHAT_IDS` | required | Chat IDs allowed to use the bot, comma-separated |
| `PROJECTS_BASE_DIR` | required | Folder(s) that hold your projects, comma-separated |
| `AUTO_AUTH` | `true` | Whitelisted chats skip `/login` |
| `LOGIN_PASSWORD` / `LOGIN_PASSWORD_HASH` | empty | Password, needed when `AUTO_AUTH=false` |
| `DEFAULT_MODEL` | `sonnet` | `haiku`, `sonnet` or `opus` |
| `MAX_TURNS` | unset | Turn limit per request |
| `PLUGINS` | empty | Plugins to enable, comma-separated |
| `SKIP_PERMISSIONS` | `true` | Run the Claude CLI without permission prompts |
| `ADMIN_CHAT_ID` | unset | Where launcher events go; also needed for Jarvis |
| `AUTO_COMMIT` | `false` | Commit and push after AI changes |
| `WORKTREE_BRANCH` / `WORKTREE_PROJECTS` | empty | Worktree isolation for this bot |
| `MAX_PARALLEL` | `3` | Concurrent projects / `/parallel` tasks (2–10) |
| `REMOTE_ENABLED` | `false` | Remote pairing |
| `RELAY_PORT` / `RELAY_TUNNEL` / `RELAY_PUBLIC_URL` | `9877` / `false` / empty | Relay for paired machines |
| `RELAY_HOST` | empty | Relay address: empty = every interface once remote access is set up, else 127.0.0.1; or `127.0.0.1` / `0.0.0.0` |
| `REMOTE_CHAT_IDS` | empty | Chats limited to their paired machine |
| `DASHBOARD` / `DASHBOARD_PORT` | `false` / `3100` | Web dashboard |
| `JARVIS_TOKEN` / `JARVIS_PORT` | empty / `3106` | Jarvis voice page |
| `VOICE` | `auto` | `auto`: use Sherpa_ASR if installed; `true`: also install it when missing; `false`: voice off |
| `SHERPA_SERVER_PATH`, `BIAODIAN_PATH` | empty | Voice recognition server, punctuation tool |
| `ASR_SHARE_PORT` / `ASR_IDLE_UNLOAD_MIN` | `3107` / `0` | Shared recogniser port; unload the model when idle |
| `BOT_SLEEP_AFTER_MIN` | unset | Put idle secondary bots to sleep (main `.env`) |
| `GEMINI_API_KEY` | empty | `/bv` vision |
| `ANTHROPIC_API_KEY` | unset | `write` plugin |
| `ANTHROPIC_ADMIN_KEY` | empty | `/usage` |
| `GITHUB_TOKEN` | empty | `github` plugin |
| `CLOUDPIPE_URL` / `CLOUDPIPE_TOKEN` | unset / empty | `@pipe` target; secret for CloudPipe's webhook |
| `FLAUDE_DOOR_URL` | empty | Flaude bridge |
| `PLUGIN_REGISTRY_URL` | the claudebot-plugins registry | Plugin Store source |
| `PREVENT_SLEEP` | `false` | Keep the computer awake while the bot runs |

The full list, with defaults, is the schema in [src/config/env.ts](src/config/env.ts).

## Documentation

Docs site: **[jeffrey0117.github.io/ClaudeBot](https://jeffrey0117.github.io/ClaudeBot/)** · In this repository: [remote pairing](docs/remote-pairing.md), [Flaude door](docs/flaude-door.md), [BAT remote protocol](docs/bat-remote-protocol.md).

---

## Part of a Bigger Picture

ClaudeBot is one of several tools by the same author:

| Tool | What It Does |
|------|-------------|
| [**DevUp**](https://github.com/Jeffrey0117/DevUp) | Rebuilds a workspace on a new machine |
| [**ZeroSetup**](https://github.com/Jeffrey0117/ZeroSetup) | Run a GitHub project with a double-click |
| **ClaudeBot** | Write and edit code from your phone via AI — *you are here* |
| **CloudPipe** | Self-hosted deploys; ClaudeBot talks to it with `@pipe` and receives its events |
| [**MemoryGuy**](https://github.com/Jeffrey0117/MemoryGuy) | Memory and port dashboard |

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Jeffrey0117/ClaudeBot&type=date&legend=top-left)](https://www.star-history.com/?repos=Jeffrey0117%2FClaudeBot&type=date&legend=top-left)

## License

MIT — see [LICENSE](LICENSE).
