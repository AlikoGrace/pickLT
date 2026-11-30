import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PEER_LOST_GRACE_MS, createPeerLostGrace } from '../call-state'

// Web parity for the apps' LiveKit reconnect fix (BACKLOG 35, pickltmobile
// 0f34a24): a ParticipantDisconnected is not a hang-up.

function setup() {
  const state = { present: false, reconnecting: false, live: true }
  const onExpire = vi.fn()
  const grace = createPeerLostGrace({
    peerPresent: () => state.present,
    reconnecting: () => state.reconnecting,
    stillLive: () => state.live,
    onExpire,
  })
  return { state, onExpire, grace }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createPeerLostGrace', () => {
  it('is 20 s, like the apps', () => {
    expect(PEER_LOST_GRACE_MS).toBe(20_000)
  })

  it('ends the call only after the grace period', () => {
    const { onExpire, grace } = setup()
    grace.arm()
    vi.advanceTimersByTime(PEER_LOST_GRACE_MS - 1)
    expect(onExpire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onExpire).toHaveBeenCalledTimes(1)
    expect(grace.isArmed()).toBe(false)
  })

  it('a rejoin cancels it', () => {
    const { onExpire, grace } = setup()
    grace.arm()
    vi.advanceTimersByTime(5_000)
    grace.clear()
    vi.advanceTimersByTime(60_000)
    expect(onExpire).not.toHaveBeenCalled()
  })

  it('never hangs up while our own Room reconnects; decides once that settles', () => {
    const { state, onExpire, grace } = setup()
    state.reconnecting = true
    grace.arm()
    vi.advanceTimersByTime(PEER_LOST_GRACE_MS * 3)
    expect(onExpire).not.toHaveBeenCalled()
    expect(grace.isArmed()).toBe(true)
    state.reconnecting = false
    vi.advanceTimersByTime(PEER_LOST_GRACE_MS)
    expect(onExpire).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the peer is back or the call already ended', () => {
    const a = setup()
    a.state.present = true
    a.grace.arm()
    vi.advanceTimersByTime(PEER_LOST_GRACE_MS)
    expect(a.onExpire).not.toHaveBeenCalled()

    const b = setup()
    b.state.live = false
    b.grace.arm()
    vi.advanceTimersByTime(PEER_LOST_GRACE_MS)
    expect(b.onExpire).not.toHaveBeenCalled()
  })
})
