import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
import {
  buildEnvLines,
  missingDirs,
  normalizeProjectsDirs,
  parseChatIds,
  GEMINI_INSTALL_HINT,
  type SetupAnswers,
} from '../src/setup-steps.js'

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

describe('parseChatIds', () => {
  it('cleans up a comma list', () => {
    expect(parseChatIds('111')).toBe('111')
    expect(parseChatIds(' 111 , 222 ')).toBe('111,222')
  })

  // Anything here would pass the wizard, then fail the env check at start: exit 1, crash loop.
  it('refuses what the bot itself would refuse at start', () => {
    for (const bad of ['', '123,', ',123', '0', '111 222', '-5', 'abc']) {
      expect(parseChatIds(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('normalizeProjectsDirs', () => {
  // Without this, "~/code" became a folder literally named "~" inside the ClaudeBot folder.
  it('expands ~ to the home folder', () => {
    expect(normalizeProjectsDirs('~/code', '/home/me')).toBe(resolve('/home/me', 'code'))
    expect(normalizeProjectsDirs('~\\code', '/home/me')).toBe(resolve('/home/me', 'code'))
    expect(normalizeProjectsDirs('~', '/home/me')).toBe(resolve('/home/me'))
  })

  it('makes each folder of a list absolute and drops empty parts', () => {
    expect(normalizeProjectsDirs('~/a, /srv/b ,', '/home/me')).toBe([resolve('/home/me', 'a'), resolve('/srv/b')].join(','))
  })
})

it('the Gemini hint names the Gemini CLI, not Claude', () => {
  expect(GEMINI_INSTALL_HINT).toContain('@google/gemini-cli')
})
