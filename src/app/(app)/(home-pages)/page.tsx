import BgGlassmorphism from '@/components/BgGlassmorphism'
import HomeAuthBanner from '@/components/HomeAuthBanner'
import HeroSectionWithSearchForm1 from '@/components/hero-sections/HeroSectionWithSearchForm1'
import HeroSearchForm from '@/components/HeroSearchForm/HeroSearchForm'
import SectionAppDownload from '@/components/SectionAppDownload'
import SectionGridFeaturePlaces from '@/components/SectionGridFeaturePlaces'
import SectionHowItWorks from '@/components/SectionHowItWorks'
import heroImage from '@/images/hero-right.png'
import { Divider } from '@/shared/divider'
import { getTranslations } from '@/lib/i18n-server'
import { Metadata } from 'next'

// § 7.8: module-scope `metadata` cannot read the request locale.
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getTranslations()
  return {
    title: t('web:seo.home.title'),
    description: t('web:seo.home.description'),
  }
}

/**
 * The public home page (plan legal/6.web-cleanup W2): the move search, how a
 * booking works in the platform's own terms (independent movers accept and
 * carry out the move; PickLte arranges it), the client's own moves when signed
 * in, and the apps. Nothing here presents a service of PickLte's own.
 */
async function Page() {
  const { t } = await getTranslations()

  return (
    <main className="relative overflow-hidden">
      <BgGlassmorphism />
      <div className="relative container mb-24 flex flex-col gap-y-24 lg:mb-28 lg:gap-y-32">
        <HeroSectionWithSearchForm1
          heading={t('web:home.hero.title')}
          image={heroImage}
          imageAlt={t('web:home.hero.imageAlt')}
          searchForm={<HeroSearchForm initTab="Stays" />}
          banner={<HomeAuthBanner />}
          description={
            <p className="max-w-xl text-base text-neutral-500 sm:text-xl dark:text-neutral-400">
              {t('web:home.hero.subtitle')}
            </p>
          }
        />

        <SectionHowItWorks />
        <Divider />
        {/* The signed-in client's moves; a sign-in prompt otherwise. */}
        <SectionGridFeaturePlaces />
        <SectionAppDownload />
      </div>
    </main>
  )
}

export default Page
