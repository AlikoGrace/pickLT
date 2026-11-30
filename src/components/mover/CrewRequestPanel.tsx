'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { UserGroupIcon } from '@heroicons/react/24/outline'

import { formatMoney } from '@/lib/format'
import { formatCountdown } from '@/components/PendingOfferPrompt'
import { CLIENT_CONFIRM_SECONDS } from '@/lib/pending-offer'
import {
  clientDeadlineAfterAnswer,
  crewAnswerPayload,
  crewStatusPayload,
  moverCanAnswer,
  readMoverCrewStatus,
  readNegotiation,
  type MoverCrewStatus,
  type MoverDecision,
} from '@/lib/crew-negotiation-view'

type Busy = MoverDecision | null

/**
 * The client asks this mover for a smaller crew on a higher price (plan
 * crew/3, part 2). Opened from the `crew_request` notification: the mover
 * cannot read the unassigned move, so the negotiation id is the way in.
 * Accept, suggest a size between the ask and their own crew, or decline.
 * Renders nothing when the request is no longer open, unless it was opened
 * from the bell (then it says so).
 */
export default function CrewRequestPanel({
  negotiationId,
  explicit,
  onClose,
  onAccepted,
  onClientDeadline,
}: {
  negotiationId: string
  /** Opened on purpose (the bell): say so when the request is gone, rather than nothing. */
  explicit: boolean
  onClose: () => void
  /** The move is now this mover's. */
  onAccepted: (moveId: string) => void
  /** The client's answer is now due at this time (the waiting screen waits that long). */
  onClientDeadline: (moveId: string, iso: string) => void
}) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<MoverCrewStatus | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [busy, setBusy] = useState<Busy>(null)
  const [countering, setCountering] = useState(false)
  const [counterCrew, setCounterCrew] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [closedText, setClosedText] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/mover/crew-negotiation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(crewStatusPayload(negotiationId)),
        })
        const data = await res.json().catch(() => ({}))
        if (cancelled) return
        const parsed = res.ok ? readMoverCrewStatus(data) : null
        setStatus(parsed)
        if (!parsed && typeof data.error === 'string') setClosedText(data.error)
        if (parsed && moverCanAnswer(parsed, Date.now()) && parsed.negotiation?.expiresAt) {
          onClientDeadline(parsed.moveId, parsed.negotiation.expiresAt)
        }
      } catch {
        if (!cancelled) setClosedText(t('errors:network.generic.error'))
      } finally {
        if (!cancelled) setLoaded(true)
      }
    })()
    return () => {
      cancelled = true
    }
    // onClientDeadline is a stable callback from the host.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [negotiationId, t])

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const open = moverCanAnswer(status, nowMs)

  // Not answerable (any more): close by itself unless opened on purpose.
  useEffect(() => {
    if (loaded && !open && !explicit && !busy) onClose()
  }, [loaded, open, explicit, busy, onClose])

  const answer = useCallback(
    async (decision: MoverDecision) => {
      if (!status || busy) return
      if (decision === 'counter' && counterCrew === null) return
      setBusy(decision)
      setError(null)
      try {
        const res = await fetch('/api/mover/crew-negotiation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(crewAnswerPayload(negotiationId, decision, counterCrew ?? undefined)),
        })
        const data = await res.json().catch(() => ({}))
        if (res.ok && data.ok) {
          if (decision === 'accept') {
            onAccepted(typeof data.moveId === 'string' ? data.moveId : status.moveId)
            onClose()
            return
          }
          const due = clientDeadlineAfterAnswer({
            decision,
            negotiation: readNegotiation(data.negotiation),
            nowMs: Date.now(),
            clientConfirmSeconds: CLIENT_CONFIRM_SECONDS,
          })
          if (due) onClientDeadline(status.moveId, due)
          onClose()
          return
        }
        if (res.status === 409) {
          // The request closed meanwhile (the client answered, or time ran out).
          setStatus(null)
          setClosedText(typeof data.error === 'string' && data.error ? data.error : t('booking:pricing.crewNegotiation.expired'))
          return
        }
        setError(typeof data.error === 'string' && data.error ? data.error : t('errors:mover.acceptFailed.error'))
      } catch {
        setError(t('errors:network.generic.error'))
      } finally {
        setBusy(null)
      }
    },
    [status, busy, counterCrew, negotiationId, onAccepted, onClose, onClientDeadline, t],
  )

  if (!loaded) return null
  if (!open || !status?.negotiation) {
    if (!explicit) return null
    return (
      <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="crew-request-closed">
        <div className="w-full max-w-md space-y-3 rounded-3xl bg-white p-6 shadow-2xl dark:bg-neutral-800">
          <p id="crew-request-closed" className="text-sm text-neutral-700 dark:text-neutral-200">
            {closedText ?? t('errors:crewNegotiation.notOpen')}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-xl bg-primary-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-primary-700"
          >
            {t('common:action.ok.cta')}
          </button>
        </div>
      </div>
    )
  }

  const n = status.negotiation
  const currency = status.currency
  const left = Math.max(0, Math.ceil((Date.parse(n.expiresAt ?? '') - nowMs) / 1000))
  const canCounter = status.counterOptions.length > 0

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="crew-request-title">
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl dark:bg-neutral-800">
        <div className="bg-primary-600 p-5 text-white">
          <div className="flex items-center gap-2">
            <UserGroupIcon className="h-6 w-6" />
            <h2 id="crew-request-title" className="text-lg font-bold">
              {t('booking:pricing.crewNegotiation.moverRequestTitle')}
            </h2>
          </div>
          <p className="mt-2 text-sm font-medium tabular-nums" aria-live="polite">
            {t('web:mover.request.offer.waiting.countdown.label', { time: formatCountdown(left) })}
          </p>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-sm text-neutral-700 dark:text-neutral-200">
            {t('booking:pricing.crewNegotiation.moverRequestBody', {
              count: n.requestedCrew ?? 0,
              amount: formatMoney(n.requestedTotal, { currency }),
              payout: formatMoney(status.requestedPayout, { currency }),
            })}
          </p>

          {countering && (
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm text-neutral-500 dark:text-neutral-400">
                {t('booking:pricing.crewNegotiation.counterHelper')}
              </legend>
              {status.counterOptions.map((o) => (
                <label
                  key={o.crew}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 px-3 py-2 text-sm ${
                    counterCrew === o.crew
                      ? 'border-primary-600 bg-primary-50 dark:bg-primary-950'
                      : 'border-neutral-200 dark:border-neutral-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="crew-counter"
                    value={o.crew}
                    checked={counterCrew === o.crew}
                    onChange={() => setCounterCrew(o.crew)}
                    className="text-primary-600"
                  />
                  <span className="text-neutral-800 dark:text-neutral-100">
                    {t('booking:pricing.crewNegotiation.moverRequestBody', {
                      count: o.crew,
                      amount: formatMoney(o.total, { currency }),
                      payout: formatMoney(o.payout, { currency }),
                    })}
                  </span>
                </label>
              ))}
            </fieldset>
          )}

          {error && (
            <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-200" role="alert">
              {error}
            </p>
          )}

          {countering ? (
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setCountering(false)
                  setCounterCrew(null)
                }}
                disabled={busy !== null}
                className="flex-1 rounded-xl border-2 border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
              >
                {t('common:action.back.cta')}
              </button>
              <button
                type="button"
                onClick={() => answer('counter')}
                disabled={busy !== null || counterCrew === null}
                className="flex-[2] rounded-xl bg-primary-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'counter' ? t('common:state.submitting.label') : t('booking:pricing.crewNegotiation.send')}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => answer('accept')}
                disabled={busy !== null}
                className="w-full rounded-xl bg-primary-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'accept' ? t('common:state.accepting.label') : t('booking:pricing.crewNegotiation.accept')}
              </button>
              {canCounter && (
                <button
                  type="button"
                  onClick={() => setCountering(true)}
                  disabled={busy !== null}
                  className="w-full rounded-xl border-2 border-primary-600 px-4 py-3 text-sm font-semibold text-primary-700 transition-colors hover:bg-primary-50 disabled:opacity-50 dark:text-primary-300 dark:hover:bg-neutral-700"
                >
                  {t('booking:pricing.crewNegotiation.counter')}
                </button>
              )}
              <button
                type="button"
                onClick={() => answer('decline')}
                disabled={busy !== null}
                className="w-full rounded-xl border-2 border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
              >
                {busy === 'decline' ? t('common:state.declining.label') : t('booking:pricing.crewNegotiation.decline')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
