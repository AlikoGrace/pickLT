'use client'

import SupportRequestForm from '@/components/support/SupportRequestForm'
import { useAuth } from '@/context/auth'
import type { SupportRefType } from '@/lib/report-rules'
import { SUPPORT_REF_TYPES } from '@/lib/report-rules'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useTranslation } from 'react-i18next'

/**
 * Title and form, with a sign-in link for a visitor who is not signed in:
 * the request is stored against the signed-in account. `?refType=&refId=`
 * links it to a report or a move (e.g. from an outcome notification).
 */
export default function SupportPageBody({ loginType = 'client' }: { loginType?: 'client' | 'mover' }) {
  const { t } = useTranslation()
  const { user, isLoading } = useAuth()
  const params = useSearchParams()
  const rawRef = params?.get('refType') ?? 'none'
  const refType: SupportRefType = (SUPPORT_REF_TYPES as readonly string[]).includes(rawRef) ? (rawRef as SupportRefType) : 'none'
  const refId = params?.get('refId') ?? null

  return (
    <>
      <h1 className="text-3xl font-semibold text-neutral-900 dark:text-white">{t('legal:support.title')}</h1>
      <div className="mt-6">
        {isLoading ? (
          <div className="h-40 animate-pulse rounded-2xl bg-neutral-100 dark:bg-neutral-800" aria-busy="true" />
        ) : user ? (
          <SupportRequestForm
            refType={refId ? refType : 'none'}
            refId={refId}
            initialType={refType === 'report' || refType === 'adminAction' ? 'appeal' : 'complaint'}
          />
        ) : (
          <Link
            href={`/login?type=${loginType}&redirect=${encodeURIComponent(loginType === 'mover' ? '/settings/support' : '/support')}`}
            className="inline-flex rounded-full bg-primary-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-700"
          >
            {t('auth:action.signIn.cta')}
          </Link>
        )}
      </div>
    </>
  )
}
