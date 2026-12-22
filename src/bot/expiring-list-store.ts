const EXPIRY_MS = 10 * 60_000
const SWEEP_INTERVAL_MS = 60_000

interface Entry {
  readonly items: readonly string[]
  readonly timestamp: number
}

export interface ExpiringListStore {
  readonly set: (chatId: number, projectPath: string, items: readonly string[]) => void
  /** The item at `index`, or null when there is none or the list is older than ten minutes. */
  readonly get: (chatId: number, projectPath: string, index: number) => string | null
  readonly clear: (chatId: number, projectPath: string) => void
}

/**
 * A short-lived list per chat and project, kept in memory only. Inline buttons
 * carry just an index; this remembers what each index meant.
 * Each store runs its own sweep, so entries nobody reads again are dropped too.
 */
export function createExpiringListStore(): ExpiringListStore {
  const store = new Map<string, Entry>()
  const key = (chatId: number, projectPath: string): string => `${chatId}:${projectPath}`

  // Periodic cleanup of expired entries
  setInterval(() => {
    const now = Date.now()
    for (const [k, entry] of store) {
      if (now - entry.timestamp > EXPIRY_MS) store.delete(k)
    }
  }, SWEEP_INTERVAL_MS)

  return {
    set: (chatId, projectPath, items) => {
      store.set(key(chatId, projectPath), { items, timestamp: Date.now() })
    },
    get: (chatId, projectPath, index) => {
      const entry = store.get(key(chatId, projectPath))
      if (!entry) return null
      if (Date.now() - entry.timestamp > EXPIRY_MS) {
        store.delete(key(chatId, projectPath))
        return null
      }
      return entry.items[index] ?? null
    },
    clear: (chatId, projectPath) => {
      store.delete(key(chatId, projectPath))
    },
  }
}
