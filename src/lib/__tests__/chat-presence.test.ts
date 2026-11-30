import { describe, expect, it } from 'vitest'

import { asChatPresence, chatPresence, CHAT_PRESENCE_POLL_MS } from '../chat-presence'

// BACKLOG 19: the chat header shows the mover's real state, never a fixed "Online".
const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

describe('chatPresence', () => {
  it('profile not loaded: nothing shown', () => {
    expect(chatPresence(null, NOW)).toBe('unknown')
    expect(chatPresence(undefined, NOW)).toBe('unknown')
  })
  it('online flag without a stamp', () => {
    expect(chatPresence({ isOnline: true, locationUpdatedAt: null }, NOW)).toBe('online')
    expect(chatPresence({ isOnline: false, locationUpdatedAt: null }, NOW)).toBe('offline')
    expect(chatPresence({}, NOW)).toBe('offline')
  })
  it('a fresh stamp means online (sharing on a job), a stale one offline (ghost)', () => {
    expect(chatPresence({ isOnline: false, locationUpdatedAt: ago(30_000) }, NOW)).toBe('online')
    expect(chatPresence({ isOnline: true, locationUpdatedAt: ago(3 * 60_000) }, NOW)).toBe('online')
    expect(chatPresence({ isOnline: true, locationUpdatedAt: ago(4 * 60_000) }, NOW)).toBe('offline')
  })
  it('API values are read back strictly; refreshed every minute', () => {
    expect(asChatPresence('online')).toBe('online')
    expect(asChatPresence('offline')).toBe('offline')
    expect(asChatPresence('Online')).toBe('unknown')
    expect(asChatPresence(undefined)).toBe('unknown')
    expect(CHAT_PRESENCE_POLL_MS).toBe(60_000)
  })
})
