import { NextResponse } from 'next/server'
import type { TFunction } from 'i18next'

import { REFERRAL_OFF, referralErrorKey, type ReferralResult } from '@/lib/referrals'

/** `{ error, fnCode }` with the function's status, the shape the pages translate from. */
export function referralRefusal(t: TFunction, fnCode: string, status: number): NextResponse {
  return NextResponse.json({ error: t(referralErrorKey(fnCode, 'errors:generic.internal')), fnCode }, { status })
}

/** A result of `lib/referrals-server` as this site's answer. Off is 403 `referral.off`. */
export function referralResponse<T extends object>(t: TFunction, result: ReferralResult<T>): NextResponse {
  if (result.status === 'ok') return NextResponse.json({ ok: true, ...result.data })
  if (result.status === 'off') return referralRefusal(t, REFERRAL_OFF, 403)
  return referralRefusal(t, result.fnCode, result.httpStatus)
}
