import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export interface ClaudeCli {
  /** The executable to spawn. */
  readonly cmd: string
  /** Arguments that must come before the CLI's own. */
  readonly prefix: readonly string[]
}

/**
 * Find the Claude CLI to spawn with `shell: false`.
 *
 * On Windows `claude` is a .cmd shim, so the real entry behind it is used.
 * Depends on nothing but node, so standalone scripts can import it without
 * loading the bot's env.
 */
export function resolveClaudeCli(): ClaudeCli {
  if (process.platform !== 'win32') {
    return { cmd: 'claude', prefix: [] }
  }
  try {
    const cmdPath = execSync('where claude.cmd', { encoding: 'utf-8', windowsHide: true }).trim().split('\n')[0].trim()
    const dir = path.dirname(cmdPath)
    const ccDir = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code')
    // claude-code <= 1.x shipped cli.js (run via node); 2.x ships a native bin/claude.exe
    const cliJs = path.join(ccDir, 'cli.js')
    if (existsSync(cliJs)) {
      return { cmd: process.execPath, prefix: [cliJs] }
    }
    const binExe = path.join(ccDir, 'bin', 'claude.exe')
    if (existsSync(binExe)) {
      return { cmd: binExe, prefix: [] }
    }
    return { cmd: 'claude', prefix: [] }
  } catch {
    return { cmd: 'claude', prefix: [] }
  }
}
