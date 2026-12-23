import { describe, it, expect } from 'vitest'
import { buildEnvLines, missingDirs, GEMINI_INSTALL_HINT, type SetupAnswers } from '../src/setup-steps.js'

const base: SetupAnswers = {
  botToken: '123:abc',
  chatIds: '111',
  projectsDir: '/home/me/code',
  passwordHash: '',
  model: 'sonnet',
  plugins: 'dice',
}

describe('buildEnvLines', () => {
  it('no password: whitelisted chats get in, and no unused password is written', () => {
    const lines = buildEnvLines(base)
    expect(lines).toContain('AUTO_AUTH=true')
    expect(lines.some((l) => l.startsWith('LOGIN_PASSWORD'))).toBe(false)
  })

  it('a password is actually required (AUTO_AUTH=false), stored as a hash', () => {
    const lines = buildEnvLines({ ...base, passwordHash: '$2b$10$abcdefghijklmnopqrstuv' })
    expect(lines).toContain('AUTO_AUTH=false')
    expect(lines).toContain('LOGIN_PASSWORD_HASH=$2b$10$abcdefghijklmnopqrstuv')
    expect(lines).not.toContain('AUTO_AUTH=true')
  })

  it('writes every answer', () => {
    const text = buildEnvLines(base).join('\n')
    for (const line of ['BOT_TOKEN=123:abc', 'ALLOWED_CHAT_IDS=111', 'PROJECTS_BASE_DIR=/home/me/code', 'DEFAULT_MODEL=sonnet', 'PLUGINS=dice']) {
      expect(text).toContain(line)
    }
  })
})

describe('missingDirs', () => {
  it('lists only the folders that do not exist', () => {
    const exists = (p: string) => p === '/a'
    expect(missingDirs('/a, /b ,, /c', exists)).toEqual(['/b', '/c'])
    expect(missingDirs('/a', exists)).toEqual([])
  })
})

it('the Gemini hint names the Gemini CLI, not Claude', () => {
  expect(GEMINI_INSTALL_HINT).toContain('@google/gemini-cli')
})
