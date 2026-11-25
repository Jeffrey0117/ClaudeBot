import type { BotContext } from '../../types/context.js'
import { getUserState } from '../state.js'
import { resolveBackend } from '../../ai/types.js'
import { getAISessionId } from '../../ai/session-store.js'
import { enqueue } from '../../claude/queue.js'
import { downloadImage } from '../../utils/image-downloader.js'
import { getPairing, remoteProjectPath } from '../../remote/pairing-store.js'
import { remoteToolCall } from '../../remote/relay-client.js'
import { addBvFile } from '../vision/bv-file-store.js'
import { saveIgTemplate } from '../commands/ig-post.js'
import { tryHandleVideoDocument } from './ig-media-handler.js'
import { readableTextExtension, buildTextDocumentPrompt } from './text-document.js'

const IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/bmp',
])

const DEFAULT_PROMPT = '請分析這張圖片'

export async function photoHandler(ctx: BotContext): Promise<void> {
  const chatId = ctx.chat?.id
  if (!chatId) return

  const threadId = ctx.message && 'message_thread_id' in ctx.message
    ? ctx.message.message_thread_id
    : undefined

  const message = ctx.message
  if (!message || !('photo' in message) || !message.photo) return

  // Telegram sends multiple sizes, pick the largest (last one)
  const fileId = message.photo[message.photo.length - 1]?.file_id
  if (!fileId) {
    await ctx.reply('Unable to process this image.')
    return
  }

  const caption = message.caption || ''

  // Intercept /ig save <name> — save photo as IG template (no project needed)
  const igSaveMatch = caption.match(/^\/ig\s+save\s+(\S+)/i)
  if (igSaveMatch) {
    await handleIgSave(ctx, fileId, igSaveMatch[1])
    return
  }

  const state = getUserState(chatId)
  const photoPairing = getPairing(chatId, threadId, state.activeMachine)
  const project = state.selectedProject
    ?? (photoPairing?.connected
      ? { name: 'remote', path: remoteProjectPath(photoPairing.label) }
      : null)

  if (!project) {
    await ctx.reply('\u{7528} /projects \u{9078}\u{64C7}\u{5C08}\u{6848}\u{FF0C}\u{6216} /chat \u{9032}\u{5165}\u{901A}\u{7528}\u{5C0D}\u{8A71}\u{6A21}\u{5F0F}\u{3002}')
    return
  }

  const prompt = caption || DEFAULT_PROMPT
  const sessionId = getAISessionId(resolveBackend(state.ai.backend), project.path)

  try {
    const fileLink = await ctx.telegram.getFileLink(fileId)
    const extension = getExtension(fileLink.href)
    const imagePath = await downloadImage(fileLink.href, extension)

    // Store for /bv web agent upload (separate copy — AI queue may clean up its own)
    const bvCopyPath = await downloadImage(fileLink.href, extension)
    addBvFile(chatId, {
      path: bvCopyPath,
      originalName: `photo.${extension}`,
      mimeType: `image/${extension === 'jpg' ? 'jpeg' : extension}`,
      timestamp: Date.now(),
    })

    enqueue({
      chatId,
      prompt,
      project,
      ai: state.ai,
      sessionId,
      imagePaths: [imagePath],
    })

    await ctx.reply('⏳ Image queued...')
  } catch (error) {
    console.error('[photo-handler] Failed to download image:', error)
    await ctx.reply('Failed to download image. Please try again.')
  }
}

