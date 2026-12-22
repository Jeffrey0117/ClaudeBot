import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * resolveWorktreePath() runs several times per incoming message. Each uncached
 * call starts 2–3 synchronous git processes, so the answer has to be remembered.
 */
const calls = { isGitRepo: 0, ensureWorktree: 0 }
const fake = { isRepo: true, worktree: '', fail: false }

vi.mock('../../src/config/env.js', () => ({
  env: { WORKTREE_BRANCH: 'bot1', WORKTREE_PROJECTS: [], PROJECTS_BASE_DIR: [] },
}))

vi.mock('../../src/git/worktree.js', () => ({
  isGitRepo: () => {
    calls.isGitRepo++
    return fake.isRepo
  },
  ensureWorktree: () => {
    calls.ensureWorktree++
    if (fake.fail) throw new Error('git failed')
    return fake.worktree
  },
}))

const { resolveWorktreePath, invalidateWorktreeCache } = await import('../../src/config/projects.js')

const project = { name: 'demo', path: 'C:/somewhere/demo' }
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wt-cache-'))
  calls.isGitRepo = 0
  calls.ensureWorktree = 0
  fake.isRepo = true
  fake.worktree = dir
  fake.fail = false
  invalidateWorktreeCache()
  vi.useRealTimers()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('resolveWorktreePath cache', () => {
  it('asks git once for repeated lookups of the same project', () => {
    for (let i = 0; i < 5; i++) {
      expect(resolveWorktreePath(project)).toEqual({ name: 'demo', path: dir })
    }
    expect(calls.isGitRepo).toBe(1)
    expect(calls.ensureWorktree).toBe(1)
  })

  it('asks git again when the worktree folder is gone', () => {
    resolveWorktreePath(project)
    rmSync(dir, { recursive: true, force: true })
    resolveWorktreePath(project)
    expect(calls.ensureWorktree).toBe(2)
  })

  it('remembers "not a repository" for a minute, then checks again', () => {
    vi.useFakeTimers()
    fake.isRepo = false
    expect(resolveWorktreePath(project)).toBe(project)
    expect(resolveWorktreePath(project)).toBe(project)
    expect(calls.isGitRepo).toBe(1)

    vi.advanceTimersByTime(61_000)
    fake.isRepo = true
    expect(resolveWorktreePath(project).path).toBe(dir)
    expect(calls.isGitRepo).toBe(2)
  })

  it('does not remember a failure', () => {
    fake.fail = true
    expect(resolveWorktreePath(project)).toBe(project)
    fake.fail = false
    expect(resolveWorktreePath(project).path).toBe(dir)
    expect(calls.ensureWorktree).toBe(2)
  })

  it('keeps projects apart', () => {
    resolveWorktreePath(project)
    resolveWorktreePath({ name: 'other', path: 'C:/somewhere/other' })
    expect(calls.isGitRepo).toBe(2)
  })
})
