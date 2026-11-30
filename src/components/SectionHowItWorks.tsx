import { getTranslations } from '@/lib/i18n-server'
import HeadingWithSub from '@/shared/Heading'
import { ChatBubbleLeftRightIcon, ClipboardDocumentListIcon, TruckIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'

// The three steps of a booking, in the platform's own terms (plan
// legal/6.web-cleanup W2): the client describes the move, an independent mover
// accepts and carries it out, the client follows the move and pays the mover.
const STEPS = [
  { key: 'describe', icon: ClipboardDocumentListIcon },
  { key: 'accept', icon: TruckIcon },
  { key: 'pay', icon: ChatBubbleLeftRightIcon },
] as const

export default async function SectionHowItWorks({ className = '' }: { className?: string }) {
  const { t } = await getTranslations()
  // i18n-keys: web:home.howItWorks.step.describe.title, web:home.howItWorks.step.describe.body
  // i18n-keys: web:home.howItWorks.step.accept.title, web:home.howItWorks.step.accept.body
  // i18n-keys: web:home.howItWorks.step.pay.title, web:home.howItWorks.step.pay.body
  return (
    <section className={className} aria-labelledby="how-it-works">
      <HeadingWithSub isCenter level={2} id="how-it-works" subheading={t('web:home.howItWorks.subtitle')}>
        {t('web:home.howItWorks.title')}
      </HeadingWithSub>
      <ol className="grid gap-10 md:grid-cols-3">
        {STEPS.map(({ key, icon: Icon }, i) => (
          <li key={key} className="flex flex-col items-center text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary-50 text-primary-600 dark:bg-primary-900/30 dark:text-primary-300">
              <Icon className="h-7 w-7" aria-hidden />
            </span>
            <span className="mt-4 text-sm font-semibold text-neutral-400">{i + 1}</span>
            <h3 className="mt-1 text-lg font-semibold text-neutral-900 dark:text-white">
              {t(`web:home.howItWorks.step.${key}.title`)}
            </h3>
            <p className="mt-2 max-w-xs text-neutral-500 dark:text-neutral-400">{t(`web:home.howItWorks.step.${key}.body`)}</p>
          </li>
        ))}
      </ol>
      <p className="mt-10 text-center">
        <Link href="/service" className="font-medium text-primary-600 hover:underline">
          {t('web:home.howItWorks.learnMore.cta')}
        </Link>
      </p>
    </section>
  )
}
