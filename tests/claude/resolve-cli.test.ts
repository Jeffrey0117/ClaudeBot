/**
 * How the bot finds the Claude CLI to spawn. On Windows `claude` is a .cmd
 * shim that cannot be spawned with shell: false, so the real entry behind it is
 * looked up: cli.js (claude-code 1.x, run with node) or bin/claude.exe (2.x).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import path from 'node:path'

const st = vi.hoisted(() => ({
  where: '' as string | Error,
  existing: new Set<string>(),
  whereCalls: [] as string[],
}))

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execSync: (command: string) => {
    st.whereCalls.push(command)
    if (st.where instanceof Error) throw st.where
    return st.where
  },
}))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const existsSync = (p: string): boolean => st.existing.has(p)
  return { ...real, existsSync, default: { ...real, existsSync } }
})

const { resolveClaudeCli } = await import('../../src/claude/resolve-cli.js')

// Built with this machine's own path rules: faking process.platform does not
// change how node:path splits a path, so a literal C:\ path fails off Windows.
const NPM_DIR = path.resolve('fake-npm-prefix')
const CLAUDE_CMD = path.join(NPM_DIR, 'claude.cmd')
const CC_DIR = path.join(NPM_DIR, 'node_modules', '@anthropic-ai', 'claude-code')
const CLI_JS = path.join(CC_DIR, 'cli.js')
const BIN_EXE = path.join(CC_DIR, 'bin', 'claude.exe')

const realPlatform = process.platform
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

describe('resolveClaudeCli', () => {
  beforeEach(() => {
    st.where = `${CLAUDE_CMD}\r\n`
    st.existing = new Set()
    st.whereCalls = []
    setPlatform('win32')
  })
  afterEach(() => { setPlatform(realPlatform) })

  it('uses plain `claude` off Windows, without looking anything up', () => {
    setPlatform('linux')
    st.existing = new Set([CLI_JS, BIN_EXE])
    expect(resolveClaudeCli()).toEqual({ cmd: 'claude', prefix: [] })
    expect(st.whereCalls).toEqual([])
  })

  it('runs cli.js with this node when the install has one', () => {
    st.existing = new Set([CLI_JS])
    expect(resolveClaudeCli()).toEqual({ cmd: process.execPath, prefix: [CLI_JS] })
    expect(st.whereCalls).toEqual(['where claude.cmd'])
  })

  it('prefers cli.js when both entries exist', () => {
    st.existing = new Set([CLI_JS, BIN_EXE])
    expect(resolveClaudeCli()).toEqual({ cmd: process.execPath, prefix: [CLI_JS] })
  })

  it('uses the native claude.exe when there is no cli.js', () => {
    st.existing = new Set([BIN_EXE])
    expect(resolveClaudeCli()).toEqual({ cmd: BIN_EXE, prefix: [] })
  })

  it('falls back to `claude` when the install has neither entry', () => {
    expect(resolveClaudeCli()).toEqual({ cmd: 'claude', prefix: [] })
  })

  it('falls back to `claude` when claude.cmd is not on PATH', () => {
    st.where = new Error('INFO: Could not find files for the given pattern(s).')
    st.existing = new Set([CLI_JS, BIN_EXE])
    expect(resolveClaudeCli()).toEqual({ cmd: 'claude', prefix: [] })
  })

  it('takes the first match when claude.cmd is on PATH twice', () => {
    st.where = `${CLAUDE_CMD}\r\n${path.join(path.resolve('other-prefix'), 'claude.cmd')}\r\n`
    st.existing = new Set([BIN_EXE])
    expect(resolveClaudeCli()).toEqual({ cmd: BIN_EXE, prefix: [] })
  })
})
