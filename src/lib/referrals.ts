/**
 * Referrals on the web, the pure part (plan
 * `pickltmobile/.agent/plans/referrals/3.codes-and-sign-up.md`, 3b): what the
 * `referrals` function answers, the code a sign-up carries, and the share
 * text. No SDK and no React here, so both the routes and the pages import it.
 */

import { normalizeCode, type CampaignView, type ReferralAudience, type ReferralStats } from '@/lib/referral-rules'

export type { CampaignView, ReferralAudience, ReferralStats }

/** The feature is switched off: every surface shows nothing. */
export const REFERRAL_OFF = 'referral.off'

/** fnCodes with their own sentence in the `errors` namespace. */
export const REFERRAL_ERROR_CODES = [
  'referral.off',
  'referral.invalidCode',
  'referral.alreadyApplied',
  'referral.wrongApp',
  'referral.noCampaign',
  'referral.notEligible',
  'referral.noAccount',
] as const

export type ReferralResult<T> =
  | { status: 'ok'; data: T }
  | { status: 'off' }
  | { status: 'error'; fnCode: string; httpStatus: number }

export interface ReferralPeek {
  audience: ReferralAudience
  campaign: CampaignView | null
}

/** A referral still on the way: completed moves of the moves it needs. No names. */
export interface ReferralProgress {
  done: number
  needed: number
}

/** The `progress` list of `getcode`, read defensively. */
export function progressOf(raw: unknown): ReferralProgress[] {
  if (!Array.isArray(raw)) return []
  const out: ReferralProgress[] = []
  for (const item of raw) {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const needed = typeof o.needed === 'number' && Number.isFinite(o.needed) ? Math.trunc(o.needed) : 0
    const done = typeof o.done === 'number' && Number.isFinite(o.done) ? Math.trunc(o.done) : 0
    if (needed >= 1) out.push({ done: Math.min(Math.max(0, done), needed), needed })
  }
  return out
}

export interface ReferralCodeInfo {
  code: string
  campaign: CampaignView | null
  stats: ReferralStats
  progress: ReferralProgress[]
}

export interface ReferralApplied {
  friendRewardCents: number
  currency: string
}

// ── Reading the function's answer ───────────────────────────────────────────

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const v: unknown = body ? JSON.parse(body) : null
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0)

export function isAudience(v: unknown): v is ReferralAudience {
  return v === 'client' || v === 'mover'
}

/** A campaign as the function sends it; anything unreadable is "no campaign". */
export function toCampaignView(raw: unknown): CampaignView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const c = raw as Record<string, unknown>
  return {
    currency: typeof c.currency === 'string' && c.currency ? c.currency : 'EUR',
    referrerRewardCents: count(c.referrerRewardCents),
    friendRewardCents: count(c.friendRewardCents),
    qualifyMoves: Math.max(1, count(c.qualifyMoves)),
    qualifyWithinDays: Math.max(1, count(c.qualifyWithinDays)),
    termsText: typeof c.termsText === 'string' && c.termsText.trim() ? c.termsText.trim() : null,
    endsAt: typeof c.endsAt === 'string' && c.endsAt ? c.endsAt : null,
  }
}

export function toPeek(obj: Record<string, unknown>): ReferralPeek | null {
  return isAudience(obj.audience) ? { audience: obj.audience, campaign: toCampaignView(obj.campaign) } : null
}

export function toCodeInfo(obj: Record<string, unknown>): ReferralCodeInfo | null {
  const code = normalizeCode(obj.code)
  if (!code) return null
  const s = (obj.stats && typeof obj.stats === 'object' ? obj.stats : {}) as Record<string, unknown>
  return {
    code,
    campaign: toCampaignView(obj.campaign),
    stats: { joined: count(s.joined), qualified: count(s.qualified), rewarded: count(s.rewarded) },
    progress: progressOf(obj.progress),
  }
}

export function toApplied(obj: Record<string, unknown>): ReferralApplied {
  return {
    friendRewardCents: count(obj.friendRewardCents),
    currency: typeof obj.currency === 'string' && obj.currency ? obj.currency : 'EUR',
  }
}

/**
 * One answer of the `referrals` function (or of this site's own
 * `/api/referrals/*` routes, which pass the same `{ error, fnCode }` on) as
 * ok, off, or an error with its fnCode. A 2xx whose body `pick` cannot read
 * is an error too.
 */
export function classifyReferralResponse<T>(
  status: number,
  body: string,
  pick: (obj: Record<string, unknown>) => T | null,
): ReferralResult<T> {
  const obj = parseObject(body)
  if (status >= 200 && status < 300 && obj && obj.ok !== false) {
    const data = pick(obj)
    return data ? { status: 'ok', data } : { status: 'error', fnCode: 'generic.unexpected', httpStatus: 502 }
  }
  const fnCode = typeof obj?.fnCode === 'string' && obj.fnCode ? obj.fnCode : 'generic.unexpected'
  if (fnCode === REFERRAL_OFF) return { status: 'off' }
  return { status: 'error', fnCode, httpStatus: status >= 400 && status < 600 ? status : 502 }
}

