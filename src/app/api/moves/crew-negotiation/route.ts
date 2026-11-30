import { NextRequest, NextResponse } from 'next/server'

import { createAdminClient } from '@/lib/appwrite-server'
import { getSessionUserId } from '@/lib/auth-session'
import { clientCrewAction } from '@/lib/crew-negotiation-server'
import { getTranslations } from '@/lib/i18n-server'
import { POST as offerDecision } from '@/app/api/moves/offer-decision/route'

/**
 * POST /api/moves/crew-negotiation
 *
 * The client's side of the crew negotiation on a higher price (plan crew/3,
 * part 2). Web port of acceptmove's `crewOptions` / `crewAsk` / `crewRespond`.
 *
 * Body: `{ moveId, action: 'options' }`, `{ moveId, action: 'ask', crew }` or
 * `{ moveId, action: 'respond', decision: 'accept' | 'original' | 'search' }`.
 * `original` confirms the higher price and `search` declines it, exactly like
 * `/api/moves/offer-decision`.
 */
export async function POST(req: NextRequest) {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    if (body.action !== 'options' && body.action !== 'ask' && body.action !== 'respond') {
      return NextResponse.json({ ok: false, fnCode: 'generic.badRequest' }, { status: 400 })
    }
    if (body.action === 'respond' && (body.decision === 'original' || body.decision === 'search')) {
      return offerDecision({
        json: async () => ({ moveId: body.moveId, decision: body.decision === 'original' ? 'accept' : 'decline' }),
      } as unknown as NextRequest)
    }
    const { databases } = createAdminClient()
    const reply = await clientCrewAction(databases, userId, body)
    const fnCode = typeof reply.body.fnCode === 'string' ? reply.body.fnCode : null
    return NextResponse.json(fnCode ? { ...reply.body, error: t(`errors:${fnCode}`) } : reply.body, { status: reply.status })
  } catch (err) {
    console.error('POST /api/moves/crew-negotiation error:', err)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
