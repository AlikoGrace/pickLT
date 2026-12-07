import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `POST /api/mover/payouts` (plan payouts/0, §12): the signed-in mover's door
 * to the `payouts` function. A session is required, only the seven mover
 * actions get through, each with the fields the contract lists and nothing
 * else, the channel is named by the server, and the execution goes out AS THE
 * MOVER (a JWT minted for the session's user), never with the server key.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT = 'https://appwrite.test/v1'
  process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID = 'proj'
  delete process.env.NEXT_PUBLIC_FUNCTION_PAYOUTS
})

const h = vi.hoisted(() => ({
  userId: null as string | null,
  answer: { responseStatusCode: 200, responseBody: '{"ok":true}' } as { responseStatusCode: number; responseBody: string },
  adminExec: vi.fn(),
  userExec: vi.fn(),
  createJWT: vi.fn(),
}))

vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => h.userId }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/appwrite-server', () => ({
  createAdminClient: () => ({ functions: { createExecution: h.adminExec }, users: { createJWT: h.createJWT } }),
}))
vi.mock('node-appwrite', () => {
  class Client {
    jwt = ''
    setEndpoint() {
      return this
    }
    setProject() {
      return this
    }
    setJWT(jwt: string) {
      this.jwt = jwt
      return this
    }
  }
  class Functions {
    constructor(readonly client: Client) {}
    createExecution(params: unknown) {
      return h.userExec(params, this.client.jwt)
    }
  }
  return { Client, Functions, ExecutionMethod: { POST: 'POST' } }
})

import { POST } from '../payouts/route'

const INSTALL = 'install-id-0123456789abcdef'

function request(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/api/mover/payouts', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

const answer = (status: number, body: unknown) => {
  h.answer = { responseStatusCode: status, responseBody: typeof body === 'string' ? body : JSON.stringify(body) }
}

/** The body the function was executed with. */
const sent = () => JSON.parse(h.userExec.mock.calls[0][0].body)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.userId = 'user_1'
  answer(200, { ok: true })
  h.adminExec.mockReset().mockImplementation(async () => h.answer)
  h.userExec.mockReset().mockImplementation(async () => h.answer)
  h.createJWT.mockReset().mockImplementation(async ({ userId }: { userId: string }) => ({ jwt: `jwt-for-${userId}` }))
})

describe('POST /api/mover/payouts: who may call', () => {
  it('needs a session, and calls nothing without one', async () => {
    h.userId = null
    const res = await POST(request({ action: 'status' }))
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ ok: false, fnCode: 'api.unauthorized' })
    expect(h.createJWT).not.toHaveBeenCalled()
    expect(h.userExec).not.toHaveBeenCalled()
    expect(h.adminExec).not.toHaveBeenCalled()
  })

  it('executes as the mover (a short JWT for the session user), never with the server key', async () => {
    const res = await POST(request({ action: 'status' }))
    expect(res.status).toBe(200)
    expect(h.createJWT).toHaveBeenCalledWith({ userId: 'user_1', duration: 60 })
    expect(h.userExec).toHaveBeenCalledTimes(1)
    const [params, jwt] = h.userExec.mock.calls[0]
    expect(jwt).toBe('jwt-for-user_1')
    expect(params).toMatchObject({ functionId: 'payouts', async: false, method: 'POST' })
    expect(h.adminExec).not.toHaveBeenCalled()
  })
})

describe('POST /api/mover/payouts: which actions', () => {
  it.each(['status', 'onboard', 'challenge', 'withdraw', 'dashboard', 'retry', 'list'])('lets %s through', async (action) => {
    const res = await POST(request({ action }))
    expect(res.status).toBe(200)
    expect(sent().action).toBe(action)
  })

  it.each([
    ['stripe_event', { action: 'stripe_event', raw: '{}', signature: 't=1,v1=x' }],
    ['an unknown action', { action: 'reconcile' }],
    ['no action', {}],
    ['a non-string action', { action: ['status'] }],
    ['a body that is not JSON', 'not json'],
    ['an array body', [{ action: 'status' }]],
  ])('refuses %s without calling the function', async (_name, body) => {
    const res = await POST(request(body))
    expect(res.status).toBe(400)
    expect((await res.json()).ok).toBe(false)
    expect(h.createJWT).not.toHaveBeenCalled()
    expect(h.userExec).not.toHaveBeenCalled()
    expect(h.adminExec).not.toHaveBeenCalled()
  })
})

