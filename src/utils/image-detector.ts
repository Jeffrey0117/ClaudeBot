const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp']

const EXTENSIONS_PATTERN = IMAGE_EXTENSIONS.join('|')

// Match absolute paths: C:\...\file.png or /home/.../file.png
const PATH_REGEX = new RegExp(
  `(?:[A-Za-z]:\\\\[^\\s"'<>|*?]+|/[^\\s"'<>|*?]+)\\.(?:${EXTENSIONS_PATTERN})`,
  'gi'
)

/** `//host/share/..` or `\\\\host\\share\\..` — never touched: opening one reaches out to that host. */
export function isNetworkPath(p: string): boolean {
  return /^[\\/]{2}/.test(p)
}

export function detectImagePaths(text: string): readonly string[] {
  // URLs first: `https://host/share/a.png` otherwise matches as `//host/share/a.png`,
  // which Windows reads as the network share \\host\share — checking whether
  // it exists makes this PC connect (and offer its login) to that host.
  const withoutUrls = text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s\u3000-\u303F\uFF00-\uFFEF]+/gi, ' ')
  const matches = withoutUrls.match(PATH_REGEX)
  if (!matches) return []
  return [...new Set(matches)].filter((p) => !isNetworkPath(p))
}
