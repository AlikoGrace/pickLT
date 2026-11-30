import { LegalSections, LegalShell } from '@/components/legal/LegalPage'
import { getTranslations } from '@/lib/i18n-server'
import { AUTHORITATIVE_LOCALE, getLegalContent, updatedLine } from '@/lib/legal'
import { serviceDocument } from '@/lib/legal/service'
import type { Metadata } from 'next'
import Link from 'next/link'

async function load() {
  const { t, locale } = await getTranslations()
  const content = getLegalContent(locale)
  const doc = serviceDocument(content, {
    title: t('web:service.title'),
    platform: t('web:service.platform.heading'),
    contract: t('web:service.contract.heading'),
    scope: t('web:service.scope.heading'),
    booking: t('web:service.booking.heading'),
  })
  return { t, locale, content, doc }
}

export async function generateMetadata(): Promise<Metadata> {
  const { doc } = await load()
  return { title: doc.title, description: doc.intro[0] }
}

/** What PickLte is: a platform between clients and independent movers (plan legal/6 W2). */
export default async function PageService() {
  const { t, locale, content, doc } = await load()
  return (
    <LegalShell
      title={doc.title}
      updated={updatedLine(locale)}
      intro={doc.intro}
      notice={locale === AUTHORITATIVE_LOCALE ? null : content.languageNotice}
    >
      <LegalSections sections={doc.sections} />
      <p className="mt-10 text-neutral-700 dark:text-neutral-300">
        {t('web:service.more.body')}{' '}
        <Link href="/terms" className="text-primary-600 hover:underline">
          {content.nav.terms}
        </Link>
        {t('common:list.separator')}
        <Link href="/help" className="text-primary-600 hover:underline">
          {content.nav.help}
        </Link>
      </p>
    </LegalShell>
  )
}
