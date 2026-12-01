/**
 * Why a mover's price is higher (device pass 2026-11-30): the web port of the
 * server's `priceRiseReason` matches the function's, and the prompt and the
 * mover's waiting text are worded per reason.
 */
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

import { priceRiseReason } from '../offer-pricing-server'
import { clientPriceRiseCopy, moverWaitingBodyKey } from '../price-rise-copy'
import { quoteMove, repriceApproach, repriceForCrew, repriceShortCrew, serializeBreakdown, type QuoteInput } from '../pricingEngine'

const require = createRequire(import.meta.url)
const fn = require('../../../functions/broadcastmoverequest/src/pending-offer.js') as {
  priceRiseReason: (a: unknown, b: unknown) => string
}

const input = (extra: Partial<QuoteInput> = {}): QuoteInput =>
  ({ tier: 'light', mode: 'instant', distanceKm: 20, durationSeconds: 3600, basket: { counts: {}, customItems: [] }, catalog: [], ...extra }) as QuoteInput

describe('priceRiseReason (web port)', () => {
  const base = quoteMove(input())
  const asked = quoteMove(input({ extraHelpers: 1 }))
  const agreed = repriceForCrew(asked, asked.profile.crew, null)
  const premium = quoteMove(input({ tier: 'premium' }))
  const short = repriceShortCrew(premium, premium.profile.crew - 1, null)!.quote

  const cases: [string, unknown, unknown, string][] = [
    ['drive only', base, repriceApproach(base, 40, null), 'approach'],
    ['bigger crew', agreed, repriceApproach(agreed, 0, null, undefined, asked.profile.crew + 1), 'crew'],
    ['smaller-crew quote then full crew', short, repriceApproach(short, 0, null, undefined, premium.profile.crew), 'crew'],
    ['drive and crew', serializeBreakdown(agreed), repriceApproach(agreed, 40, null, undefined, asked.profile.crew + 1), 'both'],
    ['unreadable', 'not json', base, 'approach'],
  ]

  it.each(cases)('%s', (_name, a, b, want) => {
    expect(priceRiseReason(a, b)).toBe(want)
    expect(fn.priceRiseReason(a, b)).toBe(want)
  })
})

describe('clientPriceRiseCopy', () => {
  it('an old offer reads as before', () => {
    expect(clientPriceRiseCopy({ moverName: '' })).toEqual({
      leadKey: 'web:priceConfirm.lead.other',
      reasonKey: 'web:priceConfirm.reason.approach',
      showDistance: true,
    })
  })

  it('the chosen mover is never "another mover"; a crew rise hides the distance', () => {
    expect(clientPriceRiseCopy({ moverName: '', reason: 'crew', chosenMover: true })).toEqual({
      leadKey: 'web:priceConfirm.lead.chosen',
      reasonKey: 'web:priceConfirm.reason.crew',
      showDistance: false,
    })
  })

  it('a named mover is named, with the reason', () => {
    expect(clientPriceRiseCopy({ moverName: ' Jonas ', reason: 'both' })).toEqual({
      leadKey: 'web:priceConfirm.lead.named',
      leadParams: { name: 'Jonas' },
      reasonKey: 'web:priceConfirm.reason.both',
      showDistance: true,
    })
  })
})

describe('moverWaitingBodyKey', () => {
  it('per reason, approach for anything else', () => {
    expect(moverWaitingBodyKey('approach')).toBe('web:mover.request.offer.waiting.body')
    expect(moverWaitingBodyKey('crew')).toBe('web:mover.request.offer.waiting.crew.body')
    expect(moverWaitingBodyKey('both')).toBe('web:mover.request.offer.waiting.both.body')
    expect(moverWaitingBodyKey(undefined)).toBe('web:mover.request.offer.waiting.body')
  })
})