describe('POST /api/mover/payouts: what is passed on', () => {
  it('status: refresh', async () => {
    await POST(request({ action: 'status', refresh: true }))
    expect(sent()).toEqual({ action: 'status', refresh: true })
  })

  it('onboard: the platform is web, whatever the browser says', async () => {
    await POST(request({ action: 'onboard', platform: 'app' }))
    expect(sent()).toEqual({ action: 'onboard', platform: 'web' })
  })

  it('challenge: purpose and amount, unchanged', async () => {
    await POST(request({ action: 'challenge', purpose: 'payout', amountCents: 18701 }))
    expect(sent()).toEqual({ action: 'challenge', purpose: 'payout', amountCents: 18701 })
    h.userExec.mockClear()
    await POST(request({ action: 'challenge', purpose: 'bank_dashboard' }))
    expect(sent()).toEqual({ action: 'challenge', purpose: 'bank_dashboard' })
  })

  it('withdraw: challenge id and code unchanged, via is web, whatever the browser says', async () => {
    await POST(request({ action: 'withdraw', challengeId: 'ch_1', code: '012345', via: 'app' }))
    expect(sent()).toEqual({ action: 'withdraw', challengeId: 'ch_1', code: '012345', via: 'web' })
  })

  it('dashboard and retry: their own fields', async () => {
    await POST(request({ action: 'dashboard', challengeId: 'ch_2', code: '654321' }))
    expect(sent()).toEqual({ action: 'dashboard', challengeId: 'ch_2', code: '654321' })
    h.userExec.mockClear()
    await POST(request({ action: 'retry', payoutId: 'po_1' }))
    expect(sent()).toEqual({ action: 'retry', payoutId: 'po_1' })
  })

  it('drops every field the contract does not list for the action', async () => {
    await POST(
      request({
        action: 'list',
        raw: '{}',
        signature: 'x',
        userId: 'someone_else',
        moverProfileId: 'mp_9',
        amountCents: 1,
        destination: 'acct_evil',
      }),
    )
    expect(sent()).toEqual({ action: 'list' })
    h.userExec.mockClear()
    await POST(request({ action: 'withdraw', challengeId: 'ch_1', code: '012345', amountCents: 999999, iban: 'DE00' }))
    expect(sent()).toEqual({ action: 'withdraw', challengeId: 'ch_1', code: '012345', via: 'web' })
  })

  it("hands on the browser's install id for the device gate, and the caller's user agent", async () => {
    await POST(request({ action: 'status' }, { 'x-picklt-install': INSTALL, 'user-agent': 'TestBrowser/1.0' }))
    expect(sent()).toEqual({ action: 'status', 'x-picklt-install': INSTALL })
    expect(h.userExec.mock.calls[0][0].headers).toMatchObject({
      'content-type': 'application/json',
      'user-agent': 'TestBrowser/1.0',
    })
    h.userExec.mockClear()
    await POST(request({ action: 'status' }, { 'x-picklt-install': 'short' }))
    expect(sent()).toEqual({ action: 'status' })
  })
})

describe("POST /api/mover/payouts: the function's answer", () => {
  it('passes a success through as it is', async () => {
    const body = { ok: true, enabled: true, withdrawableCents: 18701, pendingCents: 6000, refusal: null }
    answer(200, body)
    const res = await POST(request({ action: 'status' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(body)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('passes a refusal through with its status, code and params', async () => {
    answer(403, { ok: false, error: 'on hold', fnCode: 'payout.onHold', fnParams: { until: '2026-12-09T12:00:00.000Z' } })
    const res = await POST(request({ action: 'withdraw', challengeId: 'ch_1', code: '012345' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      ok: false,
      error: 'on hold',
      fnCode: 'payout.onHold',
      fnParams: { until: '2026-12-09T12:00:00.000Z' },
    })
  })

  it('a refusal answered with 200 is still a refusal', async () => {
    answer(200, { ok: false, fnCode: 'otp.invalid' })
    const res = await POST(request({ action: 'withdraw', challengeId: 'ch_1', code: '000000' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ ok: false, fnCode: 'otp.invalid' })
  })

  it('an unreadable answer or a failed execution is a 502 with a generic code', async () => {
    answer(500, 'boom')
    let res = await POST(request({ action: 'status' }))
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ ok: false, fnCode: 'generic.unexpected' })

    h.userExec.mockRejectedValueOnce(new Error('network'))
    res = await POST(request({ action: 'status' }))
    expect(res.status).toBe(502)

    h.createJWT.mockRejectedValueOnce(new Error('no such user'))
    res = await POST(request({ action: 'status' }))
    expect(res.status).toBe(502)
    expect(h.adminExec).not.toHaveBeenCalled()
  })

  it('never logs the payload (it can carry the one-time code)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.userExec.mockRejectedValueOnce(new Error('network'))
    await POST(request({ action: 'withdraw', challengeId: 'ch_1', code: '424242' }))
    expect(JSON.stringify(spy.mock.calls)).not.toContain('424242')
  })
})
