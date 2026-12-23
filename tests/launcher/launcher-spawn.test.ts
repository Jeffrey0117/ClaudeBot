import { describe, it, expect, vi, afterEach } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import {
  attemptSpawn,
  createRetryTimers,
  planSpawnRetry,
  SPAWN_RETRY_MAX,
  SPAWN_RETRY_MS,
} from '../../src/launcher-spawn.js'

describe('attemptSpawn', () => {
  it('a spawn that throws synchronously (spawn UNKNOWN) comes back as a value', () => {
    const throwing = (): ChildProcess => {
      throw Object.assign(new Error('spawn UNKNOWN'), { errno: -4094, code: 'UNKNOWN', syscall: 'spawn' })
    }
    expect(() => attemptSpawn(throwing)).not.toThrow()
    expect(attemptSpawn(throwing)).toEqual({ ok: false, error: 'spawn UNKNOWN' })
  })

  it('passes a started child through', () => {
    const child = { pid: 123 } as unknown as ChildProcess
    expect(attemptSpawn(() => child)).toEqual({ ok: true, child })
  })
})

describe('planSpawnRetry', () => {
  it('retries, telling the admin once on the first failure', () => {
    expect(planSpawnRetry(1)).toEqual({ retryInMs: SPAWN_RETRY_MS, notify: 'first' })
    expect(planSpawnRetry(2)).toEqual({ retryInMs: SPAWN_RETRY_MS, notify: null })
  })

  it('gives up after the limit and says so', () => {
    expect(planSpawnRetry(SPAWN_RETRY_MAX)).toEqual({ retryInMs: null, notify: 'giving-up' })
  })
})

// A retry timer that outlives a start made some other way (the .restart-all revive,
// a wake-up) would start a second copy of the same bot: same token, 409 conflicts.
describe('createRetryTimers', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps one pending retry per bot: scheduling again replaces it', () => {
    vi.useFakeTimers()
    const timers = createRetryTimers()
    const run = vi.fn()
    timers.schedule('.env.bot2', SPAWN_RETRY_MS, run)
    timers.schedule('.env.bot2', SPAWN_RETRY_MS, run)
    vi.advanceTimersByTime(SPAWN_RETRY_MS)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a start that worked cancels the pending retry', () => {
    vi.useFakeTimers()
    const timers = createRetryTimers()
    const run = vi.fn()
    timers.schedule('.env', SPAWN_RETRY_MS, run)
    timers.cancel('.env')
    vi.advanceTimersByTime(SPAWN_RETRY_MS)
    expect(run).not.toHaveBeenCalled()
  })

  it('each bot keeps its own retry', () => {
    vi.useFakeTimers()
    const timers = createRetryTimers()
    const main = vi.fn()
    const bot2 = vi.fn()
    timers.schedule('.env', SPAWN_RETRY_MS, main)
    timers.schedule('.env.bot2', SPAWN_RETRY_MS, bot2)
    timers.cancel('.env')
    vi.advanceTimersByTime(SPAWN_RETRY_MS)
    expect(main).not.toHaveBeenCalled()
    expect(bot2).toHaveBeenCalledTimes(1)
  })
})