// i18n-keys: errors:referral.invalidCode, errors:referral.alreadyApplied, errors:referral.wrongApp
// i18n-keys: errors:referral.noCampaign, errors:referral.notEligible, errors:referral.noAccount, errors:referral.off
/** `errors:<fnCode>` for a referral code, else the fallback key. */
export function referralErrorKey(fnCode: string | null | undefined, fallback: string): string {
  return fnCode && (REFERRAL_ERROR_CODES as readonly string[]).includes(fnCode) ? `errors:${fnCode}` : fallback
}

// ── Accounts ────────────────────────────────────────────────────────────────

/**
 * The audience an account may ask a code for: a mover the mover code, a client
 * (or a legacy row with no type) the client code, an admin none.
 */
export function audienceOfUserType(userType: unknown): ReferralAudience | null {
  if (userType === 'mover') return 'mover'
  if (userType === 'client' || userType == null) return 'client'
  return null
}

// ── Links and share text ────────────────────────────────────────────────────

/** Where invite links point. The env overrides the production address. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://pick-lt.vercel.app').replace(/\/+$/, '')

export function inviteUrl(code: string): string {
  return `${SITE_URL}/invite/${code}`
}

/** The link that opens the code in the client or the mover app. */
export function appInviteUrl(audience: ReferralAudience, code: string): string {
  return `${audience === 'mover' ? 'pickltemover' : 'picklte'}://invite/${code}`
}

/** The sign-up page of that side, carrying the code when there is one. */
export function signUpHref(audience: ReferralAudience, code?: string | null): string {
  const params = new URLSearchParams()
  if (audience === 'mover') params.set('type', 'mover')
  if (code) params.set('ref', code)
  const qs = params.toString()
  return qs ? `/signup?${qs}` : '/signup'
}

// i18n-keys: referrals:invite.share.clientWithReward, referrals:invite.share.client, referrals:invite.share.mover
export function shareMessageKey(audience: ReferralAudience, campaign: CampaignView | null): string {
  if (audience === 'mover') return 'referrals:invite.share.mover'
  return campaign && campaign.friendRewardCents > 0
    ? 'referrals:invite.share.clientWithReward'
    : 'referrals:invite.share.client'
}

// i18n-keys: referrals:invite.offer.client, referrals:invite.offer.clientReferrerOnly, referrals:invite.offer.mover
export function offerKey(audience: ReferralAudience, campaign: CampaignView): string {
  if (audience === 'mover') return 'referrals:invite.offer.mover'
  return campaign.friendRewardCents > 0 ? 'referrals:invite.offer.client' : 'referrals:invite.offer.clientReferrerOnly'
}

// ── The code a sign-up carries ──────────────────────────────────────────────

/**
 * localStorage key of the code typed (or prefilled from `?ref=`) on the
 * sign-up page. It waits there for the first `sync-user`, like the pending
 * user type and country, so it survives the hosted Google redirect.
 */
export const PENDING_REFERRAL_KEY = 'picklt_pending_referral'

/** `?ref=` as a code: '' when absent or not a code. */
export function refParam(raw: string | null | undefined): string {
  return normalizeCode(raw ?? '')
}

type CodeStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserStore(): CodeStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** Keep what was typed when it is a code; anything else clears the stored one. */
export function storePendingReferral(raw: string, store: CodeStore | null = browserStore()): void {
  if (!store) return
  try {
    const code = normalizeCode(raw)
    if (code) store.setItem(PENDING_REFERRAL_KEY, code)
    else store.removeItem(PENDING_REFERRAL_KEY)
  } catch {
    /* storage unavailable: sign-up goes on without a code */
  }
}

export function readPendingReferral(store: CodeStore | null = browserStore()): string {
  if (!store) return ''
  try {
    return normalizeCode(store.getItem(PENDING_REFERRAL_KEY))
  } catch {
    return ''
  }
}

/** Read the stored code and drop it: it is offered to `apply` at most once. */
export function takePendingReferral(store: CodeStore | null = browserStore()): string {
  const code = readPendingReferral(store)
  try {
    store?.removeItem(PENDING_REFERRAL_KEY)
  } catch {
    /* nothing to drop */
  }
  return code
}

// ── The note after sign-up ──────────────────────────────────────────────────

export type ReferralNotice =
  | { tone: 'success'; key: 'referrals:signUp.applied' }
  | { tone: 'success'; key: 'referrals:signUp.appliedWithReward'; amountCents: number; currency: string }
  | { tone: 'soft'; key: string }

// i18n-keys: referrals:signUp.applied, referrals:signUp.appliedWithReward, referrals:signUp.failed
/** What the sign-up page says after `apply`: nothing when the feature is off. */
export function signUpNotice(result: ReferralResult<ReferralApplied>): ReferralNotice | null {
  if (result.status === 'off') return null
  if (result.status === 'error') return { tone: 'soft', key: referralErrorKey(result.fnCode, 'referrals:signUp.failed') }
  const { friendRewardCents, currency } = result.data
  return friendRewardCents > 0
    ? { tone: 'success', key: 'referrals:signUp.appliedWithReward', amountCents: friendRewardCents, currency }
    : { tone: 'success', key: 'referrals:signUp.applied' }
}
