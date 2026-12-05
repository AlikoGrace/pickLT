import { describe, expect, it } from 'vitest'

import {
  PENDING_REFERRAL_KEY,
  appInviteUrl,
  audienceOfUserType,
  classifyReferralResponse,
  inviteUrl,
  offerKey,
  readPendingReferral,
  refParam,
  referralErrorKey,
  shareMessageKey,
  signUpHref,
  signUpNotice,
  storePendingReferral,
  takePendingReferral,
  toApplied,
  toCampaignView,
  toCodeInfo,
  toPeek,
  type CampaignView,
} from '../referrals'

const campaign = (over: Partial<CampaignView> = {}): CampaignView => ({
  currency: 'EUR',
  referrerRewardCents: 1000,
  friendRewardCents: 500,
  qualifyMoves: 1,
  qualifyWithinDays: 60,
  termsText: null,
  endsAt: null,
  ...over,
})

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

describe('classifyReferralResponse', () => {
  it('reads a peek answer', () => {
    const body = JSON.stringify({ ok: true, audience: 'client', campaign: { currency: 'PLN', friendRewardCents: 2000, termsText: ' Terms ' } })
    expect(classifyReferralResponse(200, body, toPeek)).toEqual({
      status: 'ok',
      data: {
        audience: 'client',
        campaign: {
          currency: 'PLN',
          referrerRewardCents: 0,
          friendRewardCents: 2000,
          qualifyMoves: 1,
          qualifyWithinDays: 1,
          termsText: 'Terms',
          endsAt: null,
        },
      },
    })
  })

  it('reads a getcode answer with no campaign', () => {
    const body = JSON.stringify({ ok: true, code: 'abcd-2345', campaign: null, stats: { joined: 3, qualified: 2, rewarded: 1 } })
    expect(classifyReferralResponse(200, body, toCodeInfo)).toEqual({
      status: 'ok',
      data: { code: 'ABCD2345', campaign: null, stats: { joined: 3, qualified: 2, rewarded: 1 }, progress: [] },
    })
  })

  it('reads progress as counts only, clamped, junk dropped', () => {
    const info = toCodeInfo({ code: 'ABCD2345', progress: [{ done: 2, needed: 3 }, { done: 9, needed: 3 }, { done: 1 }, 'x', null] })
    expect(info?.progress).toEqual([{ done: 2, needed: 3 }, { done: 3, needed: 3 }])
  })

  it('reads an apply answer', () => {
    const body = JSON.stringify({ ok: true, status: 'pending', friendRewardCents: 500, currency: 'EUR' })
    expect(classifyReferralResponse(200, body, toApplied)).toEqual({ status: 'ok', data: { friendRewardCents: 500, currency: 'EUR' } })
  })

  it('separates off from other refusals', () => {
    expect(classifyReferralResponse(403, JSON.stringify({ error: 'x', fnCode: 'referral.off' }), toPeek)).toEqual({ status: 'off' })
    expect(classifyReferralResponse(404, JSON.stringify({ error: 'x', fnCode: 'referral.invalidCode' }), toPeek)).toEqual({
      status: 'error',
      fnCode: 'referral.invalidCode',
      httpStatus: 404,
    })
    expect(classifyReferralResponse(409, JSON.stringify({ error: 'x', fnCode: 'referral.notEligible' }), toApplied)).toEqual({
      status: 'error',
      fnCode: 'referral.notEligible',
      httpStatus: 409,
    })
  })

  it('treats an unreadable answer as an error, never as ok', () => {
    expect(classifyReferralResponse(500, 'not json', toPeek)).toEqual({ status: 'error', fnCode: 'generic.unexpected', httpStatus: 500 })
    expect(classifyReferralResponse(200, '', toPeek)).toEqual({ status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 })
    // A 2xx without the fields the caller needs.
    expect(classifyReferralResponse(200, JSON.stringify({ ok: true, audience: 'admin' }), toPeek).status).toBe('error')
    expect(classifyReferralResponse(200, JSON.stringify({ ok: true, code: 'short' }), toCodeInfo).status).toBe('error')
    expect(classifyReferralResponse(200, JSON.stringify({ ok: false, fnCode: 'referral.noCampaign' }), toApplied)).toEqual({
      status: 'error',
      fnCode: 'referral.noCampaign',
      httpStatus: 502,
    })
  })
})

describe('toCampaignView', () => {
  it('is null for anything that is not an object', () => {
    expect(toCampaignView(null)).toBeNull()
    expect(toCampaignView('x')).toBeNull()
    expect(toCampaignView([])).toBeNull()
  })
})

describe('referralErrorKey', () => {
  it('names a known code and falls back otherwise', () => {
    expect(referralErrorKey('referral.alreadyApplied', 'referrals:signUp.failed')).toBe('errors:referral.alreadyApplied')
    expect(referralErrorKey('generic.unexpected', 'referrals:signUp.failed')).toBe('referrals:signUp.failed')
    expect(referralErrorKey(null, 'referrals:signUp.failed')).toBe('referrals:signUp.failed')
  })
})