export async function documentHandler(ctx: BotContext): Promise<void> {
  const chatId = ctx.chat?.id
  if (!chatId) return

  const message = ctx.message
  if (!message || !('document' in message) || !message.document) return

  const { mime_type: mimeType, file_id: fileId, file_name: fileName } = message.document
  const isImage = mimeType != null && IMAGE_MIME_TYPES.has(mimeType)
  const threadId = message.message_thread_id
  const caption = ('caption' in message ? message.caption : '') || ''

  // Non-image file + active pairing → push to remote
  if (!isImage) {
    const pairing = getPairing(chatId, threadId)

    // Video file with /ig caption (or no pairing) → IG media flow.
    // Paired users sending videos WITHOUT /ig keep the push-to-remote path.
    const isVideo = mimeType?.startsWith('video/') ?? false
    if (isVideo && (/^\/ig\s/i.test(caption) || !pairing?.connected)) {
      await tryHandleVideoDocument(ctx)
      return
    }

    if (pairing?.connected) {
      await pushToRemote(ctx, pairing.code, fileId, fileName ?? 'file', caption)
      return
    }
    // No pairing → text-like files (html, code, notes) go to the AI; other files get a clear reply
    const textExt = readableTextExtension(fileName ?? undefined, mimeType ?? undefined, message.document.file_size)
    if (textExt) {
      await sendTextDocumentToAI(ctx, chatId, threadId, fileId, fileName ?? `file.${textExt}`, textExt, caption)
      return
    }
    await ctx.reply('這種檔案我讀不了。圖片、html、txt、md、程式碼這類文字檔可以直接傳。')
    return
  }

  // Image document → send to AI (original flow)
  const state = getUserState(chatId)
  const docPairing = getPairing(chatId, threadId, state.activeMachine)
  const project = state.selectedProject
    ?? (docPairing?.connected
      ? { name: 'remote', path: remoteProjectPath(docPairing.label) }
      : null)

  if (!project) {
    await ctx.reply('\u{7528} /projects \u{9078}\u{64C7}\u{5C08}\u{6848}\u{FF0C}\u{6216} /chat \u{9032}\u{5165}\u{901A}\u{7528}\u{5C0D}\u{8A71}\u{6A21}\u{5F0F}\u{3002}')
    return
  }
  const prompt = caption || DEFAULT_PROMPT
  const sessionId = getAISessionId(resolveBackend(state.ai.backend), project.path)

  try {
    const fileLink = await ctx.telegram.getFileLink(fileId)
    const extension = getExtensionFromMime(mimeType!)
    const imagePath = await downloadImage(fileLink.href, extension)

    // Store for /bv web agent upload
    const bvCopyPath = await downloadImage(fileLink.href, extension)
    addBvFile(chatId, {
      path: bvCopyPath,
      originalName: fileName ?? `image.${extension}`,
      mimeType: mimeType!,
      timestamp: Date.now(),
    })

    enqueue({
      chatId,
      prompt,
      project,
      ai: state.ai,
      sessionId,
      imagePaths: [imagePath],
    })

    await ctx.reply('⏳ Image queued...')
  } catch (error) {
    console.error('[photo-handler] Failed to download document image:', error)
    await ctx.reply('Failed to download image. Please try again.')
  }
}

async function pushToRemote(
  ctx: BotContext,
  code: string,
  fileId: string,
  fileName: string,
  caption: string,
): Promise<void> {
  const remotePath = caption.trim() || `~/Downloads/${fileName}`

  try {
    const fileLink = await ctx.telegram.getFileLink(fileId)
    const res = await fetch(fileLink.href)
    if (!res.ok) throw new Error(`Telegram download failed: ${res.status}`)
    const arrayBuf = await res.arrayBuffer()
    const base64 = Buffer.from(arrayBuf).toString('base64')

    await remoteToolCall(code, 'remote_push_file', { path: remotePath, base64 })
    await ctx.reply(`✅ 已傳到遠端 \`${remotePath}\``, { parse_mode: 'Markdown' })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await ctx.reply(`❌ 上傳失敗: ${msg}`)
  }
}

function getExtension(url: string): string {
  const pathname = new URL(url).pathname
  const ext = pathname.split('.').pop()?.toLowerCase()
  if (ext && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) {
    return ext
  }
  return 'jpg'
}

function getExtensionFromMime(mimeType: string): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
  }
  return map[mimeType] ?? 'jpg'
}

async function handleIgSave(ctx: BotContext, fileId: string, name: string): Promise<void> {
  try {
    const fileLink = await ctx.telegram.getFileLink(fileId)
    const res = await fetch(fileLink.href)
    if (!res.ok) throw new Error(`下載失敗: ${res.status}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    await saveIgTemplate(name, buffer)
    await ctx.reply(`✅ 已儲存範本: ${name}.png`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await ctx.reply(`❌ 儲存失敗: ${msg}`)
  }
}

async function sendTextDocumentToAI(
  ctx: BotContext,
  chatId: number,
  threadId: number | undefined,
  fileId: string,
  fileName: string,
  extension: string,
  caption: string,
): Promise<void> {
  const state = getUserState(chatId)
  const pairing = getPairing(chatId, threadId, state.activeMachine)
  const project = state.selectedProject
    ?? (pairing?.connected ? { name: 'remote', path: remoteProjectPath(pairing.label) } : null)
  if (!project) {
    await ctx.reply('用 /projects 選擇專案，或 /chat 進入通用對話模式。')
    return
  }

  try {
    const fileLink = await ctx.telegram.getFileLink(fileId)
    const savedPath = await downloadImage(fileLink.href, extension)
    const sessionId = getAISessionId(resolveBackend(state.ai.backend), project.path)
    enqueue({
      chatId,
      prompt: buildTextDocumentPrompt(caption, fileName, savedPath),
      project,
      ai: state.ai,
      sessionId,
      imagePaths: [],
    })
    await ctx.reply(`📄 收到 ${fileName}，交給 AI 讀取中...`)
  } catch (error) {
    console.error('[document-handler] Failed to download text document:', error)
    await ctx.reply('檔案下載失敗，請再傳一次。')
  }
}
