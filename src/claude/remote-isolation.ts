/**
 * CLI flags for a session that must not touch the bot host (a non-admin
 * remote session): only the MCP servers named on the command line are loaded
 * — the owner's own servers (CloudPipe and friends, from ~/.claude.json) are
 * NOT inherited — and the built-in tools that read, write or run things
 * locally are off.
 */
export const REMOTE_DISALLOWED_TOOLS = [
  'Bash', 'PowerShell', 'Write', 'Edit', 'Read', 'Glob', 'Grep', 'NotebookEdit',
  'Agent', 'Task', 'Skill', 'Monitor', 'WebFetch',
] as const

export const REMOTE_ISOLATION_ARGS: readonly string[] = [
  '--strict-mcp-config',
  '--disallowedTools', REMOTE_DISALLOWED_TOOLS.join(','),
]
