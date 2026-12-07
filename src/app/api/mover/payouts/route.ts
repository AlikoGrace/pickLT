import { NextRequest, NextResponse } from 'next/server'

import { getSessionUserId } from '@/lib/auth-session'
import { INSTALL_KEY, installIdFrom } from '@/lib/device-gate'
import { getTranslations } from '@/lib/i18n-server'
import { PAYOUT_ACTION_FIELDS, isPayoutAction } from '@/lib/payout-view'
import { callPayoutsAs } from '@/lib/payouts-server'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * POST /api/mover/payouts  `{ action, ... }`
 *
 * The signed-in mover's door to the `payouts` function (plan
 * `pickltmobile/.agent/plans/payouts/0.master.md` §12): `status`, `onboard`,
 * `challenge`, `withdraw`, `dashboard`, `retry`, `list`. Everything is decided
 * by the function; this route only
 *
 *   - requires the session cookie and executes as that user (never the server
 *     key), so the function sees the mover in `x-appwrite-user-id`;
 *   - lets through the seven actions above and, for each, only the fields the
 *     contract lists. `stripe_event` is not reachable from here;
 *   - names the channel itself (`via: 'web'`, `platform: 'web'`);
 *   - hands on this browser's install id for the function's device gate.
 *
 * The answer is the function's own: its JSON and its status
 * (`{ ok: false, error, fnCode, fnParams? }` on a refusal).
 */
export async function POST(req: NextRequest) {
  const { t } = await getTranslations()
  const userId = await getSessionUserId()
  if (!userId) {
    return NextResponse.json(
      { ok: false, error: t('errors:auth.unauthorized'), fnCode: 'api.unauthorized' },
      { status: 401 },
    )
  }

  const body: unknown = await req.json().catch(() => null)
  const input = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const action = input.action
  if (!isPayoutAction(action)) {
    return NextResponse.json(
      { ok: false, error: 'Unknown action', fnCode: 'generic.badRequest' },
      { status: 400 },
    )
  }

  const payload: Record<string, unknown> = { action }
  for (const field of PAYOUT_ACTION_FIELDS[action]) {
    if (input[field] !== undefined) payload[field] = input[field]
  }
  if (action === 'onboard') payload.platform = 'web'
  if (action === 'withdraw') payload.via = 'web'
  const installId = installIdFrom(req)
  if (installId) payload[INSTALL_KEY] = installId

  // The function runs behind this server: pass on who is really asking, for
  // the payout row's trail.
  const headers: Record<string, string> = {}
  const userAgent = req.headers.get('user-agent')
  if (userAgent) headers['user-agent'] = userAgent.slice(0, 255)
  const forwardedFor = req.headers.get('x-forwarded-for')
  if (forwardedFor) headers['x-forwarded-for'] = forwardedFor.slice(0, 255)

  const reply = await callPayoutsAs(userId, payload, headers)
  return NextResponse.json(reply.body, { status: reply.httpStatus, headers: { 'Cache-Control': 'no-store' } })
}
