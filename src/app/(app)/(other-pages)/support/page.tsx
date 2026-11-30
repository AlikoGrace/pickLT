import SupportPageBody from '@/components/support/SupportPageBody'
import { getTranslations } from '@/lib/i18n-server'
import type { Metadata } from 'next'
import { Suspense } from 'react'

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getTranslations()
  return { title: t('legal:support.title'), description: t('legal:support.intro') }
}

/** Contact support / appeal a decision, client side (plan legal/11, D8). */
export default function PageSupport() {
  return (
    <div className="container mx-auto max-w-2xl py-12 lg:py-20">
      {/* useSearchParams needs a boundary in a statically rendered route. */}
      <Suspense>
        <SupportPageBody />
      </Suspense>
    </div>
  )
}
