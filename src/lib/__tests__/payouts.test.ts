import { describe, expect, it } from 'vitest'

/**
 * Ported from `pickltmobile/__tests__/payouts.test.ts`: the same cases against
 * the web port, so the two cannot drift apart unnoticed.
 */

import {
  DEFAULT_PAYOUT_POLICY,
  DEFAULT_PAYOUT_POLICY_DOC,
  computeWithdrawable,
  lastWeeklyCutoffMs,
  nextWeeklyCutoffMs,
  parsePayoutPolicy,
  payoutRefusal,
  type PayoutLedgerEntry,
} from '../payouts'

const HOUR = 60 * 60 * 1000
const at = (iso: string) => Date.parse(iso)

// Wednesday 9 December 2026, Berlin is UTC+1. The week began Monday 7 Dec 00:00 local.
const NOW = at('2026-12-09T12:00:00.000Z')
const CUTOFF = at('2026-12-06T23:00:00.000Z')

const earning = (moveId: string, cents: number, createdAt: string): PayoutLedgerEntry => ({
  kind: 'card_earning',
  amountCents: cents,
  moveId,
  createdAt,
})

describe('payouts: weekly cut-off', () => {
  it('is Monday 00:00 Berlin time', () => {
    expect(lastWeeklyCutoffMs(NOW, 'Europe/Berlin')).toBe(CUTOFF)
  })

  it('Sunday 23:59 belongs to the week before, Monday 00:00 starts the new one', () => {
    const sundayNight = at('2026-12-06T22:59:00.000Z')
    expect(lastWeeklyCutoffMs(sundayNight, 'Europe/Berlin')).toBe(at('2026-11-29T23:00:00.000Z'))
    expect(lastWeeklyCutoffMs(CUTOFF, 'Europe/Berlin')).toBe(CUTOFF)
  })

  it('follows daylight saving (summer is UTC+2, and the week of the change)', () => {
    // Wednesday 15 July 2026: Monday 13 July 00:00 CEST = Sunday 22:00 UTC.
    expect(lastWeeklyCutoffMs(at('2026-07-15T10:00:00.000Z'), 'Europe/Berlin')).toBe(at('2026-07-12T22:00:00.000Z'))
    // Clocks go back on Sunday 25 October 2026. Monday 19 Oct is still CEST, Monday 26 Oct is CET.
    expect(lastWeeklyCutoffMs(at('2026-10-25T12:00:00.000Z'), 'Europe/Berlin')).toBe(at('2026-10-18T22:00:00.000Z'))
    expect(nextWeeklyCutoffMs(at('2026-10-25T12:00:00.000Z'), 'Europe/Berlin')).toBe(at('2026-10-25T23:00:00.000Z'))
  })

  it('gives the next release time', () => {
    expect(nextWeeklyCutoffMs(NOW, 'Europe/Berlin')).toBe(at('2026-12-13T23:00:00.000Z'))
  })

  it('falls back to Berlin for an unknown zone', () => {
    expect(lastWeeklyCutoffMs(NOW, 'Not/AZone')).toBe(CUTOFF)
  })
})

describe('payouts: withdrawable', () => {
  const moves = {
    a: { status: 'completed', completedAt: '2026-12-02T10:00:00.000Z' },
    b: { status: 'completed', completedAt: '2026-12-04T10:00:00.000Z' },
    c: { status: 'completed', completedAt: '2026-12-09T09:00:00.000Z' },
  }

  it('plan example: two card moves last week, one today, one cash fee', () => {
    const entries: PayoutLedgerEntry[] = [
      earning('a', 12000, '2026-12-02T10:01:00.000Z'),
      earning('b', 8000, '2026-12-04T10:01:00.000Z'),
      earning('c', 6000, '2026-12-09T09:01:00.000Z'),
      { kind: 'cash_fee_due', amountCents: -1299, moveId: 'd', createdAt: '2026-12-08T10:00:00.000Z' },
    ]
    expect(computeWithdrawable(entries, moves, CUTOFF, NOW)).toEqual({
      balanceCents: 24701,
      promoCreditCents: 0,
      pendingCents: 6000,
      heldCents: 0,
      withdrawableCents: 18701,
    })
  })

  it('cash moves alone give nothing to withdraw', () => {
    const entries: PayoutLedgerEntry[] = [
      { kind: 'cash_fee_due', amountCents: -1299, createdAt: '2026-12-01T10:00:00.000Z' },
      { kind: 'driver_payment', amountCents: 1299, createdAt: '2026-12-02T10:00:00.000Z' },
    ]
    expect(computeWithdrawable(entries, {}, CUTOFF, NOW).withdrawableCents).toBe(0)
  })

  it('promotional fee credit is never withdrawable', () => {
    const entries: PayoutLedgerEntry[] = [
      { kind: 'fee_credit', amountCents: 5000, createdAt: '2026-11-01T10:00:00.000Z' },
      earning('a', 12000, '2026-12-02T10:01:00.000Z'),
    ]
    const r = computeWithdrawable(entries, moves, CUTOFF, NOW)
    expect(r.promoCreditCents).toBe(5000)
    expect(r.withdrawableCents).toBe(12000)
  })

  it("this week's earning does not become withdrawable by covering a fee", () => {
    const entries: PayoutLedgerEntry[] = [
      earning('c', 6000, '2026-12-09T09:01:00.000Z'),
      { kind: 'cash_fee_due', amountCents: -1299, createdAt: '2026-12-08T10:00:00.000Z' },
    ]
    const r = computeWithdrawable(entries, moves, CUTOFF, NOW)
    expect(r.balanceCents).toBe(4701)
    expect(r.withdrawableCents).toBe(0)
  })

  it('a disputed move holds only its own earning', () => {
    const entries = [earning('a', 12000, '2026-12-02T10:01:00.000Z'), earning('b', 8000, '2026-12-04T10:01:00.000Z')]
    const r = computeWithdrawable(entries, { ...moves, b: { status: 'disputed', completedAt: moves.b.completedAt } }, CUTOFF, NOW)
    expect(r.heldCents).toBe(8000)
    expect(r.withdrawableCents).toBe(12000)
  })

  it('a payout lowers what is left', () => {
    const entries: PayoutLedgerEntry[] = [
      earning('a', 12000, '2026-12-02T10:01:00.000Z'),
      { kind: 'payout', amountCents: -10000, createdAt: '2026-12-08T10:00:00.000Z' },
    ]
    expect(computeWithdrawable(entries, moves, CUTOFF, NOW).withdrawableCents).toBe(2000)
  })

  it('the move completion time decides the week, not the posting time', () => {
    // Completed Sunday 23:58 Berlin, posted Monday 00:05 by the reconcile pass.
    const entries = [earning('late', 5000, '2026-12-06T23:05:00.000Z')]
    const r = computeWithdrawable(entries, { late: { status: 'completed', completedAt: '2026-12-06T22:58:00.000Z' } }, CUTOFF, NOW)
    expect(r.withdrawableCents).toBe(5000)
  })

  it('an earning with an unknown move is timed by its row; an undatable one stays pending', () => {
    expect(computeWithdrawable([earning('x', 5000, '2026-12-01T10:00:00.000Z')], {}, CUTOFF, NOW).withdrawableCents).toBe(5000)
    expect(computeWithdrawable([earning('x', 5000, 'nonsense')], {}, CUTOFF, NOW).pendingCents).toBe(5000)
  })
})

