'use client'

import { DevicePhoneMobileIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'

import { PAYOUT_APP_RETURN_URL } from '@/lib/payout-view'

/**
 * The way back to the mover app after Stripe's setup pages (plan
 * `payouts/0.master.md` §12, "Return pages"): the setup was started in the
 * app, Stripe returned to `/earnings?payout=...&app=1` in the phone's browser,
 * and this button opens the app again through its deep link.
 *
 * `page`: the whole screen, for a browser that holds no web session.
 */
export default function PayoutAppReturn({ page = false }: { page?: boolean }) {
  const { t } = useTranslation()
  const card = (
    <div
      className={clsx(
        'rounded-2xl border border-primary-200 bg-primary-50 p-5 text-center dark:border-primary-500/50 dark:bg-neutral-800',
        page ? 'w-full max-w-md' : 'mb-6',
      )}
    >
      <DevicePhoneMobileIcon className="mx-auto h-8 w-8 text-primary-600 dark:text-primary-400" />
      <p className="mt-2 text-lg font-semibold text-neutral-900 dark:text-neutral-100">{t('web:mover.payout.app.title')}</p>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-300">{t('web:mover.payout.app.body')}</p>
      <a
        href={PAYOUT_APP_RETURN_URL}
        className="mt-4 flex min-h-12 w-full items-center justify-center rounded-full bg-primary-600 px-6 py-3 text-base font-semibold text-white transition-colors hover:bg-primary-700"
      >
        {t('web:mover.payout.app.cta')}
      </a>
    </div>
  )
  if (!page) return card
  return (
    <div className="flex min-h-screen items-center justify-center bg-neutral-50 p-4 dark:bg-neutral-900">{card}</div>
  )
}
