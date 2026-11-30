import { describe, expect, it } from 'vitest'

import { crewLabel, moveCrew, netAtCrew, offerCrew, offerCrewLines } from '../crewLabel'
import { quoteMove, repriceForCrew, serializeBreakdown } from '@/lib/pricingEngine'

const t = (key: string, o?: Record<string, unknown>) => (o && 'count' in o ? `${key}#${o.count}` : key)
const DRIVER_ONLY = 'booking:pricing.assumptions.crewDriverOnly.label'
const HELPERS = 'booking:pricing.assumptions.crewHelpers.label'
const REQUESTED = 'web:mover.crew.requestedByClient.label'

describe('moveCrew', () => {
  it('helpers = crewSize − 1', () => {
    expect(moveCrew({ crewSize: 3 })).toEqual({ total: 3, helpers: 2, extraHelpers: 0 })
    expect(moveCrew({ crewSize: '2' })?.helpers).toBe(1)
  })
  it('null without a usable crewSize', () => {
    expect(moveCrew({ crewSize: null })).toBeNull()
    expect(moveCrew({ crewSize: 0 })).toBeNull()
  })
  it('falls back to the quote profile', () => {
    const priceBreakdown = JSON.stringify({
      version: 'v3', currency: 'EUR', tier: 'premium', mode: 'scheduled', total: 1,
      lines: {}, profile: { crew: 3, extraHelpers: 2, totalCrew: 5 },
    })
    expect(moveCrew({ priceBreakdown })).toEqual({ total: 5, helpers: 4, extraHelpers: 2 })
  })
})

describe('crewLabel', () => {
  it('driver only', () => {
    expect(crewLabel(t, { crewSize: 1 })).toBe(DRIVER_ONLY)
  })
  it('driver + N helpers with no +1', () => {
    expect(crewLabel(t, { crewSize: 2 })).toBe(`${HELPERS}#1`)
  })
  it('mentions client-requested extras', () => {
    expect(crewLabel(t, { crewSize: 4, extraHelpers: 2 })).toBe(`${HELPERS}#3 ${REQUESTED}#2`)
  })
})

describe('offers: crew to bring and pay at the mover crew (BACKLOG 27, plan crew/2)', () => {
  const quote = quoteMove({
    tier: 'regular', mode: 'scheduled', distanceKm: 20, durationSeconds: 3600,
    basket: { counts: {}, customItems: [] }, catalog: [], extraHelpers: 2,
  })
  const move = { priceBreakdown: serializeBreakdown(quote), crewSize: '4' }

  it('requires the minimum crew, not the priced total, and names the asked-for extras', () => {
    expect(offerCrew(move)).toEqual({ required: 2, extrasAsked: 2 })
    expect(offerCrewLines(t, move)).toEqual(['booking:pricing.moverCrew.required#2', 'booking:pricing.moverCrew.extrasAsked#2'])
  })

  it('keeps the asked-for count on a quote already billed for a smaller crew', () => {
    const billed = repriceForCrew(quote, 3)
    expect(offerCrew({ priceBreakdown: serializeBreakdown(billed) })).toEqual({ required: 2, extrasAsked: 2 })
  })

  it('pays less at a crew that brings fewer extras', () => {
    const full = netAtCrew(move, 4)!
    const partial = netAtCrew(move, 3)!
    const none = netAtCrew(move, 2)!
    expect(full).toBeGreaterThan(partial)
    expect(partial).toBeGreaterThan(none)
    expect(full).toBe(Math.round((quote.net - quote.platformFee) * 100) / 100)
    expect(netAtCrew(move, null)).toBeNull()
    expect(netAtCrew({ crewSize: 2 }, 2)).toBeNull()
    expect(offerCrewLines(t, { crewSize: 2 })).toEqual([])
  })
})
