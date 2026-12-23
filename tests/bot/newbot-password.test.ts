import { describe, it, expect } from 'vitest'
import { planNewbotPassword } from '../../src/bot/commands/newbot-password.js'

const hash = (pw: string): string => `hashed(${pw})`

// A bot made with /newbot runs under the launcher, which loads the main .env first;
// the new bot's own file only replaces the keys it names. If the main .env has
// LOGIN_PASSWORD_HASH (the setup wizard writes one when you pick a password), the new
// bot inherits it, /login checks the hash first, and a plain LOGIN_PASSWORD in the new
// file was never accepted, although /newbot announced it.
describe('planNewbotPassword', () => {
  it('a password given to /newbot is written as a hash, so it beats an inherited one', () => {
    expect(planNewbotPassword('pw1', { password: '', passwordHash: 'main-hash' }, hash))
      .toEqual({ envLines: ['LOGIN_PASSWORD_HASH=hashed(pw1)'], shown: '`pw1`' })
  })

  it('no password given and the main bot uses a hash: it is the same password as the main bot', () => {
    expect(planNewbotPassword(undefined, { password: '', passwordHash: 'main-hash' }, hash))
      .toEqual({ envLines: [], shown: '和主 bot 相同' })
  })

  it("no password given and the main bot has a plain one: that one", () => {
    expect(planNewbotPassword(undefined, { password: 'old', passwordHash: '' }, hash))
      .toEqual({ envLines: ['LOGIN_PASSWORD_HASH=hashed(old)'], shown: '`old`' })
  })
})
