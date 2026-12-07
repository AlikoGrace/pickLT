/**
 * Server calls to the `payouts` Appwrite function (plan
 * `pickltmobile/.agent/plans/payouts/0.master.md` §12).
 *
 * A mover's own call (status, setup, code, withdraw, list) is executed AS THE
 * MOVER: the function knows its caller only through `x-appwrite-user-id`,
 * which Appwrite sets from the session or JWT an execution is made with. This
 * site's routes hold no Appwrite session (only the signed `picklt_session`
 * cookie), so a one-minute JWT is minted for the cookie's user and the
 * execution goes out through a client carrying that JWT, never the server key
 * (same way as `lib/referrals-server.ts`).
 *
 * A Stripe event has no caller: it is forwarded with the server key, which is
 * what tells the function the event came through this site. The function
 * checks Stripe's signature itself.
 */

import { Client, ExecutionMethod, Functions } from 'node-appwrite'

import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE, APPWRITE_ENDPOINT } from '@/lib/constants'

/** Long enough for one synchronous execution, short enough to be useless if it leaks. */
const USER_JWT_SECONDS = 60

type Executor = Pick<Functions, 'createExecution'>

export interface PayoutsReply {
  /** The function answered 2xx with `ok` not false. */
  ok: boolean
  /** The status this site answers with: the function's own, or 502 when it gave none worth passing on. */
  httpStatus: number
  /** The function's JSON reply (`{}` when it was not an object). */
  body: Record<string, unknown>
}

const FAILED: PayoutsReply = {
  ok: false,
  httpStatus: 502,
  body: { ok: false, error: 'The payouts service did not answer', fnCode: 'generic.unexpected' },
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** The function's status and body as this site's answer. */
export function classifyPayoutsResponse(status: number, text: string): PayoutsReply {
  const obj = parseObject(text)
  if (status >= 200 && status < 300 && obj && obj.ok !== false) return { ok: true, httpStatus: 200, body: obj }
  if (!obj) return FAILED
  const fnCode = typeof obj.fnCode === 'string' && obj.fnCode ? obj.fnCode : 'generic.unexpected'
  return {
    ok: false,
    // A refusal that came back 2xx (`ok: false`) is still a refusal.
    httpStatus: status >= 400 && status < 600 ? status : status >= 200 && status < 300 ? 400 : 502,
    body: { ...obj, ok: false, fnCode },
  }
}

async function run(
  getFunctions: () => Promise<Executor> | Executor,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<PayoutsReply> {
  try {
    const functions = await getFunctions()
    const execution = await functions.createExecution({
      functionId: APPWRITE.FUNCTIONS.PAYOUTS,
      body: JSON.stringify(payload),
      async: false,
      xpath: '/',
      method: ExecutionMethod.POST,
      headers: { ...headers, 'content-type': 'application/json' },
    })
    return classifyPayoutsResponse(execution.responseStatusCode, execution.responseBody)
  } catch (e) {
    // Never the payload: it can carry a one-time code or a signed Stripe event.
    console.error(`payouts: ${String(payload.action)} failed:`, e)
    return FAILED
  }
}

/** A Functions service that executes as `userId` (see the note at the top). */
async function functionsAs(userId: string): Promise<Executor> {
  const { users } = createAdminClient()
  const { jwt } = await users.createJWT({ userId, duration: USER_JWT_SECONDS })
  const client = new Client().setEndpoint(APPWRITE_ENDPOINT).setProject(APPWRITE.PROJECT_ID).setJWT(jwt)
  return new Functions(client)
}

/** One of the mover's own actions, executed as that mover. */
export function callPayoutsAs(
  userId: string,
  payload: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<PayoutsReply> {
  return run(() => functionsAs(userId), payload, headers)
}

/**
 * A Stripe event, exactly as it arrived: the raw body text and the
 * `Stripe-Signature` header, untouched, so the function can verify them.
 */
export function forwardStripeEvent(raw: string, signature: string): Promise<PayoutsReply> {
  return run(() => createAdminClient().functions, { action: 'stripe_event', raw, signature })
}
