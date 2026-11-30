import { describe, expect, it } from 'vitest'
import { otherMoveUnderway, QUEUE_NOTICE_TEXT } from '../queue-notice'

describe('queue notice (BACKLOG 16)', () => {
  it('offers when another move is underway', () => {
    expect(otherMoveUnderway([{ $id: 'old', status: 'in_transit' }, { $id: 'new', status: 'mover_accepted' }], 'new')).toBe(true)
    expect(otherMoveUnderway([{ $id: 'old', status: 'awaiting_payment' }], 'new')).toBe(true)
  })

  it('not for merely accepted, finished or cancelled moves, nor the accepted move itself', () => {
    expect(otherMoveUnderway([{ $id: 'old', status: 'mover_accepted' }], 'new')).toBe(false)
    expect(otherMoveUnderway([{ $id: 'old', status: 'completed' }, { $id: 'x', status: 'cancelled_by_client' }], 'new')).toBe(false)
    expect(otherMoveUnderway([{ $id: 'new', status: 'mover_en_route' }], 'new')).toBe(false)
    expect(otherMoveUnderway([], 'new')).toBe(false)
  })

  it('the message is the one the mover app sends', () => {
    expect(QUEUE_NOTICE_TEXT).toBe(
      "Hi! I've accepted your move, but I'm currently finishing another job. I'll head your way as soon as it's done. Thanks for your patience!",
    )
  })
})
