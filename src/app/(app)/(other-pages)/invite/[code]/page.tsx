import type { Metadata } from 'next'
import Link from 'next/link'

import { formatMoney } from '@/lib/format'
import { getTranslations } from '@/lib/i18n-server'
import { normalizeCode } from '@/lib/referral-rules'
import { appInviteUrl, signUpHref, type ReferralPeek } from '@/lib/referrals'
import { peekReferral } from '@/lib/referrals-server'

/**
 * /invite/<CODE>: where a shared referral link lands (plan
 * `pickltmobile/.agent/plans/referrals/3.codes-and-sign-up.md`, 3b). Public.
 * A code that does not exist, the feature being off and a failed lookup all
 * show the same "not valid" notice with a plain way to sign up; none of them
 * is an error page.
 */

type Params = { params: Promise<{ code: string }> }

async function lookUp(rawCode: string): Promise<{ code: string; peek: ReferralPeek } | null> {
  let decoded = rawCode
  try {
    decoded = decodeURIComponent(rawCode)
  } catch {
    /* not an encoded value: read it as it is */
  }
  const code = normalizeCode(decoded)
  if (!code) return null
  try {
    const result = await peekReferral(code)
    return result.status === 'ok' ? { code, peek: result.data } : null
  } catch {
    return null
  }
}

// An invite page is for the person it was sent to, not for search results.
export async function generateMetadata(): Promise<Metadata> {
  return { robots: { index: false, follow: false } }
}

const PRIMARY =
  'flex w-full items-center justify-center rounded-xl bg-primary-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-primary-700'
const SECONDARY =
  'flex w-full items-center justify-center rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm font-medium text-neutral-900 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:hover:bg-neutral-700'

// i18n-keys: referrals:landing.client.title, referrals:landing.client.body
// i18n-keys: referrals:landing.mover.title, referrals:landing.mover.body
export default async function InvitePage({ params }: Params) {
  const [{ code: rawCode }, { t, locale }] = await Promise.all([params, getTranslations()])
  const found = await lookUp(rawCode)

  if (!found) {
    return (
      <div className="container py-16 sm:py-24">
        <div className="mx-auto max-w-md space-y-6 text-center">
          <h1 className="text-2xl font-semibold text-neutral-900 dark:text-white">{t('referrals:landing.invalid.title')}</h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-300">{t('referrals:landing.invalid.body')}</p>
          <Link href={signUpHref('client')} className={PRIMARY}>
            {t('referrals:landing.signUpPlain.cta')}
          </Link>
        </div>
      </div>
    )
  }

  const { code, peek } = found
  const { audience, campaign } = peek
  const rewarded = audience === 'client' && !!campaign && campaign.friendRewardCents > 0
  const rewardLine =
    rewarded && campaign
      ? t('referrals:landing.reward', {
          code,
          amount: formatMoney(campaign.friendRewardCents / 100, { currency: campaign.currency, locale, compact: true }),
        })
      : t('referrals:landing.plain', { code })

  return (
    <div className="container py-16 sm:py-24">
      <div className="mx-auto max-w-md space-y-6 text-center">
        <h1 className="text-2xl font-semibold text-neutral-900 dark:text-white">{t(`referrals:landing.${audience}.title`)}</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-300">{t(`referrals:landing.${audience}.body`)}</p>

        <div className="rounded-2xl border border-primary-100 bg-primary-50 p-5 dark:border-primary-800 dark:bg-primary-900/20">
          <p className="font-mono text-2xl font-semibold tracking-[0.3em] text-primary-700 dark:text-primary-300">{code}</p>
          <p className="mt-3 text-sm text-primary-700 dark:text-primary-300">{rewardLine}</p>
        </div>

        {campaign?.termsText ? (
          <p className="whitespace-pre-line text-left text-xs text-neutral-500 dark:text-neutral-400">{campaign.termsText}</p>
        ) : null}

        <div className="space-y-3">
          <Link href={signUpHref(audience, code)} className={PRIMARY}>
            {t('referrals:landing.signUp.cta')}
          </Link>
          <a href={appInviteUrl(audience, code)} className={SECONDARY}>
            {t('referrals:landing.openApp.cta')}
          </a>
        </div>
      </div>
    </div>
  )
}
