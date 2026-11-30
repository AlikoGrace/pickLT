'use client'

/**
 * The client's side of the cash handshake at the end of a move: "I have paid".
 *
 * Both sides confirm (`/api/moves/confirm-payment`); the move completes when
 * the second one does. The instant tracking page had this; the move details
 * page did not, so a web client of a scheduled cash move could never close it
 * (P6 pass 2026-11-29). Card moves are charged in the app, so they only see
 * the amount and that note. Same keys and calls as the instant page.
 */

import { CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatMoney } from '@/lib/format'
import ButtonPrimary from '@/shared/ButtonPrimary'

interface Props {
  moveId: string
  paymentMethod: string | null | undefined
  /** Shown until the payment row answers with its own amount. */
  fallbackAmount: number | null | undefined
  currency: string | null | undefined
  /** Called after this client's confirmation landed; `completed` when it closed the move. */
  onConfirmed: (completed: boolean) => void
}

export default function CashPaymentConfirm({ moveId, paymentMethod, fallbackAmount, currency, onConfirmed }: Props) {
  const { t } = useTranslation()
  const [amount, setAmount] = useState<number | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/moves/payment-status?moveId=${encodeURIComponent(moveId)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled || !data?.payment) return
        if (typeof data.payment.amount === 'number' && data.payment.amount > 0) setAmount(data.payment.amount)
        if (data.payment.clientConfirmedAt) setConfirmed(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [moveId])

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/moves/confirm-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moveId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || t('errors:payment.confirmFailed'))
        return
      }
      setConfirmed(true)
      onConfirmed(data.moveStatus === 'completed')
    } catch {
      setError(t('errors:payment.confirmFailed'))
    } finally {
      setBusy(false)
    }
  }

  const shown = formatMoney(amount ?? fallbackAmount ?? 0, { compact: true, currency: currency ?? undefined })
  const box = 'rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-800'

  if (confirmed) {
    return (
      <div className={box}>
        <div className="flex items-center justify-center gap-2">
          <HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} strokeWidth={1.5} className="text-green-500" />
          <p className="text-sm font-medium text-neutral-900 dark:text-white">{t('booking:payment.awaitingMover.label')}</p>
        </div>
      </div>
    )
  }

  if (paymentMethod === 'card') {
    return (
      <div className={`${box} space-y-3`}>
        <div className="text-center">
          <p className="text-lg font-bold text-neutral-900 dark:text-white">{shown}</p>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('booking:payment.amountCard.label')}</p>
        </div>
        <div className="rounded-xl bg-blue-50 p-3 dark:bg-blue-900/20">
          <p className="text-center text-xs text-blue-700 dark:text-blue-300">{t('web:instant.cardInApp.helper')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className={`${box} space-y-4`}>
      <div className="text-center">
        <p className="text-lg font-bold text-neutral-900 dark:text-white">{shown}</p>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('booking:payment.amount.label')}</p>
      </div>
      <div className="rounded-xl bg-amber-50 p-3 dark:bg-amber-900/20">
        <p className="text-center text-xs text-amber-700 dark:text-amber-300">
          {t('booking:payment.cashHandshake.helper', { cta: t('booking:payment.iHavePaid.cta') })}{' '}
          {t('booking:payment.dualConfirm.helper')}
        </p>
      </div>
      {error && <p className="text-center text-sm text-red-600 dark:text-red-400">{error}</p>}
      <ButtonPrimary onClick={confirm} disabled={busy} className="w-full">
        {busy ? t('booking:payment.confirming.cta') : t('booking:payment.iHavePaid.cta')}
      </ButtonPrimary>
    </div>
  )
}
