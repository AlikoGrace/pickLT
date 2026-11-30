import { describe, expect, it } from 'vitest'
import { filterHistory, historyCounts, historyGroup, toHistoryCategory } from '../mover-move-history'

describe('mover move history (BACKLOG 14)', () => {
  it.each([
    ['booked', 'pending'],
    ['mover_assigned', 'pending'],
    ['mover_accepted', 'in_progress'],
    ['unloading', 'in_progress'],
    ['awaiting_payment', 'in_progress'],
    ['completed', 'completed'],
    ['cancelled_by_client', 'cancelled'],
    ['cancelled_by_mover', 'cancelled'],
    ['disputed', 'cancelled'],
  ])('%s is %s, as in the mover app', (status, group) => {
    expect(historyGroup(status)).toBe(group)
  })

  const moves = [
    { $id: 'a', status: 'completed', moveDate: '2026-11-01T10:00:00Z', $createdAt: '2026-10-20T10:00:00Z' },
    { $id: 'b', status: 'cancelled_by_client', moveDate: null, $createdAt: '2026-11-20T10:00:00Z' },
    { $id: 'c', status: 'mover_en_route', moveDate: null, $createdAt: '2026-11-29T10:00:00Z' },
    { $id: 'd', status: 'completed', moveDate: '2026-11-25T10:00:00Z', $createdAt: '2026-11-02T10:00:00Z' },
  ]

  it('all, newest first by move date or booking time', () => {
    expect(filterHistory(moves, 'all').map((m) => m.$id)).toEqual(['c', 'd', 'b', 'a'])
  })

  it('filters by group', () => {
    expect(filterHistory(moves, 'completed').map((m) => m.$id)).toEqual(['d', 'a'])
    expect(filterHistory(moves, 'in_progress').map((m) => m.$id)).toEqual(['c'])
    expect(filterHistory(moves, 'pending')).toEqual([])
  })

  it('counts per chip', () => {
    expect(historyCounts(moves)).toEqual({ all: 4, pending: 0, in_progress: 1, completed: 2, cancelled: 1 })
  })

  it('a filter from the URL falls back to all when unknown', () => {
    expect(toHistoryCategory('completed')).toBe('completed')
    expect(toHistoryCategory('Completed')).toBe('all')
    expect(toHistoryCategory(null)).toBe('all')
  })
})
