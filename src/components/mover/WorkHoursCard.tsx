'use client'

import { ClockIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { workHoursCardView, type WorkHoursPayload } from '@/lib/work-hours-view'

/** The clock ticks and the snapshot is re-read once a minute: going online or offline shows within that. */
const TICK_MS = 60_000

/** The anchor of the working-hours answer on the help page (`<group>-<topic>`). */
export const WORK_HOURS_HELP_HREF = '/help#movers-hours'

async function fetchWorkHours(): Promise<WorkHoursPayload | null> {
  const res = await fetch('/api/mover/work-hours', { cache: 'no-store' })
  if (!res.ok) return null
  return res.json()
}

/**
 * "Today: 5 hr 20 min of 8 hr" with a bar (plan `legal/9.working-hours.md`,
 * phase B; the web twin of the mover app's `WorkHoursCard`). Amber in the last
 * hour with the time left, and a reached state. It informs only: nothing is
 * blocked in phase B. Renders nothing until the snapshot loads.
 */
export default function WorkHoursCard() {
  const { t } = useTranslation()
  const [payload, setPayload] = useState<WorkHoursPayload | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    let cancelled = false
    const load = () => {
      fetchWorkHours()
        .then((p) => {
          if (!cancelled && p) setPayload(p)
        })
        .catch(() => {
          /* the card keeps its last state, or stays hidden */
        })
    }
    load()
    const id = setInterval(() => {
      setNowMs(Date.now())
      load()
    }, TICK_MS)
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      setNowMs(Date.now())
      load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  if (!payload) return null
  const view = workHoursCardView(payload.snapshot, nowMs, payload.config, payload.tz)
  const warn = view.tone !== 'normal'

  return (
    <div
      className={`mb-8 rounded-2xl p-4 shadow-sm ${
        warn ? 'bg-amber-50 dark:bg-amber-900/20' : 'bg-white dark:bg-neutral-800'
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-neutral-500">
          <ClockIcon className="h-5 w-5 text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-lg font-bold text-neutral-900 dark:text-neutral-100">
            {t('web:mover.workHours.today', { worked: view.workedLabel, limit: view.limitLabel })}
          </p>
          <div
            className="my-2 h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={view.limitSeconds}
            aria-valuenow={Math.min(view.workedSeconds, view.limitSeconds)}
            aria-valuetext={view.workedLabel}
          >
            <div
              className={`h-full rounded-full ${warn ? 'bg-amber-500' : 'bg-primary-600'}`}
              style={{ width: `${Math.round(view.progress * 100)}%` }}
            />
          </div>
          {view.tone === 'reached' ? (
            <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-200">
              {t('web:mover.workHours.reached', { limit: view.limitLabel })}
            </p>
          ) : view.tone === 'lastHour' ? (
            <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-200">
              {t('web:mover.workHours.left', { remaining: view.remainingLabel })}
            </p>
          ) : null}
          <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('web:mover.workHours.hint')}</p>
          <Link
            href={WORK_HOURS_HELP_HREF}
            className="mt-1 inline-flex min-h-10 items-center text-sm font-semibold text-primary-600 hover:underline dark:text-primary-400"
          >
            {t('web:mover.workHours.helpCta')}
          </Link>
        </div>
      </div>
    </div>
  )
}