describe('audienceOfUserType', () => {
  it('maps the account type, and gives an admin none', () => {
    expect(audienceOfUserType('mover')).toBe('mover')
    expect(audienceOfUserType('client')).toBe('client')
    expect(audienceOfUserType(null)).toBe('client')
    expect(audienceOfUserType(undefined)).toBe('client')
    expect(audienceOfUserType('admin')).toBeNull()
  })
})

describe('links', () => {
  it('builds the invite, app and sign-up links', () => {
    expect(inviteUrl('ABCD2345')).toBe('https://pick-lt.vercel.app/invite/ABCD2345')
    expect(appInviteUrl('client', 'ABCD2345')).toBe('picklte://invite/ABCD2345')
    expect(appInviteUrl('mover', 'ABCD2345')).toBe('pickltemover://invite/ABCD2345')
    expect(signUpHref('client', 'ABCD2345')).toBe('/signup?ref=ABCD2345')
    expect(signUpHref('mover', 'ABCD2345')).toBe('/signup?type=mover&ref=ABCD2345')
    expect(signUpHref('client')).toBe('/signup')
    expect(signUpHref('mover', '')).toBe('/signup?type=mover')
  })
})

describe('share and offer copy', () => {
  it('picks the share message', () => {
    expect(shareMessageKey('client', campaign())).toBe('referrals:invite.share.clientWithReward')
    expect(shareMessageKey('client', campaign({ friendRewardCents: 0 }))).toBe('referrals:invite.share.client')
    expect(shareMessageKey('client', null)).toBe('referrals:invite.share.client')
    expect(shareMessageKey('mover', campaign())).toBe('referrals:invite.share.mover')
    expect(shareMessageKey('mover', null)).toBe('referrals:invite.share.mover')
  })

  it('picks the offer line', () => {
    expect(offerKey('client', campaign())).toBe('referrals:invite.offer.client')
    expect(offerKey('client', campaign({ friendRewardCents: 0 }))).toBe('referrals:invite.offer.clientReferrerOnly')
    expect(offerKey('mover', campaign())).toBe('referrals:invite.offer.mover')
  })
})

describe('the code a sign-up carries', () => {
  it('reads ?ref= as a code or nothing', () => {
    expect(refParam('abcd-2345')).toBe('ABCD2345')
    expect(refParam(' abcd 2345 ')).toBe('ABCD2345')
    expect(refParam('ABCD234')).toBe('')
    expect(refParam('ABCD234O')).toBe('') // O is not in the alphabet
    expect(refParam(null)).toBe('')
    expect(refParam('<script>')).toBe('')
  })

  it('stores a readable code, clears on anything else, and hands it out once', () => {
    const store = memoryStore()
    storePendingReferral('abcd2345', store)
    expect(store.data.get(PENDING_REFERRAL_KEY)).toBe('ABCD2345')
    expect(readPendingReferral(store)).toBe('ABCD2345')

    storePendingReferral('abc', store)
    expect(store.data.has(PENDING_REFERRAL_KEY)).toBe(false)

    storePendingReferral('ABCD2345', store)
    expect(takePendingReferral(store)).toBe('ABCD2345')
    expect(takePendingReferral(store)).toBe('')
  })

  it('ignores a tampered stored value and a missing store', () => {
    const store = memoryStore({ [PENDING_REFERRAL_KEY]: 'not a code' })
    expect(takePendingReferral(store)).toBe('')
    expect(store.data.has(PENDING_REFERRAL_KEY)).toBe(false)
    expect(readPendingReferral(null)).toBe('')
    expect(takePendingReferral(null)).toBe('')
    expect(() => storePendingReferral('ABCD2345', null)).not.toThrow()
  })
})

describe('signUpNotice', () => {
  it('says applied, with the amount when the friend gets one', () => {
    expect(signUpNotice({ status: 'ok', data: { friendRewardCents: 500, currency: 'EUR' } })).toEqual({
      tone: 'success',
      key: 'referrals:signUp.appliedWithReward',
      amountCents: 500,
      currency: 'EUR',
    })
    expect(signUpNotice({ status: 'ok', data: { friendRewardCents: 0, currency: 'EUR' } })).toEqual({
      tone: 'success',
      key: 'referrals:signUp.applied',
    })
  })

  it('is silent when the feature is off', () => {
    expect(signUpNotice({ status: 'off' })).toBeNull()
  })

  it('names a known refusal and falls back to the soft failure', () => {
    expect(signUpNotice({ status: 'error', fnCode: 'referral.notEligible', httpStatus: 409 })).toEqual({
      tone: 'soft',
      key: 'errors:referral.notEligible',
    })
    expect(signUpNotice({ status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 })).toEqual({
      tone: 'soft',
      key: 'referrals:signUp.failed',
    })
  })
})