describe('payouts: policy', () => {
  it('is off by default and for unreadable input', () => {
    expect(parsePayoutPolicy(null, 'DE')).toEqual(DEFAULT_PAYOUT_POLICY)
    expect(parsePayoutPolicy('{oops', 'DE').enabled).toBe(false)
  })

  it('the seeded document turns Germany on and nothing else', () => {
    const raw = JSON.stringify(DEFAULT_PAYOUT_POLICY_DOC)
    expect(parsePayoutPolicy(raw, 'de').enabled).toBe(true)
    expect(parsePayoutPolicy(raw, 'GH').enabled).toBe(false)
    expect(parsePayoutPolicy(raw, null).enabled).toBe(false)
  })

  it('a market overrides GLOBAL field by field and bad values keep the default', () => {
    const p = parsePayoutPolicy({ GLOBAL: { minCents: 2000, timeZone: 'Bad/Zone' }, AT: { enabled: true, timeZone: 'Europe/Vienna', bankChangeHoldHours: -5 } }, 'AT')
    expect(p).toEqual({ enabled: true, minCents: 2000, timeZone: 'Europe/Vienna', bankChangeHoldHours: 72, minIntervalHours: 24 })
  })
})

describe('payouts: refusals', () => {
  const policy = { ...DEFAULT_PAYOUT_POLICY, enabled: true }
  const ready = { payoutsEnabled: true }

  it('allows a valid amount', () => {
    expect(payoutRefusal(5000, 18701, ready, policy, NOW)).toBeNull()
    expect(payoutRefusal(18701, 18701, ready, policy, NOW)).toBeNull()
  })

  it('refuses in order: market, setup, freeze, hold, interval, amount', () => {
    expect(payoutRefusal(5000, 18701, ready, DEFAULT_PAYOUT_POLICY, NOW)).toBe('payout.notEnabled')
    expect(payoutRefusal(5000, 18701, {}, policy, NOW)).toBe('payout.setupIncomplete')
    expect(payoutRefusal(5000, 18701, { ...ready, payoutFrozen: true }, policy, NOW)).toBe('payout.frozen')
    expect(payoutRefusal(5000, 18701, { ...ready, payoutHoldUntil: new Date(NOW + HOUR).toISOString() }, policy, NOW)).toBe('payout.onHold')
    expect(payoutRefusal(5000, 18701, { ...ready, payoutHoldUntil: new Date(NOW - HOUR).toISOString() }, policy, NOW)).toBeNull()
    expect(payoutRefusal(5000, 18701, { ...ready, lastPayoutAt: new Date(NOW - 23 * HOUR).toISOString() }, policy, NOW)).toBe('payout.tooSoon')
    expect(payoutRefusal(5000, 18701, { ...ready, lastPayoutAt: new Date(NOW - 24 * HOUR).toISOString() }, policy, NOW)).toBeNull()
    expect(payoutRefusal(999, 18701, ready, policy, NOW)).toBe('payout.belowMinimum')
    expect(payoutRefusal(18702, 18701, ready, policy, NOW)).toBe('payout.aboveAvailable')
    for (const bad of [0, -1, 10.5, '5000', null, NaN]) {
      expect(payoutRefusal(bad, 18701, ready, policy, NOW)).toBe('payout.invalidAmount')
    }
  })
})
