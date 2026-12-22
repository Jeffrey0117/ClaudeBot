/**
 * Packages that run inside the bot and had a known vulnerability (npm audit,
 * 2026-12-23). The lockfile must stay at or above the first fixed version.
 *   ws                 <= 8.22.2  memory exhaustion via automatic pong replies (the relay is public)
 *   cross-spawn        <= 7.1.0   command injection on Windows
 *   hono               <= 4.13.24 middleware bypass (used by the MCP SDK)
 *   @hono/node-server  <= 2.1.5   path check bypass / crash on socket reset
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

interface Lock { readonly packages: Record<string, { readonly version?: string }> }

const lock = JSON.parse(readFileSync(resolve('package-lock.json'), 'utf-8')) as Lock

function parts(version: string): number[] {
  return version.split('-')[0].split('.').map((n) => parseInt(n, 10))
}

function atLeast(version: string, minimum: string): boolean {
  const a = parts(version)
  const b = parts(minimum)
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return true
}

/** Every installed copy of a package (top level and nested). */
function installedVersions(name: string): string[] {
  return Object.entries(lock.packages)
    .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
    .map(([, entry]) => entry.version ?? '0.0.0')
}

describe('packages with a known vulnerability stay patched', () => {
  it.each([
    ['ws', '8.22.3'],
    ['cross-spawn', '7.1.1'],
    ['hono', '4.13.25'],
    ['@hono/node-server', '2.1.6'],
  ])('%s is at least %s everywhere it is installed', (name, minimum) => {
    const versions = installedVersions(name)
    expect(versions.length).toBeGreaterThan(0)
    for (const v of versions) expect(atLeast(v, minimum), `${name}@${v}`).toBe(true)
  })
})
