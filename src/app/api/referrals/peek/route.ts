import { NextRequest } from 'next/server'

import { getTranslations } from '@/lib/i18n-server'
import { normalizeCode } from '@/lib/referral-rules'
import { peekReferral } from '@/lib/referrals-server'
import { referralRefusal, referralResponse } from '../respond'

/**
 * GET /api/referrals/peek?code=
 *
 * Public: what an invite code stands for (audience and the running campaign,
 * nothing personal). Something that cannot be a code is answered 404 here,
 * without a function execution.
 */
export async function GET(request: NextRequest) {
  const { t } = await getTranslations()
  const code = normalizeCode(request.nextUrl.searchParams.get('code'))
  if (!code) return referralRefusal(t, 'referral.invalidCode', 404)
  return referralResponse(t, await peekReferral(code))
}
