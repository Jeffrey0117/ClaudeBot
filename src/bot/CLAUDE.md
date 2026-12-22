# src/bot — Core Bot Logic

## Queue Processor Pipeline (`queue-processor.ts`)

`queue-processor.ts` only starts a turn and wires the runner's callbacks; the steps live in `processor/`:

| File | What it does |
|------|--------------|
| `context.ts` | `ProcessorContext` — the state one turn shares |
| `turn-ui.ts` | Status message, typing, 5s status tick, /cancel reminder, tidbits, CLAUDE.md warning |
| `session-notices.ts` | Session rotation, expiry notice, "/new" reminder |
| `result-handler.ts` | The pipeline below, in order (`prepareReply` → `deliverReply`) |
| `response-sender.ts` | Sends the answer: draft finalize or chunks, choice buttons, suggestions |
| `cmd-directives.ts` | `@cmd` execution, with the confirm prompt for dangerous commands |
| `auto-commit.ts`, `cross-project-dispatch.ts`, `remote-quota.ts`, `error-handler.ts` | One step each |

The order of the steps is pinned by `tests/bot/queue-processor.test.ts` — run it after any change here.

Claude's response flows through this pipeline:

```
Claude response → parse all directives
  → execute @file/@confirm/@notify
  → execute @pipe (CloudPipe)
  → execute @upload (file upload to upimg)
  → strip ALL directives from text
  → output hooks (mdfix, etc.)
  → extract [CTX] digest
  → send response text to Telegram
  → AUTO_COMMIT: commit + push (after the answer is out, so nobody waits for git)
  → execute @cmd LAST (restart confirms appear below response)
```

## AI Directives (`../utils/`)

| Directive | Handler | Purpose |
|-----------|---------|---------|
| `@cmd(/command)` | `command-executor.ts` | Execute bot commands via fake context (60s timeout) |
| `@file(path)` | `directives.ts` | Send file to user |
| `@confirm(q\|a\|b)` | `directives.ts` | Inline buttons → selection re-enqueued |
| `@notify(msg)` | `directives.ts` | Standalone 🔔 notification |
| `@upload(path)` | `upload-executor.ts` | Upload file to upimg, return public URL |
| `@page(path\|title)` | `page-executor.ts` | Publish generated HTML at `/p/<id>` on the relay (`../pages/`), send URL |
| `@pipe(svc.action)` | `pipe-executor.ts` | CloudPipe HTTP API call |
| `@run(project) task` | `cross-project-parser.ts` | Cross-project delegation |

## Context Digest ([CTX] system)
- Claude generates `[CTX]` blocks (status/summary/pending/next/files) every response
- `context-digest-store.ts` stores, strips from display text
- Auto-injected when user sends short/affirmative replies → prevents amnesia
- `last-response-store.ts` provides `[前次回覆參考]` injection

## Ordered Message Buffer (`ordered-message-buffer.ts`)
- Buffers text+voice per chat, keyed by Telegram message_id (ascending)
- Voice entries start `pending` → block flush until transcribed
- A lone text flushes after 350ms; 1s when more messages or a voice note are pending. 30s staleness sweep, forceFlush on project switch

## 4-Layer Memory
1. **Bookmarks** (`/save` → 📌) — clip plugin, `data/clips.json`, `/recall`
2. **Context Pins** (`/save` → 📎) — `context-pin-store.ts`, auto-injected every prompt
3. **AI Memory** (`/save` → 🧠) — claude-mem external tool
4. **Vault** (`/vault`) — message indexer (`../plugins/vault/`)

## Allot Integration (remote quota)
- `message-handler.ts` + `ordered-message-buffer.ts` — pre-enqueue gate via `getPluginModule('allot')?.tryReserve()`
- `queue-processor.ts` — post-completion settle via `settle()`, 429 detection via `on429Detected()`
- Only applies when `project.name === 'remote'` — local requests always pass

## Key Data Stores
- `state.ts` — selected project, AI model, pairing per chat
- `choice-store.ts` — inline button callback mapping
- `suggestion-store.ts` — AI-generated follow-up suggestions
- `context-pin-store.ts` — persistent context pins per project
- `bookmarks.ts` — favorite project shortcuts
