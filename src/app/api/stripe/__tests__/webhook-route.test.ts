import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `POST /api/stripe/webhook` (plan payouts/0, §12): Stripe's events for mover
 * payouts. The route forwards the body byte for byte, with the signature
 * header, to the `payouts` function under the server key. It verifies nothing
 * itself and holds no session.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT = 'https://appwrite.test/v1'
  process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID = 'proj'
  delete process.env.NEXT_PUBLIC_FUNCTION_PAYOUTS
})

const h = vi.hoisted(() => ({
  answer: { responseStatusCode: 200, responseBody: '{"ok":true,"handled":true}' } as {
    responseStatusCode: number
    responseBody: string
  },
  adminExec: vi.fn(),
  createJWT: vi.fn(),
  session: vi.fn(),
}))

vi.mock('@/lib/appwrite-server', () => ({
  createAdminClient: () => ({ functions: { createExecution: h.adminExec }, users: { createJWT: h.createJWT } }),
}))
vi.mock('@/lib/auth-session', () => ({ getSessionUserId: h.session }))

import * as route from '../webhook/route'

const { POST } = route
const SIGNATURE = 't=1765022400,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd'

function request(body: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/api/stripe/webhook', { method: 'POST', headers, body })
}

const answer = (status: number, body: unknown) => {
  h.answer = { responseStatusCode: status, responseBody: typeof body === 'string' ? body : JSON.stringify(body) }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  answer(200, { ok: true, handled: true })
  h.adminExec.mockReset().mockImplementation(async () => h.answer)
  h.createJWT.mockReset()
  h.session.mockReset()
})

describe('POST /api/stripe/webhook', () => {
  it('forwards the raw body unchanged, with the signature, under the server key', async () => {
    // Odd spacing, key order, an escape and a non-ASCII character: anything a
    // JSON round trip would rewrite, which would break the signature.
    const raw = '{\n  "id": "evt_1",   "type":"payout.paid",\n  "data": {"object": {"amount": 18701.0, "name": "M\\u00fcller GmbH é"}}\n}\n'
    const res = await POST(request(raw, { 'stripe-signature': SIGNATURE, 'content-type': 'application/json' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, handled: true })

    expect(h.adminExec).toHaveBeenCalledTimes(1)
    const params = h.adminExec.mock.calls[0][0]
    expect(params).toMatchObject({ functionId: 'payouts', async: false, method: 'POST' })
    const sent = JSON.parse(params.body)
    expect(sent).toEqual({ action: 'stripe_event', raw, signature: SIGNATURE })
    expect(sent.raw).toBe(raw)
  })

  it('holds no session and mints no user token', async () => {
    await POST(request('{"id":"evt_1"}', { 'stripe-signature': SIGNATURE }))
    expect(h.session).not.toHaveBeenCalled()
    expect(h.createJWT).not.toHaveBeenCalled()
  })

  it('forwards a body that is not JSON as it is (the function decides)', async () => {
    const res = await POST(request('not json at all', { 'stripe-signature': SIGNATURE }))
    expect(res.status).toBe(200)
    expect(JSON.parse(h.adminExec.mock.calls[0][0].body).raw).toBe('not json at all')
  })

  it('refuses a request without a signature, without calling the function', async () => {
    const res = await POST(request('{"id":"evt_1","type":"payout.paid"}'))
    expect(res.status).toBe(400)
    expect(h.adminExec).not.toHaveBeenCalled()
  })

  it('refuses an empty body without calling the function', async () => {
    const res = await POST(request('', { 'stripe-signature': SIGNATURE }))
    expect(res.status).toBe(400)
    expect(h.adminExec).not.toHaveBeenCalled()
  })

  it.each([
    ['a bad signature', 400, { ok: false, error: 'bad signature', fnCode: 'api.unauthorized' }],
    ['ok: false with 200', 200, { ok: false }],
    ['a function error', 500, { ok: false, error: 'boom' }],
    ['an unreadable answer', 200, '<html>'],
  ])('answers 400 when the function replies with %s', async (_name, status, body) => {
    answer(status, body)
    const res = await POST(request('{"id":"evt_1"}', { 'stripe-signature': SIGNATURE }))
    expect(res.status).toBe(400)
    // Nothing of the function's reply is shown to the outside.
    expect(await res.json()).toEqual({ ok: false })
  })

  it('answers 400 when the execution itself fails, so Stripe retries', async () => {
    h.adminExec.mockRejectedValueOnce(new Error('network'))
    const res = await POST(request('{"id":"evt_1"}', { 'stripe-signature': SIGNATURE }))
    expect(res.status).toBe(400)
  })

  it('is POST only', () => {
    expect(Object.keys(route).filter((k) => /^(GET|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(k))).toEqual([])
  })

  it('is not behind the session middleware', () => {
    const middleware = fs.readFileSync(path.resolve(__dirname, '../../../../middleware.ts'), 'utf8')
    const list = middleware.slice(middleware.indexOf('const protectedRoutes'), middleware.indexOf('function isProtected'))
    expect(list).toContain("'/earnings'")
    expect(list).not.toMatch(/['"]\/api/)
    expect(list).not.toContain('stripe')
  })
})
