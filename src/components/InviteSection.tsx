'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatDate, formatMoney } from '@/lib/format'
import {
  inviteUrl,
  offerKey,
  shareMessageKey,
  type CampaignView,
  type ReferralAudience,
  type ReferralCodeInfo,
} from '@/lib/referrals'
import { fetchReferralCode } from '@/lib/referrals-client'

/**
 * "Invite friends" on the client account page and "Refer drivers" on the
 * mover settings page (plan
 * `pickltmobile/.agent/plans/referrals/3.codes-and-sign-up.md`, 3b): the
 * person's code with Copy and Share, the running offer and their counts.
 * Renders nothing while loading and when the feature is switched off.
 */
type State = { phase: 'loading' } | { phase: 'off' } | { phase: 'failed' } | { phase: 'ready'; info: ReferralCodeInfo }

const BUTTON =
  'rounded-lg border border-neutral-200 px-3 py-2 text-sm font-medium text-neutral-900 transition hover:bg-neutral-50 dark:border-neutral-600 dark:text-neutral-100 dark:hover:bg-neutral-700'

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export default function InviteSection({ audience, className }: { audience: ReferralAudience; className?: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<State>({ phase: 'loading' })
  const [feedback, setFeedback] = useState<string | null>(null)

  const load = useCallback(async () => {
    const result = await fetchReferralCode(audience)
    if (result.status === 'ok') setState({ phase: 'ready', info: result.data })
    // An account of the other side has no code here: nothing to show, like off.
    else if (result.status === 'off' || result.fnCode === 'referral.wrongApp') setState({ phase: 'off' })
    else setState({ phase: 'failed' })
  }, [audience])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(null), 2500)
    return () => clearTimeout(timer)
  }, [feedback])

  if (state.phase === 'loading' || state.phase === 'off') return null

  // i18n-keys: referrals:invite.client.title, referrals:invite.mover.title
  const title = t(`referrals:invite.${audience}.title`)
  const shell = `rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-700 dark:bg-neutral-800 ${className ?? ''}`

  if (state.phase === 'failed') {
    return (
      <section className={shell}>
        <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{title}</h2>
        <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">{t('referrals:invite.unavailable')}</p>
        <button
          type="button"
          className={`mt-3 ${BUTTON}`}
          onClick={() => {
            setState({ phase: 'loading' })
            void load()
          }}
        >
          {t('referrals:invite.retry.cta')}
        </button>
      </section>
    )
  }

  const { code, campaign, stats, progress } = state.info
  const money = (cents: number, c: CampaignView) => formatMoney(cents / 100, { currency: c.currency, compact: true })

  const shareText = t(shareMessageKey(audience, campaign), {
    code,
    url: inviteUrl(code),
    amount: campaign ? money(campaign.friendRewardCents, campaign) : '',
  })

  const copyCode = async () => {
    if (await copyText(code)) setFeedback(t('referrals:invite.copied'))
  }

  const share = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ text: shareText })
      } catch {
        /* the share sheet was closed: nothing to say */
      }
      return
    }
    if (await copyText(shareText)) setFeedback(t('web:referrals.shareCopied'))
  }

  const statRows = [
    { label: t('referrals:invite.stats.joined'), value: stats.joined },
    { label: t('referrals:invite.stats.qualified'), value: stats.qualified },
    { label: t('referrals:invite.stats.rewarded'), value: stats.rewarded },
  ]

  return (
    <section className={shell}>
      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{title}</h2>

      <p className="mt-3 text-xs font-medium text-neutral-500 dark:text-neutral-400">{t('referrals:invite.code.label')}</p>
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <p className="font-mono text-2xl font-semibold tracking-[0.3em] text-neutral-900 dark:text-neutral-100">{code}</p>
        <div className="flex items-center gap-2">
          <button type="button" className={BUTTON} onClick={copyCode}>
            {t('referrals:invite.copy.cta')}
          </button>
          <button
            type="button"
            className="rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-primary-700"
            onClick={share}
          >
            {t('referrals:invite.share.cta')}
          </button>
        </div>
      </div>
      <p role="status" aria-live="polite" className="mt-1 min-h-5 text-xs text-green-600 dark:text-green-400">
        {feedback}
      </p>

      {campaign ? (
        <div className="mt-2 space-y-1 text-sm text-neutral-600 dark:text-neutral-300">
          <p>
            {t(offerKey(audience, campaign), {
              referrer: money(campaign.referrerRewardCents, campaign),
              friend: money(campaign.friendRewardCents, campaign),
              count: campaign.qualifyMoves,
            })}
          </p>
          {campaign.endsAt ? <p>{t('referrals:invite.offer.until', { date: formatDate(campaign.endsAt) })}</p> : null}
          {campaign.termsText ? (
            <p className="whitespace-pre-line pt-1 text-xs text-neutral-500 dark:text-neutral-400">{campaign.termsText}</p>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">{t('referrals:invite.noCampaign')}</p>
      )}

      <h3 className="mt-4 text-sm font-medium text-neutral-500 dark:text-neutral-400">{t('referrals:invite.stats.title')}</h3>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-center">
        {statRows.map((row) => (
          <div key={row.label} className="rounded-xl bg-neutral-50 p-3 dark:bg-neutral-700/40">
            <dd className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{row.value}</dd>
            <dt className="text-xs text-neutral-500 dark:text-neutral-400">{row.label}</dt>
          </div>
        ))}
      </dl>

      {audience === 'mover' && progress.length > 0 ? (
        <>
          <h3 className="mt-4 text-sm font-medium text-neutral-500 dark:text-neutral-400">{t('referrals:invite.progress.title')}</h3>
          <ul className="mt-2 space-y-2">
            {progress.map((p, i) => (
              <li key={i} className="rounded-xl bg-neutral-50 px-3 py-2 text-sm text-neutral-900 dark:bg-neutral-700/40 dark:text-neutral-100">
                {t('referrals:invite.progress.item', { done: p.done, needed: p.needed })}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}
