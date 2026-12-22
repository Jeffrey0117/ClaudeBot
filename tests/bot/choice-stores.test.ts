/**
 * The buttons under an answer carry only an index; these stores remember what
 * each index meant, per chat and project, for ten minutes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setChoices, getChoice, clearChoices } from '../../src/bot/choice-store.js'
import { setSuggestions, getSuggestion, clearSuggestions } from '../../src/bot/suggestion-store.js'

const TEN_MINUTES = 10 * 60_000

const stores = [
  { name: 'choice-store', set: setChoices, get: getChoice, clear: clearChoices },
  { name: 'suggestion-store', set: setSuggestions, get: getSuggestion, clear: clearSuggestions },
] as const

describe.each(stores)('$name', ({ set, get, clear }) => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  it('returns the item at an index, and null outside the list', () => {
    set(1, 'C:/p', ['a', 'b'])
    expect(get(1, 'C:/p', 0)).toBe('a')
    expect(get(1, 'C:/p', 1)).toBe('b')
    expect(get(1, 'C:/p', 2)).toBeNull()
    expect(get(1, 'C:/p', -1)).toBeNull()
  })

  it('returns null when nothing was stored', () => {
    expect(get(99, 'C:/nothing', 0)).toBeNull()
  })

  it('keeps chats and projects apart', () => {
    set(2, 'C:/p', ['mine'])
    set(3, 'C:/p', ['other chat'])
    set(2, 'C:/q', ['other project'])
    expect(get(2, 'C:/p', 0)).toBe('mine')
    expect(get(3, 'C:/p', 0)).toBe('other chat')
    expect(get(2, 'C:/q', 0)).toBe('other project')
  })

  it('replaces the list on a second set', () => {
    set(4, 'C:/p', ['old', 'older'])
    set(4, 'C:/p', ['new'])
    expect(get(4, 'C:/p', 0)).toBe('new')
    expect(get(4, 'C:/p', 1)).toBeNull()
  })

  it('still answers at exactly ten minutes, and forgets just after', () => {
    set(5, 'C:/p', ['a'])
    vi.advanceTimersByTime(TEN_MINUTES)
    expect(get(5, 'C:/p', 0)).toBe('a')
    vi.advanceTimersByTime(1)
    expect(get(5, 'C:/p', 0)).toBeNull()
  })

  it('counts the ten minutes from the latest set', () => {
    set(6, 'C:/p', ['a'])
    vi.advanceTimersByTime(TEN_MINUTES - 1)
    set(6, 'C:/p', ['b'])
    vi.advanceTimersByTime(TEN_MINUTES)
    expect(get(6, 'C:/p', 0)).toBe('b')
  })

  it('forgets on clear, for that chat and project only', () => {
    set(7, 'C:/p', ['a'])
    set(7, 'C:/q', ['b'])
    clear(7, 'C:/p')
    expect(get(7, 'C:/p', 0)).toBeNull()
    expect(get(7, 'C:/q', 0)).toBe('b')
  })
})

describe('choice-store and suggestion-store', () => {
  it('do not share their lists', () => {
    setChoices(8, 'C:/p', ['a choice'])
    expect(getSuggestion(8, 'C:/p', 0)).toBeNull()
    setSuggestions(8, 'C:/p', ['a suggestion'])
    expect(getChoice(8, 'C:/p', 0)).toBe('a choice')
    expect(getSuggestion(8, 'C:/p', 0)).toBe('a suggestion')
  })
})
