import { describe, expect, it } from 'vitest'

import {
  creditDisplayState,
  creditUsable,
  toClientCredit,
  toCreditsSnapshot,
  usableCreditCents,
  type ClientCredit,
} from '@/lib/client-credits'

/** The display side of client credits on the web (pickltmobile plan referrals/5 T4). */
const NOW = Date.parse('2026-12-05T12:00:00.000Z')
const credit = (over: Partial<ClientCredit> = {}): ClientCredit => ({
  id: 'cr_1', amountCents: 1000, remainingCents: 1000, currency: 'EUR', source: 'referral_referrer', status: 'available',
  expiresAt: null, createdAt: '2026-12-01T00:00:00.000Z', ...over,
})
const ctx = { currency: 'EUR', isFirstMove: true, nowMs: NOW }

describe('client credits (display)', () => {
  it('reads the API answer defensively', () => {
    expect(toCreditsSnapshot(null)).toEqual({ credits: [], isFirstMove: true })
    const snap = toCreditsSnapshot({ credits: [{ $id: 'a', amountCents: 500, remainingCents: 200, currency: 'pln', source: 'admin', status: 'available', $createdAt: 'x' }, 'junk'], isFirstMove: false })
    expect(snap.isFirstMove).toBe(false)
    expect(snap.credits).toEqual([{ id: 'a', amountCents: 500, remainingCents: 200, currency: 'PLN', source: 'admin', status: 'available', expiresAt: null, createdAt: 'x' }])
    expect(toClientCredit({})).toMatchObject({ amountCents: 0, currency: 'EUR', source: 'referral_referrer', status: 'available' })
  })

  it('a preview takes the oldest usable credit, whole', () => {
    expect(creditUsable(credit(), ctx)).toBe(true)
    expect(creditUsable(credit({ currency: 'GBP' }), ctx)).toBe(false)
    expect(creditUsable(credit({ source: 'referral_friend' }), { ...ctx, isFirstMove: false })).toBe(false)
    expect(creditUsable(credit({ expiresAt: '2026-12-05T11:00:00.000Z' }), ctx)).toBe(false)
    const list = [credit({ id: 'new', remainingCents: 700, createdAt: '2026-12-03T00:00:00.000Z' }), credit({ id: 'old', remainingCents: 400, createdAt: '2026-11-20T00:00:00.000Z' })]
    expect(usableCreditCents(list, ctx)).toBe(400)
    expect(usableCreditCents(list, { ...ctx, currency: 'PLN' })).toBe(0)
  })

  it('how the list shows a credit', () => {
    const c = { isFirstMove: false, nowMs: NOW }
    expect(creditDisplayState(credit(), c)).toBe('available')
    expect(creditDisplayState(credit({ status: 'used', remainingCents: 0 }), c)).toBe('used')
    expect(creditDisplayState(credit({ status: 'expired' }), c)).toBe('expired')
    expect(creditDisplayState(credit({ expiresAt: '2026-12-01T00:00:00.000Z' }), c)).toBe('expired')
    expect(creditDisplayState(credit({ remainingCents: 0 }), c)).toBe('inUse')
    expect(creditDisplayState(credit({ source: 'referral_friend' }), c)).toBe('firstMoveOnly')
    expect(creditDisplayState(credit({ source: 'referral_friend' }), { ...c, isFirstMove: true })).toBe('available')
  })
})
