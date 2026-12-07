'use client'

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import PayoutCodePanel from '@/components/mover/PayoutCodePanel'
import { isSafeExternalUrl, toPayoutChallenge, type PayoutChallenge } from '@/lib/payout-view'
import { callPayouts, payoutErrorMessage } from '@/lib/payouts-client'
import { DEFAULT_PAYOUT_POLICY } from '@/lib/payouts'

/**
 * "Change bank account" (plan `payouts/0.master.md` §5): the bank account is
 * changed only in Stripe's own dashboard. The link to it is behind the emailed
 * code, and a change pauses payouts (72 hours) on the server.
 */

interface Props {
  holdUntil: string | null
  /** The mover followed the link to Stripe: the bank may be different on their return. */
  onOpened: () => void
  onClose: () => void
}

export default function PayoutBankChangePanel({ holdUntil, onOpened, onClose }: Props) {
  const { t } = useTranslation()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [challenge, setChallenge] = useState<PayoutChallenge | null>(null)
  const [sentAtMs, setSentAtMs] = useState(0)
  const [url, setUrl] = useState<string | null>(null)

  const explain = (failure: { fnCode: string; fnParams?: Record<string, unknown> }) =>
    payoutErrorMessage(t, failure, { holdUntil })

  const requestCode = async (): Promise<string | null> => {
    const res = await callPayouts('challenge', { purpose: 'bank_dashboard' })
    if (!res.ok) return explain(res)
    const next = toPayoutChallenge(res.data)
    if (!next) return t('web:mover.payout.error.generic')
    setChallenge(next)
    setSentAtMs(Date.now())
    return null
  }

  const start = async () => {
    setSending(true)
    setError(null)
    setError(await requestCode())
    setSending(false)
  }

  const confirm = async (code: string): Promise<string | null> => {
    if (!challenge) return t('web:mover.payout.error.generic')
    const res = await callPayouts('dashboard', { challengeId: challenge.challengeId, code })
    if (!res.ok) return explain(res)
    if (!isSafeExternalUrl(res.data.url)) return t('web:mover.payout.error.generic')
    setUrl(res.data.url)
    return null
  }

  return (
    <div className="mt-4 space-y-3 rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900">
      <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t('web:mover.payout.bank.change.title')}</p>
      <p className="text-sm text-amber-700 dark:text-amber-300">
        {t('web:mover.payout.bank.change.body', { hours: DEFAULT_PAYOUT_POLICY.bankChangeHoldHours })}
      </p>

      {url ? (
        <div className="space-y-3">
          <p className="text-sm text-neutral-600 dark:text-neutral-300">{t('web:mover.payout.bank.change.ready')}</p>
          <div className="flex flex-wrap gap-2">
            {/* A link the mover clicks: a window opened after the request would be blocked as a pop-up. */}
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                onOpened()
                onClose()
              }}
              className="flex flex-1 items-center justify-center rounded-full bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-700 max-sm:min-h-10"
            >
              {t('web:mover.payout.bank.change.open.cta')}
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              {t('web:mover.payout.cancel.cta')}
            </button>
          </div>
        </div>
      ) : challenge ? (
        <PayoutCodePanel
          emailHint={challenge.emailHint}
          sentAtMs={sentAtMs}
          submitLabel={t('web:mover.payout.bank.change.confirm.cta')}
          busyLabel={t('web:mover.payout.bank.change.confirming.cta')}
          onSubmit={confirm}
          onResend={requestCode}
          onCancel={onClose}
        />
      ) : (
        <>
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void start()}
              disabled={sending}
              className="flex-1 rounded-full bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-10"
            >
              {sending ? t('web:mover.payout.sending.cta') : t('web:mover.payout.sendCode.cta')}
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={sending}
              className="rounded-full px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              {t('web:mover.payout.cancel.cta')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
