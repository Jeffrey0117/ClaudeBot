import { describe, it, expect, vi } from 'vitest'

/**
 * Every bot process imports every plugin folder at start (enabled or not).
 * playwright (~450 ms, ~50 MB) and the MCP SDK (~160 ms, ~20 MB) must therefore
 * not be pulled in by importing a plugin — only by using it.
 *
 * A vi.mock factory runs the first time the module is really imported, so a
 * flag set inside it tells whether loading the plugin reached for the package.
 */
const loaded = { playwright: false, mcpClient: false, mcpStdio: false }

vi.mock('playwright', () => {
  loaded.playwright = true
  return { chromium: { launch: async () => ({}) } }
})
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => {
  loaded.mcpClient = true
  return { Client: class {} }
})
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => {
  loaded.mcpStdio = true
  return { StdioClientTransport: class {} }
})

describe('plugins do not load heavy packages until they are used', () => {
  it('screenshot plugin: no playwright at import', async () => {
    await import('../../src/plugins/screenshot/index.js')
    expect(loaded.playwright).toBe(false)
  })

  it('browse plugin: no playwright at import, loaded on first page', async () => {
    const { createPlaywrightBackend } = await import('../../src/plugins/browse/playwright-backend.js')
    await import('../../src/plugins/browse/index.js')
    expect(loaded.playwright).toBe(false)

    const backend = createPlaywrightBackend()
    // The fake browser has no newPage(), so this fails right after the launch —
    // which is enough to show the package is fetched at this point.
    await backend.navigate('https://example.com').catch(() => {})
    expect(loaded.playwright).toBe(true)
  })

  it('mcp plugin: no SDK at import', async () => {
    await import('../../src/plugins/mcp/index.js')
    expect(loaded.mcpClient).toBe(false)
    expect(loaded.mcpStdio).toBe(false)
  })
})
