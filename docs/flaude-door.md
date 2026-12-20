# Flaude bridge

ClaudeBot can talk to a [Flaude](https://github.com/Jeffrey0117/flaude) running on the same machine,
through Flaude's door (its `docs/door.md`). The bot stays what it is and keeps Telegram; Flaude is one
more backend (`flaude`, beside `claude`, `gemini`, `bat-remote`). Nothing of Flaude is copied here, and
the bot's token is not given to Flaude.

## Turning it on

1. Flaude is running (`flaude start`); it has written `door.token` into its data folder (`~/.flaude`).
2. In the env file of the bot that should have it (the main bot: `.env`), add:

   ```
   FLAUDE_DOOR_URL=http://127.0.0.1:4497
   ```

   - `FLAUDE_DATA_DIR=` only if Flaude's data folder is not `~/.flaude`. The bot reads `door.token`
     from there at each request; the token is not copied into the env file and is never logged.
   - `FLAUDE_DEFAULT=true` only if a private chat that never chose anything should go to Flaude by
     itself while Flaude is running. Without it, a chat goes to Flaude only after `/flaude`.
3. Restart that bot. Settings are read at start.

Without `FLAUDE_DOOR_URL` nothing changes: no connection is made, `/flaude` and `/today` say the door
is not set. An address that is not `http://127.0.0.1:<port>` (or `localhost`) is refused and the bridge
stays off; the bot starts as usual.

## Using it

- `/flaude`: the conversations in Flaude as buttons (the ones asking or with a new answer first), then
  `新聊天`, `到專案做事` (pick a project; the next sentence starts work there), `回到原本的方式`.
- After choosing, everything said in the chat goes to that conversation: text, photos, text files and
  voice (as its transcript), through the bot's usual buffer and queue. The answer streams into one
  message as the bot's drafts do.
- `!sentence` stops the turn that is running and says the new sentence, as with any project;
  `/cancel` stops it.
- When Claude asks for a permission, a choice or a plan's approval, the question arrives with buttons.
  Typing instead answers in words (a reason for "no", or a reply to a question). Flaude's permission
  modes apply: this backend never skips permissions.
- Notices: an answer in a conversation this chat is not waiting on, a question waiting, everything
  quiet, the four-hour check, Flaude started again. They go to the chat on that conversation, else to
  `ADMIN_CHAT_ID`.
- 交辦 (a piece of work handed over in Flaude, "do it to the end"): the chat hears only when it began,
  when it stops on something only the person decides (`可以` / `不行` / take the conversation over), and
  when it is done (what it checked, ✓ or ✗; what it decided by itself, each with `否決`; `收下` or
  `結束`). The rounds it runs by itself in between are not told one by one. Needs a Flaude whose door has
  the `job` event and route (`src/flaude/jobs.ts`).
- `/today`: Flaude's board for the day, with a button to finish each line; `/today some words` writes
  a line first.

## When Flaude is not running

A chat on Flaude goes back to the project and model it had before, is told so once, and the message is
handled the bot's own way. When Flaude is back, the next message returns the chat to its conversation.

## How it is built

| | |
|---|---|
| `src/flaude/door-client.ts` | The door over HTTP and its event stream (reconnects by itself). |
| `src/flaude/routes.ts` | Which conversation a chat talks to. A chat on Flaude has the project path `flaude:<chat>[:<topic>]`, kept in `.flaude-routes.<bot>.json`. |
| `src/flaude/runner.ts` | The `flaude` AIRunner: say the sentence, stream the answer, finish when the door says that sentence's turn ended. |
| `src/flaude/bridge.ts` | Picker, buttons, notices, the day, the fallback gate. No Telegram in it. |
| `src/flaude/backend.ts`, `index.ts` | The pieces made from the settings; the wiring to Telegraf. |
| `scripts/flaude-harness.ts` | Drives the bridge with fake updates and a fake sender against a real Flaude. |

A `flaude:` path is not a folder: the queue takes no file lock for it and the "no CLAUDE.md" hint is
not shown. Context pins, the `[CTX]` digest and `--resume` sessions are the bot's own and are not sent
to Flaude; the conversation's memory is Flaude's.

Tests: `tests/flaude/`.
