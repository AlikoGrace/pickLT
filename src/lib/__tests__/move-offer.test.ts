import { describe, expect, it } from 'vitest'
import { isOfferedMover, offerStateOf, shouldChooseAnotherMover } from '@/lib/move-offer'

const row = (status: string, mover: unknown, at: string) => ({ status, moverProfileId: mover, $createdAt: at })

describe('offerStateOf', () => {
  it('no requests: closed, nothing last', () => {
    expect(offerStateOf([])).toEqual({ open: false, lastStatus: null, lastMoverProfileId: null })
  })

  it('newest row decides last*, any pending keeps it open', () => {
    const s = offerStateOf([
      row('declined', 'yaw', '2026-11-29T20:30:00Z'),
      row('pending', 'ama', '2026-11-29T20:41:00Z'),
      row('pending', { $id: 'kofi' }, '2026-11-29T20:41:01Z'),
    ])
    expect(s).toEqual({ open: true, lastStatus: 'pending', lastMoverProfileId: 'kofi' })
  })

  it('declined only: closed', () => {
    expect(offerStateOf([row('declined', 'yaw', '2026-11-29T20:30:00Z')])).toEqual({
      open: false, lastStatus: 'declined', lastMoverProfileId: 'yaw',
    })
  })
})

describe('isOfferedMover', () => {
  const rows = [row('declined', 'yaw', 'a'), row('pending', { $id: 'ama' }, 'b')]
  it('matches string and relationship ids', () => {
    expect(isOfferedMover(rows, 'yaw')).toBe(true)
    expect(isOfferedMover(rows, 'ama')).toBe(true)
  })
  it('rejects another mover and a missing profile', () => {
    expect(isOfferedMover(rows, 'kofi')).toBe(false)
    expect(isOfferedMover(rows, null)).toBe(false)
  })
})

describe('shouldChooseAnotherMover', () => {
  const closed = (lastStatus: string) => ({ open: false, lastStatus, lastMoverProfileId: 'yaw' })
  it('booked move whose last offer was declined or expired', () => {
    expect(shouldChooseAnotherMover('booked', closed('declined'))).toBe(true)
    expect(shouldChooseAnotherMover('booked', closed('expired'))).toBe(true)
  })
  it('keeps waiting while any offer is open', () => {
    expect(shouldChooseAnotherMover('booked', { open: true, lastStatus: 'expired', lastMoverProfileId: 'yaw' })).toBe(false)
  })
  it('never once a mover accepted, or without offer data', () => {
    expect(shouldChooseAnotherMover('mover_accepted', closed('declined'))).toBe(false)
    expect(shouldChooseAnotherMover('booked', null)).toBe(false)
    expect(shouldChooseAnotherMover('booked', { open: false, lastStatus: null, lastMoverProfileId: null })).toBe(false)
  })
})
