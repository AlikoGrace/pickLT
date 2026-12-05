import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The three `/api/referrals/*` routes: who may call them, what is refused
 * before the function is reached, and that the function's `fnCode` is passed on.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_USERS = 'users'
})

const h = vi.hoisted(() => ({
  userId: 'user_1' as string | null,
  userType: 'client' as string | null,
  userMissing: false,
  peek: vi.fn(),
  getCode: vi.fn(),
  apply: vi.fn(),
}))

vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => h.userId }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/appwrite-server', () => ({
  withRetry: (fn: () => unknown) => fn(),
  createAdminClient: () => ({
    databases: {
      getDocument: async () => {
        if (h.userMissing) throw new Error('not found')
        return { userType: h.userType }
      },
    },
  }),
}))
vi.mock('@/lib/referrals-server', () => ({
  peekReferral: h.peek,
  getReferralCode: h.getCode,
  applyReferralCode: h.apply,
}))

import { POST as applyRoute } from '../apply/route'
import { GET as codeRoute } from '../code/route'
import { GET as peekRoute } from '../peek/route'

const get = (path: string) => new NextRequest(`http://localhost${path}`)
const post = (body: unknown) =>
  new NextRequest('http://localhost/api/referrals/apply', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

const CODE_INFO = { code: 'ABCD2345', campaign: null, stats: { joined: 0, qualified: 0, rewarded: 0 } }

beforeEach(() => {
  h.userId = 'user_1'
  h.userType = 'client'
  h.userMissing = false
  h.peek.mockReset().mockResolvedValue({ status: 'ok', data: { audience: 'client', campaign: null } })
  h.getCode.mockReset().mockResolvedValue({ status: 'ok', data: CODE_INFO })
  h.apply.mockReset().mockResolvedValue({ status: 'ok', data: { friendRewardCents: 500, currency: 'EUR' } })
})

describe('GET /api/referrals/peek', () => {
  it('is public and normalises the code', async () => {
    h.userId = null
    const res = await peekRoute(get('/api/referrals/peek?code=abcd-2345'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, audience: 'client', campaign: null })
    expect(h.peek).toHaveBeenCalledWith('ABCD2345')
  })

  it('answers 404 for something that cannot be a code, without calling the function', async () => {
    for (const path of ['/api/referrals/peek', '/api/referrals/peek?code=', '/api/referrals/peek?code=ABC', '/api/referrals/peek?code=ABCD234O']) {
      const res = await peekRoute(get(path))
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'errors:referral.invalidCode', fnCode: 'referral.invalidCode' })
    }
    expect(h.peek).not.toHaveBeenCalled()
  })

  it('passes on off and a refusal', async () => {
    h.peek.mockResolvedValueOnce({ status: 'off' })
    let res = await peekRoute(get('/api/referrals/peek?code=ABCD2345'))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'errors:referral.off', fnCode: 'referral.off' })

    h.peek.mockResolvedValueOnce({ status: 'error', fnCode: 'referral.invalidCode', httpStatus: 404 })
    res = await peekRoute(get('/api/referrals/peek?code=ABCD2345'))
    expect(res.status).toBe(404)
    expect((await res.json()).fnCode).toBe('referral.invalidCode')

    h.peek.mockResolvedValueOnce({ status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 })
    res = await peekRoute(get('/api/referrals/peek?code=ABCD2345'))
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'errors:generic.internal', fnCode: 'generic.unexpected' })
  })
})

describe('GET /api/referrals/code', () => {
  it('needs a session', async () => {
    h.userId = null
    const res = await codeRoute(get('/api/referrals/code?audience=client'))
    expect(res.status).toBe(401)
    expect((await res.json()).fnCode).toBe('api.unauthorized')
    expect(h.getCode).not.toHaveBeenCalled()
  })

  it('refuses a missing or unknown audience', async () => {
    expect((await codeRoute(get('/api/referrals/code'))).status).toBe(400)
    expect((await codeRoute(get('/api/referrals/code?audience=admin'))).status).toBe(400)
    expect(h.getCode).not.toHaveBeenCalled()
  })

  it("returns the caller's code for the audience of their account", async () => {
    const res = await codeRoute(get('/api/referrals/code?audience=client'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, ...CODE_INFO })
    expect(h.getCode).toHaveBeenCalledWith('user_1', 'client')

    h.userType = 'mover'
    expect((await codeRoute(get('/api/referrals/code?audience=mover'))).status).toBe(200)
    expect(h.getCode).toHaveBeenLastCalledWith('user_1', 'mover')
  })

  it('refuses the other side, and an admin, before the function is reached', async () => {
    for (const [userType, audience] of [['client', 'mover'], ['mover', 'client'], ['admin', 'client'], ['admin', 'mover']]) {
      h.userType = userType
      const res = await codeRoute(get(`/api/referrals/code?audience=${audience}`))
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'errors:referral.wrongApp', fnCode: 'referral.wrongApp' })
    }
    expect(h.getCode).not.toHaveBeenCalled()
  })

  it('answers 404 when the account has no users row', async () => {
    h.userMissing = true
    const res = await codeRoute(get('/api/referrals/code?audience=client'))
    expect(res.status).toBe(404)
    expect((await res.json()).fnCode).toBe('referral.noAccount')
  })

  it('passes on off', async () => {
    h.getCode.mockResolvedValueOnce({ status: 'off' })
    const res = await codeRoute(get('/api/referrals/code?audience=client'))
    expect(res.status).toBe(403)
    expect((await res.json()).fnCode).toBe('referral.off')
  })
})

describe('POST /api/referrals/apply', () => {
  it('needs a session', async () => {
    h.userId = null
    const res = await applyRoute(post({ code: 'ABCD2345' }))
    expect(res.status).toBe(401)
    expect(h.apply).not.toHaveBeenCalled()
  })

  it('applies a normalised code for the signed-in user', async () => {
    const res = await applyRoute(post({ code: 'abcd 2345' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, friendRewardCents: 500, currency: 'EUR' })
    expect(h.apply).toHaveBeenCalledWith('user_1', 'ABCD2345')
  })

  it('answers 404 for a bad code or body, without calling the function', async () => {
    for (const body of [{ code: 'nope' }, { code: 12345678 }, {}, 'not json']) {
      const res = await applyRoute(post(body))
      expect(res.status).toBe(404)
      expect((await res.json()).fnCode).toBe('referral.invalidCode')
    }
    expect(h.apply).not.toHaveBeenCalled()
  })

  it('passes on the refusal and off', async () => {
    h.apply.mockResolvedValueOnce({ status: 'error', fnCode: 'referral.notEligible', httpStatus: 409 })
    let res = await applyRoute(post({ code: 'ABCD2345' }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'errors:referral.notEligible', fnCode: 'referral.notEligible' })

    h.apply.mockResolvedValueOnce({ status: 'off' })
    res = await applyRoute(post({ code: 'ABCD2345' }))
    expect(res.status).toBe(403)
    expect((await res.json()).fnCode).toBe('referral.off')
  })
})
