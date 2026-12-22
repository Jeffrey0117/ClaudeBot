/**
 * Desktop client: a link in a chat message must not move the app window to a
 * remote page, because that page would inherit the preload bridge
 * (`pairConnect` to any relay → commands on this PC).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { externalUrlToOpen, isSamePageNavigation, isTrustedSender } from '../../src/remote/electron/nav-guard.js'

const mainSource = readFileSync(resolve('src/remote/electron/main.ts'), 'utf-8')
const chatHtml = readFileSync(resolve('src/remote/electron/renderer/chat.html'), 'utf-8')

describe('links', () => {
  it('only http and https go to the system browser', () => {
    expect(externalUrlToOpen('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    for (const bad of ['file:///C:/some/program.exe', 'javascript:alert(1)', 'ms-msdt:/id x', 'data:text/html,hi', 'not a url', '']) {
      expect(externalUrlToOpen(bad), bad).toBeNull()
    }
  })

  it('the window only "navigates" within its own page', () => {
    const page = pathToFileURL(resolve('renderer', 'chat.html')).href
    expect(isSamePageNavigation(page, `${page}#top`)).toBe(true)
    expect(isSamePageNavigation(page, 'https://evil.example/x')).toBe(false)
    expect(isSamePageNavigation(page, pathToFileURL(resolve('other.html')).href)).toBe(false)
  })
})

describe('IPC sender', () => {
  const rendererDir = resolve('some', 'app', 'renderer')
  it('is trusted only when it is a file in the bundled renderer folder', () => {
    expect(isTrustedSender(pathToFileURL(resolve(rendererDir, 'chat.html')).href, rendererDir)).toBe(true)
    expect(isTrustedSender('https://evil.example/x', rendererDir)).toBe(false)
    expect(isTrustedSender(pathToFileURL(resolve(rendererDir, '..', 'evil.html')).href, rendererDir)).toBe(false)
    expect(isTrustedSender(pathToFileURL(resolve('some', 'app', 'renderer-evil', 'x.html')).href, rendererDir)).toBe(false)
    expect(isTrustedSender(undefined, rendererDir)).toBe(false)
  })

  it('still trusts its own page when the install path has characters URLs encode differently', () => {
    for (const folder of ['JEFFBL~1', 'my [app]', '我的 程式']) {
      const dir = resolve('C:/Users', folder, 'renderer')
      // As Chromium reports it: `~`, `[` and `]` left raw.
      const raw = 'file:///' + resolve(dir, 'chat.html').replace(/\\/g, '/').replace(/ /g, '%20')
      expect(isTrustedSender(raw, dir), folder).toBe(true)
      expect(isTrustedSender(pathToFileURL(resolve(dir, 'chat.html')).href, dir), folder).toBe(true)
    }
  })
})

describe('main process wiring', () => {
  it('denies new windows, blocks navigation and webviews', () => {
    expect(mainSource).toMatch(/setWindowOpenHandler\(/)
    expect(mainSource).toMatch(/action: 'deny'/)
    expect(mainSource).toMatch(/on\('will-navigate'/)
    expect(mainSource).toMatch(/on\('will-attach-webview'/)
  })

  it('registers every IPC handler through the sender check', () => {
    const raw = mainSource.match(/ipcMain\.handle\(/g) ?? []
    expect(raw).toHaveLength(1) // the one inside handleTrusted itself
    expect((mainSource.match(/handleTrusted\('/g) ?? []).length).toBeGreaterThanOrEqual(19)
    expect(mainSource).toMatch(/isTrustedSender\(senderUrl/)
  })

  it('the chat page cannot submit forms or change its base URL', () => {
    expect(chatHtml).toMatch(/form-action 'none'/)
    expect(chatHtml).toMatch(/base-uri 'none'/)
  })
})
