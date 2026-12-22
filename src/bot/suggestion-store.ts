import { createExpiringListStore } from './expiring-list-store.js'

/** What each `suggest:<index>` follow-up button stands for. */
const store = createExpiringListStore()

export const setSuggestions = store.set
export const getSuggestion = store.get
export const clearSuggestions = store.clear
