import { describe, expect, it, vi } from 'vitest'
import {
  confirmedTotalOf,
  overrideApplies,
  postWithPriceGuard,
  priceChangeFromBody,
  priceChangedBody,
  priceRose,
  PRICE_CHANGE_TOLERANCE,
  PRICE_CHANGED_STATUS,
} from '@/lib/price-guard'
import type { QuoteBreakdown } from '@/lib/pricingEngine'

/**
 * Confirm-price guard on the web (plan device-pass/4): the same rule as the
 * Appwrite functions, and the page flow that asks before booking higher.
 */

const breakdown = (total: number) => ({ total, currency: 'EUR' }) as unknown as QuoteBreakdown

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('the rule', () => {
  it('reads confirmedTotal tolerantly; anything else is "not sent"', () => {
    expect(confirmedTotalOf({ confirmedTotal: 560.01 })).toBe(560.01)
    expect(confirmedTotalOf({ confirmedTotal: '560.01' })).toBe(560.01)
    for (const v of [undefined, null, '', 'x', -1, true]) expect(confirmedTotalOf({ confirmedTotal: v })).toBeNull()
    expect(confirmedTotalOf(null)).toBeNull()
  })

  it('a rise counts only beyond one cent', () => {
    expect(PRICE_CHANGE_TOLERANCE).toBe(0.01)
    expect(priceRose(599.59, 560.01)).toBe(true)
    expect(priceRose(560.03, 560.01)).toBe(true)
    expect(priceRose(560.02, 560.01)).toBe(false)
    expect(priceRose(560.01, 560.01)).toBe(false)
    expect(priceRose(500, 560.01)).toBe(false)
    expect(priceRose(599.59, null)).toBe(false)
  })

  it('the answer round-trips through the page reader', () => {
    const body = priceChangedBody(breakdown(599.59), 560.01)
    expect(body).toMatchObject({ ok: false, code: 'priceChanged', fnCode: 'booking.priceChanged', total: 599.59, previousTotal: 560.01, currency: 'EUR' })
    expect(priceChangeFromBody(body)).toMatchObject({ total: 599.59, previousTotal: 560.01, currency: 'EUR' })
    expect(priceChangeFromBody({ error: 'x' })).toBeNull()
  })

  it('a declined server price shows only while the page quote is the one it replaced', () => {
    const o = { baseTotal: 560.01, total: 599.59, breakdown: null }
    expect(overrideApplies(560.01, o)).toBe(true)
    expect(overrideApplies(575, o)).toBe(false)
    expect(overrideApplies(null, o)).toBe(false)
    expect(overrideApplies(560.01, null)).toBe(false)
  })
})

describe('postWithPriceGuard (the page flow)', () => {
  it('books straight away when the price did not rise', async () => {
    const send = vi.fn(async () => json(200, { success: true }))
    const ask = vi.fn()
    const out = await postWithPriceGuard(send, 560.01, ask)
    expect(out.res?.status).toBe(200)
    expect(ask).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith(560.01)
  })

  it('asks on a rise; accept sends again with the new total', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(json(PRICE_CHANGED_STATUS, priceChangedBody(breakdown(599.59), 560.01)))
      .mockResolvedValueOnce(json(200, { success: true, total: 599.59 }))
    const ask = vi.fn(async () => true)
    const out = await postWithPriceGuard(send, 560.01, ask)
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ total: 599.59, previousTotal: 560.01 }))
    expect(send.mock.calls.map((c) => c[0])).toEqual([560.01, 599.59])
    expect(out.res?.status).toBe(200)
  })

  it('decline stops without booking and hands back the new price', async () => {
    const send = vi.fn(async () => json(PRICE_CHANGED_STATUS, priceChangedBody(breakdown(599.59), 560.01)))
    const out = await postWithPriceGuard(send, 560.01, async () => false)
    expect(send).toHaveBeenCalledTimes(1)
    expect(out.res).toBeNull()
    expect(out.declined).toMatchObject({ total: 599.59 })
  })

  it('a second rise while deciding is asked about again', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(json(PRICE_CHANGED_STATUS, priceChangedBody(breakdown(599.59), 560.01)))
      .mockResolvedValueOnce(json(PRICE_CHANGED_STATUS, priceChangedBody(breakdown(610), 599.59)))
      .mockResolvedValueOnce(json(200, { success: true }))
    const ask = vi.fn(async () => true)
    await postWithPriceGuard(send, 560.01, ask)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(send.mock.calls.map((c) => c[0])).toEqual([560.01, 599.59, 610])
  })

  it('another 409 (not priceChanged) is returned to the page as it is', async () => {
    const send = vi.fn(async () => json(409, { error: 'conflict' }))
    const ask = vi.fn()
    const out = await postWithPriceGuard(send, null, ask)
    expect(out.res?.status).toBe(409)
    expect(ask).not.toHaveBeenCalled()
  })
})
