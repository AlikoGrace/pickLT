/**
 * Server calls to the `referrals` Appwrite function (plan
 * `pickltmobile/.agent/plans/referrals/3.codes-and-sign-up.md`, "3a as built").
 *
 * The function knows its caller only through `x-appwrite-user-id`, which
 * Appwrite sets from the session or JWT an execution is made with; an API key
 * alone leaves it empty. This site's routes hold no Appwrite session (only the
 * signed `picklt_session` cookie), so the two calls made for a person mint a
 * one-minute JWT for the cookie's user with the admin key (`users.createJWT`)
 * and execute through a client carrying that JWT. `peek` has no caller and
 * goes out with the server key.
 */

import { Client, ExecutionMethod, Functions } from 'node-appwrite'

import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE, APPWRITE_ENDPOINT } from '@/lib/constants'
import {
  classifyReferralResponse,
  toApplied,
  toCodeInfo,
  toPeek,
  type ReferralApplied,
  type ReferralAudience,
  type ReferralCodeInfo,
  type ReferralPeek,
  type ReferralResult,
} from '@/lib/referrals'

/** Long enough for one synchronous execution, short enough to be useless if it leaks. */
const USER_JWT_SECONDS = 60

type Executor = Pick<Functions, 'createExecution'>

const FAILED = { status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 } as const

async function run<T>(
  getFunctions: () => Promise<Executor> | Executor,
  payload: Record<string, unknown>,
  pick: (obj: Record<string, unknown>) => T | null,
): Promise<ReferralResult<T>> {
  try {
    const functions = await getFunctions()
    const execution = await functions.createExecution({
      functionId: APPWRITE.FUNCTIONS.REFERRALS,
      body: JSON.stringify(payload),
      async: false,
      xpath: '/',
      method: ExecutionMethod.POST,
      headers: { 'content-type': 'application/json' },
    })
    return classifyReferralResponse(execution.responseStatusCode, execution.responseBody, pick)
  } catch (e) {
    console.error(`referrals: ${String(payload.action)} failed:`, e)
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

/** What a code stands for: its audience and the running campaign. Nothing personal. */
export function peekReferral(code: string): Promise<ReferralResult<ReferralPeek>> {
  return run(() => createAdminClient().functions, { action: 'peek', code }, toPeek)
}

/** The signed-in user's own code (made on the first call), campaign and counts. */
export function getReferralCode(userId: string, audience: ReferralAudience): Promise<ReferralResult<ReferralCodeInfo>> {
  return run(() => functionsAs(userId), { action: 'getcode', audience }, toCodeInfo)
}

/** The signed-in user, as the friend, uses someone's code. */
export function applyReferralCode(userId: string, code: string): Promise<ReferralResult<ReferralApplied>> {
  return run(() => functionsAs(userId), { action: 'apply', code }, toApplied)
}
