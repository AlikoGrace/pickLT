import { NextRequest, NextResponse } from 'next/server'

import { forwardStripeEvent } from '@/lib/payouts-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * POST /api/stripe/webhook
 *
 * Where Stripe posts Connect events for mover payouts (plan
 * `pickltmobile/.agent/plans/payouts/0.master.md` §12). Public by design:
 * Stripe holds no session. Nothing is trusted or read here. The body is taken
 * as raw text (parsing and re-serialising it would break the signature) and
 * handed, with the `Stripe-Signature` header, to the `payouts` function under
 * the server key; the function verifies the signature with its own secret and
 * is idempotent on the event id.
 *
 *   200  the function accepted the event
 *   400  no signature header, an empty body, or the function refused or failed
 *        (Stripe retries anything that is not 2xx)
 */
export async function POST(req: NextRequest) {
  const signature = req.headers.get('stripe-signature')
  if (!signature) {
    return NextResponse.json({ ok: false, error: 'Missing Stripe-Signature header' }, { status: 400 })
  }
  const raw = await req.text()
  if (!raw) {
    return NextResponse.json({ ok: false, error: 'Empty body' }, { status: 400 })
  }

  const reply = await forwardStripeEvent(raw, signature)
  if (!reply.ok) {
    console.error('stripe webhook: payouts refused the event:', reply.httpStatus, reply.body.fnCode ?? reply.body.error)
    return NextResponse.json({ ok: false }, { status: 400 })
  }
  return NextResponse.json({ ok: true, handled: reply.body.handled === true })
}
