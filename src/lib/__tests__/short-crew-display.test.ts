import { describe, expect, it } from 'vitest'

import { quoteMove, repriceForCrew, repriceShortCrew, serializeBreakdown, type QuoteInput } from '@/lib/pricingEngine'
import {
  clientShortCrewLine,
  moverListToShow,
  shortCrewChoice,
  shortCrewJob,
  shortCrewJobLine,
  sortShortCrewMovers,
} from '@/lib/short-crew-display'

// Premium tier: minimum crew 3, nothing in the basket needs more than one.
const INPUT: QuoteInput = {
  tier: 'premium',
  mode: 'instant',
  distanceKm: 20,
  durationSeconds: 3600,
  basket: { counts: {}, customItems: [] },
  catalog: [],
  vehicleType: 'small_van',
}

const t = (key: string, opts?: Record<string, unknown>) => `${key}|${JSON.stringify(opts ?? {})}`

describe('shortCrewChoice (select-mover, plan crew/3)', () => {
  const quote = quoteMove(INPUT, null)

  it('prices a crew below the minimum with the premium and says what it saves', () => {
    expect(quote.profile.crew).toBe(3)
    const c = shortCrewChoice(quote, 2)!
    expect(c).toMatchObject({ crew: 2, minimumCrew: 3 })
    expect(c.quote.shortCrew).toMatchObject({ crew: 2, minimumCrew: 3 })
    expect(c.premium).toBeGreaterThan(0)
    const full = repriceForCrew(c.quote, 3)
    expect(c.saving).toBeCloseTo(full.total - c.quote.total, 2)
    expect(c.saving).toBeGreaterThan(0)
  })

  it('is null at or above the minimum, below the floor, or for an unknown crew', () => {
    expect(shortCrewChoice(quote, 3)).toBeNull()
    expect(shortCrewChoice(quote, 4)).toBeNull()
    expect(shortCrewChoice(quote, 0)).toBeNull()
    expect(shortCrewChoice(quote, undefined)).toBeNull()
    expect(shortCrewChoice(null, 2)).toBeNull()
  })
})

describe('sortShortCrewMovers and moverListToShow', () => {
  it('lists bigger crews first, then cheaper', () => {
    const sorted = sortShortCrewMovers([
      { id: 'a', crewSize: 1, price: 50 },
      { id: 'b', crewSize: 2, price: 90 },
      { id: 'c', crewSize: 2, price: 80 },
    ])
    expect(sorted.map((m) => m.id)).toEqual(['c', 'b', 'a'])
  })

  it('shows full crews when any, smaller crews only when none and the client allows it', () => {
    expect(moverListToShow(['full'], ['short'], true)).toEqual({ movers: ['full'], shortCrew: false })
    expect(moverListToShow([], ['short'], true)).toEqual({ movers: ['short'], shortCrew: true })
    expect(moverListToShow([], ['short'], false)).toEqual({ movers: [], shortCrew: false })
    expect(moverListToShow([], [], true)).toEqual({ movers: [], shortCrew: false })
  })
})

describe('clientShortCrewLine (move details, tracking)', () => {
  it('says the crew and the saving on a short-crew move, nothing on a full one', () => {
    const quote = quoteMove(INPUT, null)
    const short = repriceShortCrew(quote, 2)!.quote
    const line = clientShortCrewLine(t, serializeBreakdown(short), 'EUR')!
    expect(line.startsWith('booking:pricing.shortCrew.crewLine|')).toBe(true)
    expect(line).toContain('"count":2')
    expect(clientShortCrewLine(t, serializeBreakdown(quote), 'EUR')).toBeNull()
    expect(clientShortCrewLine(t, null, 'EUR')).toBeNull()
  })
})

describe('shortCrewJob (mover offers and job details)', () => {
  const quote = quoteMove(INPUT, null)
  const stored = serializeBreakdown(quote)

  it('takes the server shortCrewOffer first, with its payout', () => {
    const job = shortCrewJob({ shortCrewOffer: { minimumCrew: 3, crew: 2, premium: 12.5, total: 200, payout: 150 }, priceBreakdown: stored }, 2)
    expect(job).toEqual({ crew: 2, minimumCrew: 3, premium: 12.5, payout: 150 })
    // A malformed or full-crew offer is ignored.
    expect(shortCrewJob({ shortCrewOffer: { minimumCrew: 3, crew: 3, premium: 0 } }, 3)).toBeNull()
  })

  it('reads a booked short-crew quote', () => {
    const short = repriceShortCrew(quote, 2)!
    const job = shortCrewJob({ priceBreakdown: serializeBreakdown(short.quote) }, null)!
    expect(job).toMatchObject({ crew: 2, minimumCrew: 3, premium: short.premium })
    expect(job.payout).toBeGreaterThan(0)
    // A full crew looking at it is not on a short job.
    expect(shortCrewJob({ priceBreakdown: serializeBreakdown(short.quote) }, 3)).toBeNull()
  })

  it('prices an offer to a smaller crew from the stored quote, unless the client switched it off', () => {
    const job = shortCrewJob({ priceBreakdown: stored }, 2)!
    const short = repriceShortCrew(quote, 2)!
    expect(job).toMatchObject({ crew: 2, minimumCrew: 3, premium: short.premium })
    expect(job.payout).toBeLessThan(short.quote.total)
    expect(shortCrewJob({ priceBreakdown: stored, allowSmallerCrew: false }, 2)).toBeNull()
    expect(shortCrewJob({ priceBreakdown: stored }, 3)).toBeNull()
    expect(shortCrewJob({ priceBreakdown: stored }, null)).toBeNull()
    expect(shortCrewJob({ priceBreakdown: stored }, 0)).toBeNull()
  })

  it('formats the mover line with the crew, the minimum and the premium', () => {
    const line = shortCrewJobLine(t, { crew: 2, minimumCrew: 3, premium: 12.5, payout: null }, 'EUR')
    expect(line.startsWith('booking:pricing.shortCrew.moverJob|')).toBe(true)
    expect(line).toContain('"count":2')
    expect(line).toContain('"minimum":3')
    expect(line).toContain('12.50')
  })
})
