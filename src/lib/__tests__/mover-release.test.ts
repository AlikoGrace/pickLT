import { describe, expect, it } from 'vitest'

import {
  RELEASABLE_STATUSES,
  WITHDRAWABLE_STATUSES,
  canDropMove,
  canWithdrawMove,
  queuedBehindUpdates,
} from '@/lib/mover-release'

/**
 * BACKLOG item 5: the web mover's drop / withdraw gates match the mover app
 * (`pickltmover/lib/move-requests.ts`) and the functions behind it.
 */

describe('status sets', () => {
  it('drop stops at arrival, exactly as cancelmove MOVER_CANCELLABLE_STATUSES', () => {
    expect([...RELEASABLE_STATUSES].sort()).toEqual(['mover_accepted', 'mover_assigned', 'mover_en_route'])
  })
  it('withdraw matches withdrawscheduledmove', () => {
    expect([...WITHDRAWABLE_STATUSES].sort()).toEqual(
      ['booked', 'draft', 'mover_accepted', 'mover_assigned', 'paid', 'pending_payment'].sort()
    )
  })
})

describe('canDropMove', () => {
  const base = { status: 'mover_accepted', moverProfileId: 'mp_1', moveCategory: 'instant' }
  it('offers the assigned mover an accepted or en-route instant move', () => {
    expect(canDropMove(base, 'mp_1')).toBe(true)
    expect(canDropMove({ ...base, status: 'mover_en_route' }, 'mp_1')).toBe(true)
    expect(canDropMove({ ...base, moverProfileId: { $id: 'mp_1' } }, 'mp_1')).toBe(true)
  })
  it('not from arrival on', () => {
    for (const status of ['mover_arrived', 'loading', 'in_transit', 'awaiting_payment', 'completed', 'booked']) {
      expect(canDropMove({ ...base, status }, 'mp_1')).toBe(false)
    }
  })
  it('not another mover, nor nobody', () => {
    expect(canDropMove(base, 'mp_2')).toBe(false)
    expect(canDropMove(base, null)).toBe(false)
    expect(canDropMove({ ...base, moverProfileId: null }, 'mp_1')).toBe(false)
  })
  it('scheduled moves withdraw instead; an uncategorised row may drop, like the app', () => {
    expect(canDropMove({ ...base, moveCategory: 'scheduled' }, 'mp_1')).toBe(false)
    expect(canDropMove({ ...base, moveCategory: null }, 'mp_1')).toBe(true)
  })
})

describe('canWithdrawMove', () => {
  const base = { status: 'mover_accepted', moverProfileId: 'mp_1', moveCategory: 'scheduled' }
  it('scheduled only, assigned mover only, before the route starts', () => {
    expect(canWithdrawMove(base, 'mp_1')).toBe(true)
    expect(canWithdrawMove({ ...base, moveCategory: 'instant' }, 'mp_1')).toBe(false)
    expect(canWithdrawMove(base, 'mp_2')).toBe(false)
    expect(canWithdrawMove({ ...base, status: 'mover_en_route' }, 'mp_1')).toBe(false)
  })
})

describe('queuedBehindUpdates', () => {
  it('releases a queued move once the underway job is gone', () => {
    const held = [
      { $id: 'ended', status: 'mover_en_route' },
      { $id: 'queued', status: 'mover_accepted', moverQueuedBehind: true },
    ]
    expect(queuedBehindUpdates(held, 'ended')).toEqual([{ id: 'queued', moverQueuedBehind: false }])
  })
  it('keeps a move queued while another job is still underway, and writes nothing already right', () => {
    const held = [
      { $id: 'ended', status: 'mover_en_route' },
      { $id: 'other', status: 'loading' },
      { $id: 'queued', status: 'mover_accepted', moverQueuedBehind: true },
    ]
    expect(queuedBehindUpdates(held, 'ended')).toEqual([])
  })
})
