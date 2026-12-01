'use client'

import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney } from '@/lib/format'
import type { PriceChange } from '@/lib/price-guard'

/**
 * "The price has changed" (plan device-pass/4): the booking route answered
 * that the price rose above the total the page showed. Nothing is booked yet;
 * the client books at the new price or stays on the page. Same look as the
 * higher-price prompt (`PendingOfferPrompt`).
 */
export function PriceChangedDialog({
  change,
  onAccept,
  onDecline,
}: {
  change: PriceChange
  onAccept: () => void
  onDecline: () => void
}) {
  const { t } = useTranslation()
  const currency = change.currency ?? undefined
  return (
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center bg-black/60 p-4 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="price-changed-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl ring-2 ring-amber-400/60 dark:bg-neutral-800">
        <div className="bg-amber-500 px-5 py-4 text-white">
          <h2 id="price-changed-title" className="text-lg font-bold">
            {t('web:priceChanged.title')}
          </h2>
        </div>
        <div className="space-y-4 p-5">
          <p className="text-sm text-neutral-700 dark:text-neutral-200">{t('web:priceChanged.body')}</p>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-neutral-500 dark:text-neutral-400">{t('web:priceChanged.previous.label')}</dt>
              <dd className="font-medium text-neutral-900 dark:text-neutral-100">
                {formatMoney(change.previousTotal, { currency })}
              </dd>
            </div>
            <div className="flex justify-between gap-4 border-t border-neutral-200 pt-2 text-base dark:border-neutral-700">
              <dt className="font-semibold text-neutral-900 dark:text-neutral-100">{t('web:priceChanged.new.label')}</dt>
              <dd className="font-bold text-neutral-900 dark:text-neutral-100">{formatMoney(change.total, { currency })}</dd>
            </div>
          </dl>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={onDecline}
              className="flex-1 rounded-xl border-2 border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
            >
              {t('web:priceChanged.decline.cta')}
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="flex-[2] rounded-xl bg-primary-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-primary-700"
            >
              {t('web:priceChanged.accept.cta', { amount: formatMoney(change.total, { currency }) })}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The dialog as an awaitable question: `ask(change)` opens it and resolves
 * true on accept, false on decline. Render `dialog` somewhere on the page.
 */
export function usePriceChangeQuestion(): {
  ask: (change: PriceChange) => Promise<boolean>
  dialog: React.ReactNode
} {
  const [pending, setPending] = useState<PriceChange | null>(null)
  const resolver = useRef<((accepted: boolean) => void) | null>(null)

  const ask = useCallback((change: PriceChange) => {
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
      setPending(change)
    })
  }, [])

  const settle = (accepted: boolean) => {
    const resolve = resolver.current
    resolver.current = null
    setPending(null)
    resolve?.(accepted)
  }

  const dialog = pending ? (
    <PriceChangedDialog change={pending} onAccept={() => settle(true)} onDecline={() => settle(false)} />
  ) : null

  return { ask, dialog }
}
