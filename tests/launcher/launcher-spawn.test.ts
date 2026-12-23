import { describe, it, expect } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { attemptSpawn, planSpawnRetry, SPAWN_RETRY_MAX, SPAWN_RETRY_MS } from '../../src/launcher-spawn.js'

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
