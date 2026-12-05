import { NextRequest, NextResponse } from 'next/server'

import { getSessionUserId } from '@/lib/auth-session'
import { getTranslations } from '@/lib/i18n-server'
import { normalizeCode } from '@/lib/referral-rules'
import { applyReferralCode } from '@/lib/referrals-server'
import { referralRefusal, referralResponse } from '../respond'

/**
 * POST /api/referrals/apply
 *
 * The signed-in user, as the friend, uses a referral code. Called once by the
 * auth context right after a new account's first sync. The function decides
 * everything (audience, campaign, window); a refusal comes back as `fnCode`.
 *
 * Body: { code: string }
 */
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  const userId = await getSessionUserId()
  if (!userId) {
    return NextResponse.json({ error: t('errors:auth.unauthorized'), fnCode: 'api.unauthorized' }, { status: 401 })
  }
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null
  const code = normalizeCode(body?.code)
  if (!code) return referralRefusal(t, 'referral.invalidCode', 404)
  return referralResponse(t, await applyReferralCode(userId, code))
}
