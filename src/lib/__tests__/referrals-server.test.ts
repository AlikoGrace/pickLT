import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `lib/referrals-server`: which client each call goes out with (the server key
 * for `peek`, a JWT minted for the signed-in user for `getcode` and `apply`)
 * and how the function's answer is mapped. Appwrite is mocked throughout.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT = 'https://appwrite.test/v1'
  process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID = 'proj'
})

const h = vi.hoisted(() => ({
  answer: { responseStatusCode: 200, responseBody: '{}' } as { responseStatusCode: number; responseBody: string },
  adminExec: vi.fn(),
  userExec: vi.fn(),
  createJWT: vi.fn(),
  jwtClients: [] as string[],
}))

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
      h.jwtClients.push(jwt)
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

import { applyReferralCode, getReferralCode, peekReferral } from '../referrals-server'

const answer = (status: number, body: unknown) => {
  h.answer = { responseStatusCode: status, responseBody: typeof body === 'string' ? body : JSON.stringify(body) }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.jwtClients = []
  h.adminExec.mockReset().mockImplementation(async () => h.answer)
  h.userExec.mockReset().mockImplementation(async () => h.answer)
  h.createJWT.mockReset().mockImplementation(async ({ userId }: { userId: string }) => ({ jwt: `jwt-for-${userId}` }))
})

describe('peekReferral', () => {
  it('executes with the server key and no user', async () => {
    answer(200, { ok: true, audience: 'mover', campaign: null })
    expect(await peekReferral('ABCD2345')).toEqual({ status: 'ok', data: { audience: 'mover', campaign: null } })
    expect(h.createJWT).not.toHaveBeenCalled()
    expect(h.userExec).not.toHaveBeenCalled()
    expect(h.adminExec).toHaveBeenCalledTimes(1)
    const params = h.adminExec.mock.calls[0][0]
    expect(params).toMatchObject({ functionId: 'referrals', async: false, method: 'POST' })
    expect(JSON.parse(params.body)).toEqual({ action: 'peek', code: 'ABCD2345' })
  })

  it('maps off, a refusal and a thrown execution', async () => {
    answer(403, { error: 'off', fnCode: 'referral.off' })
    expect(await peekReferral('ABCD2345')).toEqual({ status: 'off' })

    answer(404, { error: 'no', fnCode: 'referral.invalidCode' })
    expect(await peekReferral('ABCD2345')).toEqual({ status: 'error', fnCode: 'referral.invalidCode', httpStatus: 404 })

    h.adminExec.mockRejectedValueOnce(new Error('function not found'))
    expect(await peekReferral('ABCD2345')).toEqual({ status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 })
  })
})

describe('getReferralCode', () => {
  it('executes as the signed-in user through a short-lived JWT', async () => {
    answer(200, { ok: true, code: 'ABCD2345', campaign: null, stats: { joined: 1, qualified: 0, rewarded: 0 } })
    const result = await getReferralCode('user_1', 'client')
    expect(result).toEqual({
      status: 'ok',
      data: { code: 'ABCD2345', campaign: null, stats: { joined: 1, qualified: 0, rewarded: 0 }, progress: [] },
    })
    expect(h.createJWT).toHaveBeenCalledWith({ userId: 'user_1', duration: 60 })
    expect(h.jwtClients).toEqual(['jwt-for-user_1'])
    expect(h.adminExec).not.toHaveBeenCalled()
    const [params, jwt] = h.userExec.mock.calls[0]
    expect(jwt).toBe('jwt-for-user_1')
    expect(JSON.parse(params.body)).toEqual({ action: 'getcode', audience: 'client' })
  })

  it('is an error, with no execution, when the JWT cannot be minted', async () => {
    h.createJWT.mockRejectedValueOnce(new Error('missing scope'))
    expect(await getReferralCode('user_1', 'mover')).toEqual({ status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 })
    expect(h.userExec).not.toHaveBeenCalled()
  })
})

describe('applyReferralCode', () => {
  it('executes as the friend and reads the reward', async () => {
    answer(200, { ok: true, status: 'pending', friendRewardCents: 500, currency: 'EUR' })
    expect(await applyReferralCode('friend_1', 'ABCD2345')).toEqual({
      status: 'ok',
      data: { friendRewardCents: 500, currency: 'EUR' },
    })
    const [params, jwt] = h.userExec.mock.calls[0]
    expect(jwt).toBe('jwt-for-friend_1')
    expect(JSON.parse(params.body)).toEqual({ action: 'apply', code: 'ABCD2345' })
    expect(h.adminExec).not.toHaveBeenCalled()
  })

  it('maps the refusals and off', async () => {
    answer(409, { error: 'x', fnCode: 'referral.alreadyApplied' })
    expect(await applyReferralCode('friend_1', 'ABCD2345')).toEqual({
      status: 'error',
      fnCode: 'referral.alreadyApplied',
      httpStatus: 409,
    })
    answer(403, { error: 'x', fnCode: 'referral.off' })
    expect(await applyReferralCode('friend_1', 'ABCD2345')).toEqual({ status: 'off' })
    answer(401, { error: 'x', fnCode: 'api.unauthorized' })
    expect(await applyReferralCode('friend_1', 'ABCD2345')).toEqual({ status: 'error', fnCode: 'api.unauthorized', httpStatus: 401 })
  })
})
