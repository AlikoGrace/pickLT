import { describe, expect, test } from 'vitest'
import { dayLabel, messageTime, withDayDividers } from '../chat-days'

// Same cases as pickltmobile/__tests__/chat-days.test.ts.
const t = (k: string) => k
const now = new Date(2026, 9, 6, 15, 0) // Tue 6 Oct 2026, 15:00 local
const at = (y: number, mo: number, d: number, h = 12) => new Date(y, mo, d, h).toISOString()
const msg = (id: string, createdAt: string, callStartedAt?: string) => ({ $id: id, $createdAt: createdAt, callStartedAt })

describe('dayLabel', () => {
  test('today and yesterday by name', () => {
    expect(dayLabel(t, new Date(2026, 9, 6, 0, 5), now)).toBe('common:date.today.label')
    expect(dayLabel(t, new Date(2026, 9, 5, 23, 59), now)).toBe('common:date.yesterday.label')
  })
  test('the weekday within the last week, a date beyond, the year when not this year', () => {
    expect(dayLabel(t, new Date(2026, 9, 2), now)).not.toMatch(/\d/)
    expect(dayLabel(t, new Date(2026, 8, 20), now)).toMatch(/20/)
    expect(dayLabel(t, new Date(2025, 11, 30), now)).toMatch(/2025/)
  })
})

describe('withDayDividers', () => {
  test('one divider before the first message of each day, in order', () => {
    const items = withDayDividers(
      t,
      [msg('a', at(2026, 9, 2, 9)), msg('b', at(2026, 9, 2, 18)), msg('c', at(2026, 9, 6, 10)), msg('d', at(2026, 9, 6, 11))],
      now,
    )
    expect(items.map((i) => (i.type === 'day' ? `day:${i.label.startsWith('common:') ? i.label : 'weekday'}` : i.key))).toEqual([
      'day:weekday',
      'a',
      'b',
      'day:common:date.today.label',
      'c',
      'd',
    ])
  })

  test('a call entry belongs to the day it was placed, not when its row was written', () => {
    const call = msg('call', at(2026, 9, 6, 0), new Date(2026, 9, 5, 23, 58).toISOString())
    expect(messageTime(call).getDate()).toBe(5)
    expect(withDayDividers(t, [call], now)[0]).toMatchObject({ type: 'day', label: 'common:date.yesterday.label' })
  })

  test('a day that comes up twice gets two dividers with different keys', () => {
    // A call placed late on the 5th, its row written on the 6th between two messages of the 6th.
    const call = msg('call', at(2026, 9, 6, 0), new Date(2026, 9, 5, 23, 58).toISOString())
    const items = withDayDividers(t, [msg('a', at(2026, 9, 6, 0)), call, msg('b', at(2026, 9, 6, 0))], now)
    const keys = items.map((i) => i.key)
    expect(items.filter((i) => i.type === 'day')).toHaveLength(3)
    expect(new Set(keys).size).toBe(keys.length)
  })

  test('an unreadable time gets no divider; empty conversation gives nothing', () => {
    expect(withDayDividers(t, [msg('x', 'not a date')], now)).toEqual([{ type: 'message', key: 'x', message: msg('x', 'not a date') }])
    expect(withDayDividers(t, [], now)).toEqual([])
  })
})
