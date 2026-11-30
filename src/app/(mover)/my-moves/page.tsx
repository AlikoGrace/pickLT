'use client'

import { Badge } from '@/shared/Badge'
import { moveCurrency } from '@/lib/currency'
import { formatDateWith, formatMoney } from '@/lib/format'
import { moveStatusLabel } from '@/lib/move-status-label'
import {
  filterHistory,
  historyCounts,
  historyGroup,
  MOVER_HISTORY_CATEGORIES,
  toHistoryCategory,
  type MoverHistoryCategory,
} from '@/lib/mover-move-history'
import { moveUiCategoryEmptyFilteredText, moveUiCategoryLabel } from '@/lib/move-ui-category'
import { ArrowPathIcon, CalendarDaysIcon, ClipboardDocumentListIcon, CubeIcon, MapPinIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface HistoryRow {
  $id: string
  $createdAt: string
  handle: string | null
  status: string
  moveCategory: string | null
  moveDate: string | null
  pickupLocation: string
  dropoffLocation: string
  totalItems: number
  currency: string
  payout: number
}

const BADGE_COLOR = {
  pending: 'amber',
  in_progress: 'blue',
  completed: 'green',
  cancelled: 'red',
} as const

/**
 * The mover's move history (BACKLOG 14): the web twin of the mover app's
 * My moves. Every move this mover has held, filterable by group, each linking
 * to its job page.
 */
function MyMovesContent() {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const category = toHistoryCategory(searchParams.get('filter'))

  const [moves, setMoves] = useState<HistoryRow[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    setIsLoading(true)
    setFailed(false)
    try {
      const res = await fetch('/api/mover/my-moves')
      if (!res.ok) throw new Error(String(res.status))
      const data = await res.json()
      setMoves(
        (data.moves ?? []).map((m: HistoryRow) => ({
          ...m,
          payout: typeof m.payout === 'number' && Number.isFinite(m.payout) ? m.payout : 0,
          currency: moveCurrency(m),
        })),
      )
    } catch {
      setFailed(true)
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const visible = useMemo(() => filterHistory(moves, category), [moves, category])
  const counts = useMemo(() => historyCounts(moves), [moves])

  const setCategory = (next: MoverHistoryCategory) => {
    router.replace(next === 'all' ? '/my-moves' : `/my-moves?filter=${next}`, { scroll: false })
  }

  const when = (m: HistoryRow) => {
    try {
      return formatDateWith(m.moveDate || m.$createdAt, { day: 'numeric', month: 'short', year: 'numeric' })
    } catch {
      return ''
    }
  }

  return (
    <div className="mx-auto max-w-3xl p-4 pb-24 lg:p-6 lg:pb-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">{t('web:moverNav.myMoves.label')}</h1>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{t('web:mover.myMoves.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={isLoading}
          className="rounded-xl bg-neutral-100 p-2 transition-colors hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700"
          title={t('common:action.refresh.a11y')}
          aria-label={t('common:action.refresh.a11y')}
        >
          <ArrowPathIcon className={clsx('h-5 w-5 text-neutral-600 dark:text-neutral-300', isLoading && 'animate-spin')} />
        </button>
      </div>

      {/* Filter chips: the same groups as the mover app. */}
      <div className="-mx-1 mb-5 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist">
        {MOVER_HISTORY_CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            role="tab"
            aria-selected={category === c}
            onClick={() => setCategory(c)}
            className={clsx(
              'shrink-0 rounded-xl px-4 py-2 text-sm font-medium transition-colors',
              category === c
                ? 'bg-primary-600 text-white'
                : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800',
            )}
          >
            {moveUiCategoryLabel(c, t)}
            {!isLoading && <span className="ms-1.5 opacity-70">{counts[c]}</span>}
          </button>
        ))}
      </div>

      {isLoading && moves.length === 0 && (
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-2xl bg-neutral-100 dark:bg-neutral-800" />
          ))}
        </div>
      )}

      {failed && (
        <div className="mb-4 rounded-2xl border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-900/20">
          <p className="text-sm text-red-700 dark:text-red-300">{t('errors:moves.loadFailed')}</p>
        </div>
      )}

      {!isLoading && !failed && visible.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <ClipboardDocumentListIcon className="mb-4 h-16 w-16 text-neutral-300 dark:text-neutral-600" />
          <h2 className="mb-2 text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            {category === 'all' ? t('web:mover.myMoves.empty.title') : moveUiCategoryEmptyFilteredText(category, t)}
          </h2>
          <p className="max-w-sm text-neutral-500 dark:text-neutral-400">
            {category === 'all' ? t('web:mover.myMoves.empty.subtitle') : t('web:mover.myMoves.emptyFiltered.subtitle')}
          </p>
        </div>
      )}

      {visible.length > 0 && (
        <ul className="space-y-4">
          {visible.map((move) => {
            const group = historyGroup(move.status)
            const body = (
              <>
                <div className="mb-3 flex items-start justify-between gap-3">
                  <Badge color={BADGE_COLOR[group]}>{moveStatusLabel(t, move.status)}</Badge>
                  <span className="flex items-center gap-1 text-sm text-neutral-500 dark:text-neutral-400">
                    <CalendarDaysIcon className="h-4 w-4" />
                    {when(move)}
                  </span>
                </div>
                <div className="mb-3 flex items-center gap-2">
                  <MapPinIcon className="h-4 w-4 flex-shrink-0 text-green-500" />
                  <span className="truncate text-sm text-neutral-900 dark:text-neutral-100">
                    {move.pickupLocation.split(',')[0] || t('moves:card.route.pickupFallback.label')}
                  </span>
                  <span className="mx-1 text-neutral-400" aria-hidden>
                    &rarr;
                  </span>
                  <MapPinIcon className="h-4 w-4 flex-shrink-0 text-red-500" />
                  <span className="truncate text-sm text-neutral-900 dark:text-neutral-100">
                    {move.dropoffLocation.split(',')[0] || t('moves:card.route.dropoffFallback.label')}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                  <span className="flex items-center gap-3">
                    {move.handle && <span>#{move.handle}</span>}
                    {move.totalItems > 0 && (
                      <span className="flex items-center gap-1">
                        <CubeIcon className="h-3.5 w-3.5" />
                        {t('moves:itemCount', { count: move.totalItems })}
                      </span>
                    )}
                  </span>
                  {move.payout > 0 && (
                    <span className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                      {formatMoney(move.payout, { currency: move.currency })}
                    </span>
                  )}
                </div>
              </>
            )
            const cardClass =
              'block rounded-2xl border border-neutral-100 bg-white p-5 shadow-sm dark:border-neutral-700 dark:bg-neutral-800'
            return (
              <li key={move.$id}>
                {move.handle ? (
                  <Link href={`/job-details/${move.handle}`} className={clsx(cardClass, 'transition-shadow hover:shadow-md')}>
                    {body}
                  </Link>
                ) : (
                  <div className={cardClass}>{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default function MyMovesPage() {
  return (
    <Suspense>
      <MyMovesContent />
    </Suspense>
  )
}
