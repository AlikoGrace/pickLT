'use client'

import { useTranslation } from 'react-i18next'

import { useAuth } from '@/context/auth'
import { formatMoney } from '@/lib/format'

/**
 * The soft note after a sign-up with a referral code (plan referrals/3): the
 * code was applied, or it was not and the account is ready anyway. Renders
 * nothing when no code was given or the feature is off.
 */
export default function ReferralNoticeBanner({ className }: { className?: string }) {
  const { t } = useTranslation()
  const { referralNotice: notice } = useAuth()
  if (!notice) return null

  const text =
    notice.key === 'referrals:signUp.appliedWithReward' && 'amountCents' in notice
      ? t(notice.key, { amount: formatMoney(notice.amountCents / 100, { currency: notice.currency, compact: true }) })
      : t(notice.key)

  return (
    <div
      role="status"
      className={`rounded-xl border p-4 text-center text-sm ${
        notice.tone === 'success'
          ? 'border-green-200 bg-green-50 text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-300'
          : 'border-neutral-200 bg-neutral-50 text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300'
      } ${className ?? ''}`}
    >
      {text}
    </div>
  )
}
