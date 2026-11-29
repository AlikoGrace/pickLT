import { describe, expect, it } from 'vitest'
import { isOfferedMover } from '@/lib/move-offer'

const row = (status: string, mover: unknown) => ({ status, moverProfileId: mover })

describe('isOfferedMover', () => {
  const rows = [row('declined', 'yaw'), row('pending', { $id: 'ama' })]
  it('matches string and relationship ids', () => {
    expect(isOfferedMover(rows, 'yaw')).toBe(true)
    expect(isOfferedMover(rows, 'ama')).toBe(true)
  })
  it('rejects another mover and a missing profile', () => {
    expect(isOfferedMover(rows, 'kofi')).toBe(false)
    expect(isOfferedMover(rows, null)).toBe(false)
  })
  it('no requests: nobody is offered the move', () => {
    expect(isOfferedMover([], 'yaw')).toBe(false)
  })
})
