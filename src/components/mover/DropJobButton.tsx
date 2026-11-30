'use client'

import { XCircleIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DROP_REASON } from '@/lib/mover-release'

interface DropJobButtonProps {
  moveId: string
  /** Called once the server has released the move. */
  onDropped: () => void
  className?: string
}

/**
 * "Drop this job": the assigned mover's way out of an accepted instant move,
 * the web twin of the mover app's `DropJobButton` + confirm dialog. Confirms
 * first (it cannot be undone), then `POST /api/mover/drop-move`, which hands
 * the move back to other movers. Outlined red, never the obvious next click.
 *
 * The caller decides whether to render it (`canDropMove`).
 */
export default function DropJobButton({ moveId, onDropped, className = '' }: DropJobButtonProps) {
  const { t } = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const [dropping, setDropping] = useState(false)

  const drop = async () => {
    if (dropping) return
    setDropping(true)
    try {
      const res = await fetch('/api/mover/drop-move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moveId, reason: DROP_REASON }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        alert(data.error || t('web:mover.dropJob.failed.title'))
        return
      }
      setConfirming(false)
      onDropped()
    } catch {
      alert(t('web:mover.dropJob.failed.title'))
    } finally {
      setDropping(false)
    }
  }

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className={`w-full flex items-center justify-center gap-2 bg-white hover:bg-red-50 dark:bg-neutral-900 dark:hover:bg-red-900/20 text-red-600 dark:text-red-400 font-semibold py-3 px-4 rounded-xl transition-colors border border-red-300 dark:border-red-800 ${className}`}
      >
        <XCircleIcon className="w-5 h-5" />
        {t('web:mover.dropJob.cta')}
      </button>
    )
  }

  return (
    <div
      role="alertdialog"
      aria-labelledby={`drop-job-title-${moveId}`}
      className={`bg-red-50 dark:bg-red-900/20 rounded-xl p-4 border border-red-200 dark:border-red-800 ${className}`}
    >
      <p id={`drop-job-title-${moveId}`} className="text-sm font-semibold text-red-800 dark:text-red-200">
        {t('web:mover.dropJob.confirm.title')}
      </p>
      <p className="text-sm text-red-700 dark:text-red-300 mt-1 mb-3">{t('web:mover.dropJob.confirm.message')}</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={drop}
          disabled={dropping}
          className="flex-1 bg-red-600 hover:bg-red-700 disabled:bg-red-400 text-white font-semibold py-2 px-3 rounded-lg text-sm transition-colors"
        >
          {dropping ? t('web:mover.dropJob.dropping.cta') : t('web:mover.dropJob.confirm.confirmCta')}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={dropping}
          className="flex-1 bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-200 font-semibold py-2 px-3 rounded-lg text-sm transition-colors"
        >
          {t('web:mover.dropJob.confirm.cancelCta')}
        </button>
      </div>
    </div>
  )
}
