/**
 * The `flaude` backend's own pieces, made once from the bot's settings: the door, the routes, the runner.
 * Kept apart from index.ts so the AI registry can take the runner without loading the bot's chat state.
 */
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { env } from '../config/env.js'
import { statePath } from '../config/paths.js'
import { deriveBotId } from '../config/bot-id.js'
import { createDoorClient, type DoorImage } from './door-client.js'
import { createRouteStore, type Route } from './routes.js'
import { createFlaudeRunner } from './runner.js'

const DEFAULT_URL = 'http://127.0.0.1:4497'
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
export const NOT_SET = 'Flaude 的門沒有設定。在這個 bot 的 .env 加上 FLAUDE_DOOR_URL（例如 http://127.0.0.1:4497）再重啟。'

const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/
// A door anywhere but this machine is not used: the bridge stays off, and the bot starts as it always did.
const urlOk = !env.FLAUDE_DOOR_URL || LOCAL.test(env.FLAUDE_DOOR_URL)
if (!urlOk) console.error('[flaude] FLAUDE_DOOR_URL must be http://127.0.0.1:<port>; the Flaude bridge is off')

export const flaudeEnabled = (): boolean => Boolean(env.FLAUDE_DOOR_URL) && urlOk

function readImage(path: string): DoorImage | null {
  const type = IMAGE_TYPES[extname(path).toLowerCase()]
  try {
    if (!type || statSync(path).size > MAX_IMAGE_BYTES) return null
    return { type, data: readFileSync(path).toString('base64') }
  } catch { return null }
}

// One file a bot: several bots run from this folder, and each has its own chats.
const routesFile = (): string => statePath(`.flaude-routes.${deriveBotId()}.json`)
export const routes = createRouteStore({
  load: () => { try { return JSON.parse(readFileSync(routesFile(), 'utf-8')) as Record<string, Route> } catch { return {} } },
  save: (all) => writeFileSync(routesFile(), JSON.stringify(all, null, 2)),
})
export const door = createDoorClient({ base: (urlOk && env.FLAUDE_DOOR_URL) || DEFAULT_URL, tokenFile: join(env.FLAUDE_DATA_DIR || join(homedir(), '.flaude'), 'door.token') })

export const flaudeRunner = createFlaudeRunner({ door, routes, readImage, enabled: flaudeEnabled })
