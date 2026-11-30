import { NextRequest, NextResponse } from 'next/server'

import { createAdminClient } from '@/lib/appwrite-server'
import { moverCrewAction } from '@/lib/crew-negotiation-server'
import { getTranslations } from '@/lib/i18n-server'
import { isErrorResponse, requireVerifiedMover } from '@/lib/mover-auth'

/**
 * POST /api/mover/crew-negotiation
 *
 * The mover's side of the crew negotiation on a higher price (plan crew/3,
 * part 2). Web port of acceptmove's `crewStatus` / `crewAnswer`.
 *
 * Body: `{ negotiationId, action: 'status' }` or
 * `{ negotiationId, action: 'answer', decision: 'accept' | 'counter' | 'decline', crew? }`.
 */
export async function POST(req: NextRequest) {
  const { t } = await getTranslations()
  try {
    const auth = await requireVerifiedMover()
    if (isErrorResponse(auth)) return auth
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    if (body.action !== 'status' && body.action !== 'answer') {
      return NextResponse.json({ ok: false, fnCode: 'generic.badRequest' }, { status: 400 })
    }
    const { databases } = createAdminClient()
    const reply = await moverCrewAction(databases, auth.moverProfile as Record<string, unknown> & { $id: string }, body)
    const fnCode = typeof reply.body.fnCode === 'string' ? reply.body.fnCode : null
    return NextResponse.json(fnCode ? { ...reply.body, error: t(`errors:${fnCode}`) } : reply.body, { status: reply.status })
  } catch (err) {
    console.error('POST /api/mover/crew-negotiation error:', err)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
