'use client'

import { sendChatMessage } from '@/lib/chat'
import { otherMoveUnderway, QUEUE_NOTICE_TEXT } from '@/lib/queue-notice'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * After an accept while another move is underway: offer to tell the new
 * client they are queued (BACKLOG 16, the mover app's `queueNotice`). Renders
 * nothing unless the mover really is on another move; a failed check skips
 * the offer, a failed send says so.
 */
export default function QueueNoticeOffer({ moveId, onDone }: { moveId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const [phase, setPhase] = useState<'checking' | 'offer' | 'sending' | 'failed'>('checking')

  useEffect(() => {
    let cancelled = false
    fetch('/api/mover/my-moves')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        if (cancelled) return
        if (otherMoveUnderway(Array.isArray(data?.moves) ? data.moves : [], moveId)) setPhase('offer')
        else onDone()
      })
      .catch(() => !cancelled && onDone())
    return () => {
      cancelled = true
    }
  }, [moveId, onDone])

  const send = async () => {
    setPhase('sending')
    try {
      await sendChatMessage(moveId, QUEUE_NOTICE_TEXT)
      onDone()
    } catch {
      // The point of the offer is the mover believing the client was told.
      setPhase('failed')
    }
  }

  if (phase === 'checking') return null
  const failed = phase === 'failed'

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="queue-notice-title"
    >
      <div className="w-full max-w-md space-y-3 rounded-3xl bg-white p-6 shadow-2xl dark:bg-neutral-800">
        <h2 id="queue-notice-title" className="text-lg font-bold text-neutral-900 dark:text-white">
          {failed ? t('web:mover.queueNotice.sendFailed.title') : t('web:mover.queueNotice.offer.title')}
        </h2>
        <p className="text-sm text-neutral-700 dark:text-neutral-200">
          {failed ? t('web:mover.queueNotice.sendFailed.body') : t('web:mover.queueNotice.offer.body')}
        </p>
        {failed ? (
          <button
            type="button"
            onClick={onDone}
            className="w-full rounded-xl bg-primary-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-primary-700"
          >
            {t('common:action.ok.cta')}
          </button>
        ) : (
          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onDone}
              disabled={phase === 'sending'}
              className="flex-1 rounded-xl border border-neutral-200 px-4 py-3 text-sm font-semibold text-neutral-700 hover:bg-neutral-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
            >
              {t('common:action.notNow.cta')}
            </button>
            <button
              type="button"
              onClick={() => void send()}
              disabled={phase === 'sending'}
              className="flex-1 rounded-xl bg-primary-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-primary-700 disabled:opacity-60"
            >
              {t('web:mover.queueNotice.send.cta')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
