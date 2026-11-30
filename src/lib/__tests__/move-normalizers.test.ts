import { describe, expect, it } from 'vitest'

import { asText, asTextArray } from '../move-normalizers'

describe('move-normalizers', () => {
  it('asTextArray: the packing-material shapes the mover projections read (BACKLOG 24)', () => {
    expect(asTextArray(['moving_boxes', 'bubble_wrap'])).toEqual(['moving_boxes', 'bubble_wrap'])
    expect(asTextArray(null)).toEqual([])
    expect(asTextArray(undefined)).toEqual([])
    expect(asTextArray('tv_protection')).toEqual(['tv_protection'])
    expect(asTextArray(['dish_inserts', null, undefined])).toEqual(['dish_inserts'])
  })

  it('asText: objects never reach a text column raw', () => {
    expect(asText({ a: 1 })).toBe('{"a":1}')
    expect(asText('x')).toBe('x')
    expect(asText(null)).toBeNull()
  })
})
