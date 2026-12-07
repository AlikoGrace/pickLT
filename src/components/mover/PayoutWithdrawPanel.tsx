'use client'

import { CheckCircleIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import PayoutCodePanel from '@/components/mover/PayoutCodePanel'
import { formatDate, formatMoney } from '@/lib/format'
import {
  amountRefusal,
  centsToInput,
  parseAmountToCents,
  toPayoutChallenge,
  toPayoutRow,
  type PayoutChallenge,
  type PayoutRow,
  type PayoutStatus,
} from '@/lib/payout-view'
import { callPayouts, payoutErrorMessage } from '@/lib/payouts-client'

/**
 * Withdraw to the bank account Stripe verified (plan `payouts/0.master.md`
 * §5, §8): the amount, then the code emailed to the mover, then the result.
 * The amount is bound to the code on the server; asking for a new code keeps
 * the same amount.
 */

interface Props {
  status: PayoutStatus
  /** A payout was requested: the card re-reads the balance and the history. */
  onRequested: () => void
  onClose: () => void
}

export default function PayoutWithdrawPanel({ status, onRequested, onClose }: Props) {
  const { t } = useTranslation()
  const currency = status.currency
  const money = (amountCents: number) => formatMoney(amountCents / 100, { currency })
  const [amount, setAmount] = useState(() => centsToInput(status.withdrawableCents))
  const [amountCents, setAmountCents] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [challenge, setChallenge] = useState<PayoutChallenge | null>(null)
  const [sentAtMs, setSentAtMs] = useState(0)
  const [done, setDone] = useState<PayoutRow | null>(null)

  const explain = (failure: { fnCode: string; fnParams?: Record<string, unknown> }) =>
    payoutErrorMessage(t, failure, { holdUntil: status.holdUntil, minimum: money(status.minCents) })

  /** Ask for a code bound to `cents`. The sentence to show on failure, or null. */
  const requestCode = async (cents: number): Promise<string | null> => {
    const res = await callPayouts('challenge', { purpose: 'payout', amountCents: cents })
    if (!res.ok) return explain(res)
    const next = toPayoutChallenge(res.data)
    if (!next) return t('web:mover.payout.error.generic')
    setChallenge(next)
    setSentAtMs(Date.now())
    return null
  }

  const sendCode = async () => {
    const cents = parseAmountToCents(amount)
    const refusal = amountRefusal(cents, status)
    if (refusal || cents == null) {
      setError(explain({ fnCode: refusal ?? 'payout.invalidAmount' }))
      return
    }
    setSending(true)
    setError(null)
    setAmountCents(cents)
    setError(await requestCode(cents))
    setSending(false)
  }

  const withdraw = async (code: string): Promise<string | null> => {
    if (!challenge) return t('web:mover.payout.error.generic')
    const res = await callPayouts('withdraw', { challengeId: challenge.challengeId, code })
    if (!res.ok) return explain(res)
    setDone(
      toPayoutRow(res.data.payout) ?? {
        id: challenge.challengeId,
        amountCents,
        currency,
        status: 'requested',
        arrivalDate: null,
        failureCode: null,
        createdAt: new Date().toISOString(),
      },
    )
    onRequested()
    return null
  }

  return (
    <div className="mt-4 space-y-3 rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900">
      <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t('web:mover.payout.withdraw.title')}</p>

      {done ? (
        <div className="space-y-3">
          <div className="flex items-start gap-2">
            <CheckCircleIcon className="h-6 w-6 flex-shrink-0 text-green-600 dark:text-green-400" />
            <div className="min-w-0">
              <p className="font-medium text-neutral-900 dark:text-neutral-100">{t('web:mover.payout.withdraw.success.title')}</p>
              <p className="text-sm text-neutral-600 dark:text-neutral-300">
                {t('web:mover.payout.withdraw.success.body', {
                  amount: formatMoney(done.amountCents / 100, { currency: done.currency }),
                })}
              </p>
              {done.arrivalDate && (
                <p className="text-sm text-neutral-600 dark:text-neutral-300">
                  {t('web:mover.payout.withdraw.success.arrival', { date: formatDate(done.arrivalDate) })}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-700 max-sm:min-h-10"
          >
            {t('web:mover.payout.withdraw.done.cta')}
          </button>
        </div>
      ) : challenge ? (
        <>
          <p className="text-2xl font-bold break-words text-neutral-900 dark:text-neutral-100">{money(amountCents)}</p>
          <PayoutCodePanel
            emailHint={challenge.emailHint}
            sentAtMs={sentAtMs}
            submitLabel={t('web:mover.payout.withdraw.confirm.cta', { amount: money(amountCents) })}
            busyLabel={t('web:mover.payout.withdraw.confirming.cta')}
            onSubmit={withdraw}
            onResend={() => requestCode(amountCents)}
            onCancel={onClose}
          />
        </>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            void sendCode()
          }}
        >
          <label className="block">
            <span className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
              {t('web:mover.payout.withdraw.amount.label', { currency })}
            </span>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value)
                setError(null)
              }}
              disabled={sending}
              className="mt-1 block w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-lg font-semibold text-neutral-900 focus:border-primary-500 focus:ring-primary-500 disabled:opacity-60 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </label>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {t('web:mover.payout.withdraw.amount.helper', {
              min: money(status.minCents),
              max: money(status.withdrawableCents),
            })}
          </p>
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('web:mover.payout.withdraw.code.helper')}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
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
        </form>
      )}
    </div>
  )
}
