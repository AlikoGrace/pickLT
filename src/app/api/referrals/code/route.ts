import { NextRequest, NextResponse } from 'next/server'

import { createAdminClient, withRetry } from '@/lib/appwrite-server'
import { getSessionUserId } from '@/lib/auth-session'
import { APPWRITE } from '@/lib/constants'
import { getTranslations } from '@/lib/i18n-server'
import { audienceOfUserType, isAudience } from '@/lib/referrals'
import { getReferralCode } from '@/lib/referrals-server'
import { referralRefusal, referralResponse } from '../respond'

/**
 * GET /api/referrals/code?audience=client|mover
 *
 * The signed-in user's own referral code, the running campaign and their
 * counts. The audience has to be the one of the account (`users.userType`): a
 * client has no mover code and the other way round.
 */
export async function GET(request: NextRequest) {
  const { t } = await getTranslations()
  const userId = await getSessionUserId()
  if (!userId) {
    return NextResponse.json({ error: t('errors:auth.unauthorized'), fnCode: 'api.unauthorized' }, { status: 401 })
  }
  const audience = request.nextUrl.searchParams.get('audience')
  if (!isAudience(audience)) {
    return NextResponse.json({ error: 'audience must be client or mover' }, { status: 400 })
  }

  let userType: unknown
  try {
    const { databases } = createAdminClient()
    const doc = await withRetry(() => databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.USERS, userId))
    userType = doc.userType
  } catch {
    return referralRefusal(t, 'referral.noAccount', 404)
  }
  if (audienceOfUserType(userType) !== audience) return referralRefusal(t, 'referral.wrongApp', 403)

  return referralResponse(t, await getReferralCode(userId, audience))
}
