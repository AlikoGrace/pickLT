'use client'

import ReportDialog from '@/components/reports/ReportDialog'
import type { ReportTargetType } from '@/lib/report-rules'
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react'
import { FlagIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export interface ReportTarget {
  targetType: ReportTargetType
  targetId: string
  /** Full catalog key of the menu entry, e.g. `legal:report.target.move.cta`. */
  labelKey: string
}

/**
 * "Report" with the things that can be reported from this page (plan
 * legal/11, phase D). Targets without an id are left out; nothing renders
 * when none is left.
 */
export default function ReportMenu({ targets, className = '' }: { targets: ReportTarget[]; className?: string }) {
  const { t } = useTranslation()
  const [active, setActive] = useState<ReportTarget | null>(null)
  const usable = targets.filter((x) => !!x.targetId)
  if (usable.length === 0) return null

  return (
    <>
      <Menu as="div" className={`relative inline-block text-left ${className}`}>
        <MenuButton className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-4 py-2 text-sm font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700">
          <FlagIcon className="h-4 w-4" />
          {t('legal:report.menu.title')}
        </MenuButton>
        <MenuItems
          anchor="bottom end"
          className="z-40 mt-2 w-72 rounded-xl border border-neutral-200 bg-white p-1 shadow-lg focus:outline-none dark:border-neutral-700 dark:bg-neutral-900"
        >
          {usable.map((x) => (
            <MenuItem key={`${x.targetType}:${x.targetId}`}>
              <button
                type="button"
                onClick={() => setActive(x)}
                className="block w-full rounded-lg px-3 py-2 text-left text-sm text-neutral-800 data-[focus]:bg-neutral-100 dark:text-neutral-200 dark:data-[focus]:bg-neutral-800"
              >
                {t(x.labelKey)}
              </button>
            </MenuItem>
          ))}
        </MenuItems>
      </Menu>
      {active && (
        <ReportDialog open={!!active} onClose={() => setActive(null)} targetType={active.targetType} targetId={active.targetId} />
      )}
    </>
  )
}
