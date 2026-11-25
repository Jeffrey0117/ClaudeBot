import { describe, it, expect } from 'vitest'
import {
  readableTextExtension,
  buildTextDocumentPrompt,
  MAX_TEXT_DOCUMENT_BYTES,
} from '../../src/bot/handlers/text-document.js'

describe('readableTextExtension', () => {
  it('accepts html files sent from ChatGPT downloads', () => {
    expect(readableTextExtension('life-wrapped.html', 'text/html', 30_000)).toBe('html')
  })

  it('accepts code and notes by extension even with a generic mime type', () => {
    expect(readableTextExtension('app.js', 'application/octet-stream', 1000)).toBe('js')
    expect(readableTextExtension('notes.MD', undefined, 10)).toBe('md')
  })

  it('accepts any text/* mime type', () => {
    expect(readableTextExtension('readme', 'text/plain', 10)).toBe('txt')
  })

  it('rejects binaries and oversized files', () => {
    expect(readableTextExtension('movie.mp4', 'video/mp4', 10)).toBeNull()
    expect(readableTextExtension('a.zip', 'application/zip', 10)).toBeNull()
    expect(readableTextExtension('big.html', 'text/html', MAX_TEXT_DOCUMENT_BYTES + 1)).toBeNull()
  })
})

describe('buildTextDocumentPrompt', () => {
  it('uses the caption and points the AI at the saved file', () => {
    const p = buildTextDocumentPrompt('照這個做', 'x.html', 'C:/tmp/abc.html')
    expect(p).toContain('照這個做')
    expect(p).toContain('C:/tmp/abc.html')
  })

  it('falls back to a default request without a caption', () => {
    expect(buildTextDocumentPrompt('  ', 'x.html', '/t/x.html')).toMatch(/^請看這個檔案/)
  })
})
