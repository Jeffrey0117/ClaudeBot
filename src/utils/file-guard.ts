/**
 * What the AI's file directives (@file, @upload) may hand out.
 *
 * A reply can be steered by a web page or a pasted document, and @upload
 * publishes at a public URL — so "inside the project" is not enough: the
 * project's own secrets stay put as well.
 */

import { basename, isAbsolute, relative, resolve } from 'node:path'
import { realpathSync } from 'node:fs'

/** True when `target` is strictly inside `root` (not the root itself, not a sibling like `root--bot1`). */
export function isInsideDir(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Same, after following symlinks/junctions when the file exists. */
export function isReallyInsideDir(root: string, target: string): boolean {
  if (!isInsideDir(root, target)) return false
  try {
    return isInsideDir(realpathSync(root), realpathSync(target))
  } catch (err) {
    // Not on disk yet: the caller's existence check answers. Anything else
    // (no access, a link loop) is not a yes.
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

const SECRET_NAMES = /^(\.env(\..*)?|\.npmrc|\.netrc|\.sessions\.json|\.pairings\.json|pairings\.json|licenses\.json|virtual-chats\.json|credentials\.json|cookies\.json|door\.token|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|pfx|p12|kdbx))$/i
const SECRET_DIRS = new Set(['.git', '.ssh', '.codesign', '.aws', '.gnupg'])

/** True for files that hold credentials, wherever they sit. `.env.example` is not one. */
export function isSensitiveFile(filePath: string): boolean {
  // `.env::$DATA`, `notes.txt:hidden` — a colon after the drive letter names
  // a stream of the same file and slips past any check on the name.
  if (filePath.replace(/^[A-Za-z]:/, '').includes(':')) return true
  // Windows opens `.env.` and `.env ` as `.env`.
  const name = basename(filePath).replace(/[. ]+$/, '')
  if (/^\.env\.(example|sample|template)$/i.test(name)) return false
  if (SECRET_NAMES.test(name)) return true
  return filePath.split(/[\\/]+/).some((part) => SECRET_DIRS.has(part.toLowerCase()))
}

/** Why a directive may not hand this file out, or null when it may. */
export function refuseOutboundFile(projectPath: string, requestedPath: string): string | null {
  const filePath = resolve(projectPath, requestedPath)
  if (!isReallyInsideDir(projectPath, filePath)) return '路徑不在專案目錄內'
  if (isSensitiveFile(filePath)) return '這個檔案含有金鑰或登入資料，不能送出'
  // The file it really is, too: `notes.txt` may be a link to `.env`.
  if (isSensitiveFile(realPathOrSelf(filePath))) return '這個檔案含有金鑰或登入資料，不能送出'
  return null
}

/** The path with links followed; the path itself when it is not on disk. */
export function realPathOrSelf(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return filePath
  }
}
