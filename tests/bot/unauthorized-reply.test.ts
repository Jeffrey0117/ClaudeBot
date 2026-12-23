import { describe, it, expect } from 'vitest'
import { unauthorizedReply } from '../../src/bot/middleware/unauthorized-reply.js'

describe('unauthorizedReply', () => {
  it('tells a private chat its own ID and where it goes', () => {
    const text = unauthorizedReply(123456789, 'private')
    expect(text).toContain('123456789')
    expect(text).toContain('ALLOWED_CHAT_IDS')
    expect(text).toContain('restart')
  })

  it('does not offer a group its (negative, unusable) ID', () => {
    const text = unauthorizedReply(-1001234567890, 'supergroup')
    expect(text).not.toContain('1001234567890')
    expect(text).toContain('private chats')
  })

  it('treats an unknown chat type like a group', () => {
    expect(unauthorizedReply(42, undefined)).not.toContain('42')
  })
})
