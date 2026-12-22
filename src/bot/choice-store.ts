import { createExpiringListStore } from './expiring-list-store.js'

/** What each `choice:<index>` button under the last answer stands for. */
const store = createExpiringListStore()

export const setChoices = store.set
export const getChoice = store.get
export const clearChoices = store.clear
