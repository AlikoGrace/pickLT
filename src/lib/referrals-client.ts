/**
 * Browser calls to this site's `/api/referrals/*` routes (plan
 * `pickltmobile/.agent/plans/referrals/3.codes-and-sign-up.md`, 3b). The
 * routes answer like the function does (`{ error, fnCode }` and a status), so
 * the same classifier reads both.
 */

import {
  classifyReferralResponse,
  toApplied,
  toCodeInfo,
  type ReferralApplied,
  type ReferralAudience,
  type ReferralCodeInfo,
  type ReferralResult,
} from '@/lib/referrals'

const FAILED = { status: 'error', fnCode: 'generic.unexpected', httpStatus: 0 } as const

export async function fetchReferralCode(audience: ReferralAudience): Promise<ReferralResult<ReferralCodeInfo>> {
  try {
    const res = await fetch(`/api/referrals/code?audience=${audience}`, { cache: 'no-store' })
    return classifyReferralResponse(res.status, await res.text(), toCodeInfo)
  } catch {
    return FAILED
  }
}

export async function applyReferral(code: string): Promise<ReferralResult<ReferralApplied>> {
  try {
    const res = await fetch('/api/referrals/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    return classifyReferralResponse(res.status, await res.text(), toApplied)
  } catch {
    return FAILED
  }
}
