'use client'

import { formatMoney } from '@/lib/format'
import type { PricingConfig } from '@/lib/pricing'
import type { QuoteBreakdown } from '@/lib/pricingEngine'
import { shortCrewExample } from '@/lib/short-crew'
import { FC, useId } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  value: boolean
  onChange: (value: boolean) => void
  /** The move's quote: the example saving is computed from it. */
  quote: QuoteBreakdown | null | undefined
  config: PricingConfig | null | undefined
  className?: string
}

/**
 * "Allow a smaller crew" (plan crew/3, consent toggle, default on). Shown only
 * when a smaller crew is possible for this move (minimum crew 2 or more and the
 * items do not need the full crew), with the example saving.
 */
const SmallerCrewToggle: FC<Props> = ({ value, onChange, quote, config, className = '' }) => {
  const { t } = useTranslation()
  const labelId = useId()
  const example = shortCrewExample(quote, config)
  if (!example || !quote) return null

  return (
    <div className={`rounded-2xl border border-neutral-200 p-4 dark:border-neutral-700 ${className}`}>
      <div className="flex items-center justify-between gap-x-5">
        <div className="flex min-w-0 flex-col">
          <span id={labelId} className="font-semibold text-neutral-900 dark:text-white">
            {t('booking:pricing.shortCrew.toggle.label')}
          </span>
          <span className="text-sm text-neutral-500 dark:text-neutral-400">
            {t('booking:pricing.shortCrew.toggle.helper', {
              count: example.crew,
              amount: formatMoney(example.saving, { currency: quote.currency }),
            })}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={value}
          aria-labelledby={labelId}
          onClick={() => onChange(!value)}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
            value ? 'bg-primary-600' : 'bg-neutral-300 dark:bg-neutral-600'
          }`}
        >
          <span
            aria-hidden="true"
            className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
              value ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>
    </div>
  )
}

export default SmallerCrewToggle
