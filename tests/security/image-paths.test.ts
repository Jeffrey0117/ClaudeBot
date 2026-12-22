/**
 * Image paths named in an AI reply are checked on disk and sent to the chat.
 * A URL used to come back as `//host/share/a.png`, which Windows opens as the
 * network share \\host\share — an outbound SMB login attempt to that host.
 */
import { describe, it, expect } from 'vitest'
import { detectImagePaths } from '../../src/utils/image-detector.js'

describe('image paths that must never be touched', () => {
  it('does not turn an image URL into a network-share path', () => {
    expect(detectImagePaths('see https://evil.example/share/a.png for details')).toEqual([])
    expect(detectImagePaths('![x](http://evil.example/a.jpg)')).toEqual([])
  })

  it('ignores network-share paths written out directly', () => {
    expect(detectImagePaths('open //evil.example/share/a.png now')).toEqual([])
  })

  it('still finds a local image after a URL that ends at Chinese punctuation', () => {
    expect(detectImagePaths('見https://a.com/b，圖在C:\\foo\\a.png')).toEqual(['C:\\foo\\a.png'])
  })

  it('still finds a local image next to a URL', () => {
    expect(detectImagePaths('saved C:\\tmp\\shot.png (from https://example.com/a.png)')).toEqual(['C:\\tmp\\shot.png'])
  })
})
