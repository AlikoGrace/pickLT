'use client'

import SupportPageBody from '@/components/support/SupportPageBody'
import { ChevronLeftIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { Suspense } from 'react'
import { useTranslation } from 'react-i18next'

/** Contact support / appeal a decision, mover side (plan legal/11, D8). */
export default function MoverSupportPage() {
  const { t } = useTranslation()
  return (
    <div className="mx-auto max-w-3xl p-4 pb-24 lg:p-6 lg:pb-6">
      <Link
        href="/settings"
        className="mb-4 inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
      >
        <ChevronLeftIcon className="h-4 w-4" />
        {t('common:nav.settings.label')}
      </Link>
      <Suspense>
        <SupportPageBody loginType="mover" />
      </Suspense>
    </div>
  )
}
