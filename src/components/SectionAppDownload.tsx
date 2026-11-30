import btnIosPng from '@/images/appstore.png'
import btnAndroidPng from '@/images/googleplay.png'
import { getTranslations } from '@/lib/i18n-server'
import Image from 'next/image'

// Store listings are set per deployment. Without one, no badge is shown: a
// badge that leads nowhere is worse than none.
const APP_STORE_URL = process.env.NEXT_PUBLIC_APP_STORE_URL || ''
const PLAY_STORE_URL = process.env.NEXT_PUBLIC_PLAY_STORE_URL || ''

/** The apps, on the home page (plan legal/6.web-cleanup W2). */
export default async function SectionAppDownload({ className = '' }: { className?: string }) {
  const { t } = await getTranslations()
  return (
    <section
      className={`rounded-3xl bg-neutral-100 px-6 py-12 text-center sm:px-12 dark:bg-neutral-800 ${className}`}
      aria-labelledby="apps"
    >
      <h2 id="apps" className="text-3xl font-semibold text-neutral-900 sm:text-4xl dark:text-white">
        {t('web:home.apps.title')}
      </h2>
      <p className="mx-auto mt-4 max-w-2xl text-neutral-600 dark:text-neutral-300">{t('web:home.apps.body')}</p>
      <p className="mx-auto mt-2 max-w-2xl text-neutral-600 dark:text-neutral-300">{t('web:home.apps.mover')}</p>
      {(APP_STORE_URL || PLAY_STORE_URL) && (
        <div className="mt-8 flex justify-center gap-x-4">
          {APP_STORE_URL && (
            <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer" className="flex max-w-40">
              <Image src={btnIosPng} alt={t('web:home.apps.appStore.a11y')} className="max-w-full" sizes="160px" />
            </a>
          )}
          {PLAY_STORE_URL && (
            <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer" className="flex max-w-40">
              <Image src={btnAndroidPng} alt={t('web:home.apps.playStore.a11y')} className="max-w-full" sizes="160px" />
            </a>
          )}
        </div>
      )}
    </section>
  )
}
