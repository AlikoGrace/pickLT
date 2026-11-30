import { getCurrencies, getLanguages, type TNavigationItem } from '@/data/navigation'
import { getTranslations } from '@/lib/i18n-server'
import { getLegalContent } from '@/lib/legal'
import SidebarNavigation from './Header/Navigation/SidebarNavigation'
import Aside from './aside'

interface Props {
  className?: string
}

/**
 * The mobile menu. It used to list the template's demo pages (stays, real
 * estate, cars, blog); it now lists what the site has (plan legal/6 W2).
 */
const AsideSidebarNavigation = async ({ className }: Props) => {
  const { t, locale } = await getTranslations()
  const legal = getLegalContent(locale).nav
  const navigationMenu: TNavigationItem[] = [
    { id: 'home', href: '/', name: t('web:nav.home.label') },
    { id: 'book', href: '/move-choice', name: t('web:sidebar.bookMove.label') },
    { id: 'service', href: '/service', name: t('web:service.nav.label') },
    { id: 'help', href: '/help', name: legal.help },
    { id: 'contact', href: '/contact', name: t('web:sidebar.contact.label') },
  ]
  const currencies = await getCurrencies()
  const languages = await getLanguages()

  return (
    <Aside openFrom="right" type="sidebar-navigation" logoOnHeading contentMaxWidthClassName="max-w-md">
      <div className="flex h-full flex-col">
        <div className="hidden-scrollbar flex-1 overflow-x-hidden overflow-y-auto py-6">
          <SidebarNavigation data={navigationMenu} currencies={currencies} languages={languages} />
        </div>
      </div>
    </Aside>
  )
}

export default AsideSidebarNavigation
