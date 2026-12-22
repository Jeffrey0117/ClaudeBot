/**
 * @upload directive executor.
 *
 * Routes uploads by file type:
 *   Images (.jpg/.png/.gif/.webp/.svg/.bmp/.ico) → upimg (public CDN)
 *   Everything else → pokkit (self-hosted storage)
 *
 * Format:  @upload(path)
 * Example: @upload(logo.png)   → upimg
 *          @upload(report.pdf)  → pokkit
 *
 * Path is resolved relative to the current project directory.
 * Results are sent as separate Telegram messages; the directive is
 * stripped from the displayed response text.
 */

import { readFileSync } from 'node:fs'
import { resolve, basename, extname } from 'node:path'
import { existsSync } from 'node:fs'
import type { Telegraf } from 'telegraf'
import type { BotContext } from '../types/context.js'
import { env } from '../config/env.js'
import { isHostRestricted } from '../auth/host-access.js'
import { refuseOutboundFile } from './file-guard.js'

// --- Types ---

export interface UploadDirective {
  readonly type: 'upload'
  readonly path: string
  readonly raw: string
}

// --- Pattern ---

const CODE_BLOCK_RE = /```[\s\S]*?```/g
const UPLOAD_PATTERN = /^[ \t]*`?@upload[（(](.+)[)）]`?\s*$/gm

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.ico'])

// --- Parser ---

export function parseUploadDirectives(text: string): readonly UploadDirective[] {
  const clean = text.replace(CODE_BLOCK_RE, '')
  const results: UploadDirective[] = []

  UPLOAD_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = UPLOAD_PATTERN.exec(clean)) !== null) {
    const path = match[1].trim()
    if (path) results.push({ type: 'upload', path, raw: match[0] })
  }

  return results
}

export function stripUploadDirectives(text: string): string {
  return text
    .replace(UPLOAD_PATTERN, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// --- Uploaders ---

/** Upload an image to the configured image host. Self-contained — uses
 *  DUK_API_KEY + DUK_UPLOAD_URL (set in .env), independent of CloudPipe config.
 *  Contract: POST <DUK_UPLOAD_URL>, multipart field `image`, header `x-api-key`;
 *  response { result, extension, shortUrl }. Host is derived from the URL, not
 *  hardcoded. */
export async function uploadToDuk(filePath: string): Promise<string> {
  if (!env.DUK_API_KEY || !env.DUK_UPLOAD_URL) {
    throw new Error('圖片上傳未設定 (需 DUK_API_KEY + DUK_UPLOAD_URL)')
  }
  const origin = new URL(env.DUK_UPLOAD_URL).origin

  const form = new FormData()
  form.append('image', new Blob([readFileSync(filePath)]), basename(filePath))

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 30_000)

  try {
    const res = await fetch(env.DUK_UPLOAD_URL, {
      method: 'POST',
      body: form,
      headers: { 'x-api-key': env.DUK_API_KEY, Referer: `${origin}/` },
      signal: controller.signal,
    })
    clearTimeout(timeout)

    const data = await res.json() as { result?: string; extension?: string; shortUrl?: string; message?: string }
    if (!res.ok) throw new Error(data.message ?? `HTTP ${res.status}`)
    const url = data.shortUrl || (data.result ? `${origin}/${data.result}${data.extension ?? '.png'}` : '')
    if (!url) throw new Error(data.message ?? '回應缺少 result')
    return url
  } catch (err) {
    clearTimeout(timeout)
    throw err
  }
}

// --- Pokkit (direct, NOT via the CloudPipe gateway) ---
// The old `${gateway}/api/pokkit/upload` route never existed (gateway only
// proxies JSON tool calls, not multipart) → every pokkit upload 404'd with
// "Not found". Pokkit is its own server: POST {POKKIT_URL}/upload with
// Bearer POKKIT_API_KEY.

export interface PokkitConfig {
  readonly baseUrl: string
  readonly apiKey: string
}

export function loadPokkitConfig(): PokkitConfig | null {
  const apiKey = process.env.POKKIT_API_KEY
  if (!apiKey) return null
  return {
    baseUrl: (process.env.POKKIT_URL ?? 'http://localhost:4009').replace(/\/$/, ''),
    apiKey,
  }
}

export interface PokkitUploadOptions {
  /** Auto-expiry on pokkit: '1h' | '1d' | '7d' | '30d' | 'forever' */
  readonly expiresIn?: string
}

/** Upload a file to pokkit; returns the public directUrl. */
export async function uploadToPokkit(
  filePath: string,
  options: PokkitUploadOptions = {},
): Promise<string> {
  const config = loadPokkitConfig()
  if (!config) {
    throw new Error('POKKIT_API_KEY 未設定（.env 加 POKKIT_API_KEY、選配 POKKIT_URL）')
  }

  const form = new FormData()
  form.append('file', new Blob([readFileSync(filePath)]), basename(filePath))
  if (options.expiresIn) form.append('expiresIn', options.expiresIn)

  const controller = new AbortController()
  // 120s — pokkit also carries large videos (IG remote route), not just docs
  const timeout = setTimeout(() => controller.abort(), 120_000)

  try {
    const res = await fetch(`${config.baseUrl}/upload`, {
      method: 'POST',
      body: form,
      headers: { authorization: `Bearer ${config.apiKey}` },
      signal: controller.signal,
    })
    clearTimeout(timeout)

    const data = await res.json() as { url?: string; directUrl?: string; error?: string }
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
    const url = data.directUrl || data.url
    if (!url) throw new Error('No URL in response')
    return url
  } catch (err) {
    clearTimeout(timeout)
    throw err
  }
}

// --- Executor ---

export async function executeUploadDirectives(
  directives: readonly UploadDirective[],
  chatId: number,
  telegram: Telegraf<BotContext>['telegram'],
  projectPath: string,
): Promise<void> {
  // Remote-only accounts and desktop clients never get files off the bot host.
  if (isHostRestricted(chatId)) return

  for (const d of directives) {
    try {
      const filePath = resolve(projectPath, d.path)

      // Must stay inside the project (a bare prefix test let the sibling
      // `Project--bot1/.env` through) and must not be a credentials file:
      // the upload ends up at a public URL.
      const refusal = refuseOutboundFile(projectPath, d.path)
      if (refusal) {
        telegram.sendMessage(chatId, `⚠️ @upload 失敗: ${refusal}`).catch(() => {})
        continue
      }

      if (!existsSync(filePath)) {
        telegram.sendMessage(chatId, `⚠️ @upload 失敗: 檔案不存在 \`${d.path}\``, { parse_mode: 'Markdown' }).catch(() => {})
        continue
      }

      const ext = extname(filePath).toLowerCase()
      const isImage = IMAGE_EXTS.has(ext)

      // Images → duk.tw (self-contained). Other files → pokkit (direct).
      let url: string
      let target: string
      if (isImage) {
        url = await uploadToDuk(filePath)
        target = '圖床'
      } else {
        url = await uploadToPokkit(filePath)
        target = 'pokkit'
      }

      await telegram.sendMessage(chatId, `📤 已上傳 (${target}): ${url}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[upload] @upload(${d.path}) failed:`, msg)
      telegram.sendMessage(chatId, `⚠️ @upload 失敗: ${msg}`).catch(() => {})
    }
  }
}
