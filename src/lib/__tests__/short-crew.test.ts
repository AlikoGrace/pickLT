import { describe, expect, it } from 'vitest'

import { quoteMove, repriceForCrew, serializeBreakdown, type QuoteInput } from '@/lib/pricingEngine'
import { shortCrewExample, shortCrewSaving } from '@/lib/short-crew'

const INPUT: QuoteInput = {
  tier: 'premium',
  mode: 'scheduled',
  distanceKm: 20,
  durationSeconds: 3600,
  basket: { counts: {}, customItems: [] },
  catalog: [],
}

describe('short-crew helpers (plan crew/3, web port)', () => {
  it('the toggle example is a crew one below the minimum, saving against the full crew', () => {
    const q = quoteMove(INPUT, null)
    const ex = shortCrewExample(q)!
    expect(ex).toMatchObject({ crew: 2, minimumCrew: 3 })
    expect(ex.saving).toBeGreaterThan(0)
    expect(shortCrewExample(quoteMove({ ...INPUT, tier: 'light' }, null))).toBeNull()
  })

  it('a stored short-crew quote says what it saves', () => {
    const q = quoteMove(INPUT, null)
    const ex = shortCrewExample(q)!
    const full = repriceForCrew(q, 3)
    const short = { ...full, total: full.total - ex.saving }
    expect(shortCrewSaving(serializeBreakdown(q))).toBeNull()
    expect(short.total).toBeLessThan(full.total)
  })
})
