'use client'

import { useTranslation } from 'react-i18next'

import { useClientCredits } from '@/hooks/useClientCredits'
import { creditDisplayState, creditSourceKey } from '@/lib/client-credits'
import { formatDate, formatMoney } from '@/lib/format'

/**
 * The client's credits on the account page (pickltmobile plan referrals/5 T4).
 * Renders nothing until there is a credit to show.
 */
export default function CreditsSection({ className }: { className?: string }) {
  const { t } = useTranslation()
  const { credits, isFirstMove } = useClientCredits()
  if (credits.length === 0) return null

  return (
    <section className={`rounded-2xl border border-neutral-200 p-5 dark:border-neutral-700 ${className ?? ''}`}>
      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{t('referrals:credits.title')}</h2>
      <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{t('referrals:credits.note')}</p>
      <ul className="mt-4 space-y-2">
        {credits.map((credit) => {
          // i18n-keys: referrals:credits.state.available, referrals:credits.state.firstMoveOnly,
          // i18n-keys: referrals:credits.state.inUse, referrals:credits.state.used, referrals:credits.state.expired
          // i18n-keys: referrals:credits.source.referrer, referrals:credits.source.friend, referrals:credits.source.admin
          const state = creditDisplayState(credit, { isFirstMove, nowMs: Date.now() })
          const live = state === 'available' || state === 'inUse'
          const money = (cents: number) => formatMoney(cents / 100, { currency: credit.currency })
          return (
            <li
              key={credit.id}
              className={`flex items-start justify-between gap-4 rounded-xl bg-neutral-50 px-4 py-3 dark:bg-neutral-700/40 ${live ? '' : 'opacity-60'}`}
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                  {t(`referrals:credits.source.${creditSourceKey(credit.source)}`)}
                </p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t(`referrals:credits.state.${state}`)}</p>
                {live && credit.expiresAt ? (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {t('referrals:credits.expires', { date: formatDate(credit.expiresAt) })}
                  </p>
                ) : null}
              </div>
              <div className="shrink-0 text-right">
                <p className={`text-sm font-semibold ${live ? 'text-primary-600' : 'text-neutral-500 dark:text-neutral-400'}`}>
                  {money(state === 'available' ? credit.remainingCents : credit.amountCents)}
                </p>
                {state === 'available' && credit.remainingCents < credit.amountCents ? (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {t('referrals:credits.left', { left: money(credit.remainingCents), total: money(credit.amountCents) })}
                  </p>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
