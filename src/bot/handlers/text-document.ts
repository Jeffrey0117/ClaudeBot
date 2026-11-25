/**
 * 文字類檔案（html、程式碼、筆記）也要能丟給 AI 讀。
 * 以前非圖片檔在沒有遠端配對時會被默默丟掉，使用者傳了檔案、AI 卻說沒收到。
 */

export const MAX_TEXT_DOCUMENT_BYTES = 5 * 1024 * 1024

const TEXT_EXTENSIONS = new Set([
  'html', 'htm', 'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'xml', 'yml', 'yaml',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'py', 'sql', 'sh', 'log', 'svg',
])

export function extensionOf(fileName: string | undefined): string | null {
  if (!fileName) return null
  const match = /\.([a-z0-9]+)$/i.exec(fileName)
  return match ? match[1].toLowerCase() : null
}

/** 回傳應存檔的副檔名；不是可讀文字檔就回 null */
export function readableTextExtension(
  fileName: string | undefined,
  mimeType: string | undefined,
  size: number | undefined,
): string | null {
  if (size != null && size > MAX_TEXT_DOCUMENT_BYTES) return null
  const ext = extensionOf(fileName)
  if (ext && TEXT_EXTENSIONS.has(ext)) return ext
  if (mimeType?.startsWith('text/')) return ext ?? 'txt'
  if (mimeType === 'application/json') return 'json'
  return null
}

export function buildTextDocumentPrompt(caption: string, fileName: string, savedPath: string): string {
  const ask = caption.trim() || '請看這個檔案'
  return `${ask}\n\n[使用者傳了檔案「${fileName}」，已存到 ${savedPath}，請用 Read 工具讀取內容]`
}
