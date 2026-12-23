import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dashboardNotBuiltPage, DASHBOARD_BUILD_COMMAND } from '../../src/dashboard/not-built-page.js'

describe('dashboard page before it is built', () => {
  it('names the command that builds it', () => {
    expect(dashboardNotBuiltPage()).toContain(DASHBOARD_BUILD_COMMAND)
  })

  it('that command exists in package.json and builds the web app', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as { scripts: Record<string, string> }
    const script = pkg.scripts[DASHBOARD_BUILD_COMMAND.replace('npm run ', '')]
    expect(script).toBeDefined()
    expect(script).toContain('src/dashboard/web')
    expect(script).toContain('run build')
  })

  // `npm --prefix src/dashboard/web install`, run from the repo root, makes npm 10 add the
  // root package to the web app as a `file:../../..` link: package.json and the lock change
  // and node_modules gets a link back to the whole repo. Installing from inside the folder doesn't.
  it('installs from inside the web folder, not with --prefix', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as { scripts: Record<string, string> }
    const script = pkg.scripts[DASHBOARD_BUILD_COMMAND.replace('npm run ', '')]
    expect(script).not.toContain('--prefix')
  })
})
