/**
 * Starting a bot process without letting a failed start take the launcher down.
 *
 * 2026-12-23 10:53: the watchdog stopped the main bot (its heartbeat had stalled
 * for 81s), and the respawn two seconds later threw `spawn UNKNOWN`
 * (errno -4094) synchronously from child_process.spawn. It was thrown inside a
 * timer, nothing caught it, the launcher exited, and all five bots stayed down
 * until someone noticed. child.on('error') only sees failures reported after
 * spawn() returns; this one never returned.
 */
import type { ChildProcess } from 'node:child_process'

export type SpawnAttempt =
  | { readonly ok: true; readonly child: ChildProcess }
  | { readonly ok: false; readonly error: string }

/** Run a spawn; a synchronous throw comes back as a value instead of escaping. */
export function attemptSpawn(spawnFn: () => ChildProcess): SpawnAttempt {
  try {
    return { ok: true, child: spawnFn() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export const SPAWN_RETRY_MS = 15_000
export const SPAWN_RETRY_MAX = 20

export interface SpawnRetryPlan {
  /** null = stop trying */
  readonly retryInMs: number | null
  /** tell the admin on the first failure and when giving up, not on every try */
  readonly notify: 'first' | 'giving-up' | null
}

/** After `failures` failed starts in a row (1 = the first), what next. */
export function planSpawnRetry(failures: number): SpawnRetryPlan {
  if (failures >= SPAWN_RETRY_MAX) return { retryInMs: null, notify: 'giving-up' }
  return { retryInMs: SPAWN_RETRY_MS, notify: failures === 1 ? 'first' : null }
}
