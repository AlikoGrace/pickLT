'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatDistanceKm, formatMoney } from '@/lib/format'
import { parsePendingOffer, priceIncrease, secondsLeft, type CrewNegotiationState } from '@/lib/pending-offer'
import { clientPriceRiseCopy } from '@/lib/price-rise-copy'
import {
  canAskSmallerCrew,
  clientCrewNotice,
  clientCrewView,
  crewAskPayload,
  crewOptionsPayload,
  crewRespondPayload,
  effectiveNegotiation,
  promptDeadline,
  readCrewOptions,
  readNegotiation,
  respondOutcome,
  type ClientDecision,
  type CrewOption,
} from '@/lib/crew-negotiation-view'
import { helperShortfall, helperShortfallMessage } from '@/lib/crew-shortfall'

/** `m:ss`, the same in every language. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

type Busy = 'accept' | 'decline' | 'ask' | ClientDecision | null

/**
 * The client's prompt for a mover's higher price (plan pricing/8, option B).
 *
 * A mover other than the one the client chose accepted, and their drive to
 * the pickup address makes the move cost more. The move is not assigned until
 * the client says yes; no answer within the countdown counts as a no, and the
 * server closes the offer. Renders nothing unless `moves.pendingOffer` holds an
 * offer that is still open.
 *
 * When a smaller crew costs less, the client can ask this mover for one (plan
 * crew/3, part 2): pick a size, wait for the mover, then answer a counter
 * (accept it, take the original price, or find another mover). A declined or
 * unanswered ask brings back Confirm / Decline with a line saying so.
 */
export default function PendingOfferPrompt({
  moveId,
  pendingOffer,
  currency,
  onResolved,
}: {
  moveId: string | null | undefined
  /** `moves.pendingOffer` as stored: a JSON string, an object, or nothing. */
  pendingOffer: unknown
  /** The move's currency (plan currency/0): the offer is in it. Omit for the user's own. */
  currency?: string | null
  /** Called after the server took the answer (or said the offer is gone), so the page can reload the move. */
  onResolved?: (outcome: 'accepted' | 'declined' | 'closed') => void
}) {
  const { t } = useTranslation()
  const parsed = useMemo(() => parsePendingOffer(pendingOffer), [pendingOffer])
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [busy, setBusy] = useState<Busy>(null)
  // The request this client already answered (or was told is gone): the row
  // may take a moment to lose its `pendingOffer`.
  const [answeredRequestId, setAnsweredRequestId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)

  // The crew negotiation (plan crew/3): sizes on offer, the one this page just
  // asked for (until the row catches up), and whether the picker is open.
  const [crewOptions, setCrewOptions] = useState<{ requestId: string; options: CrewOption[] } | null>(null)
  const [localNegotiation, setLocalNegotiation] = useState<{ requestId: string; n: CrewNegotiationState } | null>(null)
  const [picking, setPicking] = useState(false)
  const [pickedCrew, setPickedCrew] = useState<number | null>(null)

  const negotiation = parsed
    ? effectiveNegotiation(parsed.negotiation, localNegotiation?.requestId === parsed.requestId ? localNegotiation.n : null)
    : null
  const deadline = parsed ? promptDeadline(parsed.expiresAt, negotiation) : null
  const expiresMs = deadline ? Date.parse(deadline) : null
  useEffect(() => {
    if (expiresMs === null) return
    setNowMs(Date.now())
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [expiresMs])

  const offer = parsed && deadline && Date.parse(deadline) > nowMs ? { ...parsed, expiresAt: deadline } : null
  const showPrompt = !!offer && !!moveId && offer.requestId !== answeredRequestId

  // The sizes the client may ask for, once per price prompt with no negotiation yet.
  const openRequestId = showPrompt && !negotiation ? offer.requestId : null
  useEffect(() => {
    if (!openRequestId || !moveId) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/moves/crew-negotiation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(crewOptionsPayload(moveId)),
        })
        const data = await res.json().catch(() => ({}))
        if (!cancelled) setCrewOptions({ requestId: openRequestId, options: res.ok && data.ok ? readCrewOptions(data) : [] })
      } catch {
        if (!cancelled) setCrewOptions({ requestId: openRequestId, options: [] })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [openRequestId, moveId])

  const options = offer && crewOptions?.requestId === offer.requestId ? crewOptions.options : []
  const view = clientCrewView({ negotiation, picking, nowMs })
  const crewNotice = clientCrewNotice(negotiation, nowMs)

  /** The offer is gone (answered too late, or the move went elsewhere). */
  const closeAsGone = (fnCode: unknown) => {
    if (!offer) return
    // i18n-keys: errors:offer.notPending, errors:offer.expired
    const code = fnCode === 'offer.notPending' || fnCode === 'offer.expired' ? fnCode : 'offer.expired'
    setAnsweredRequestId(offer.requestId)
    setNotice({ kind: 'error', text: t(`errors:${code}`) })
    onResolved?.('closed')
  }

  const askCrew = async () => {
    if (!offer || !moveId || busy || pickedCrew === null) return
    setBusy('ask')
    setNotice(null)
    try {
      const res = await fetch('/api/moves/crew-negotiation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(crewAskPayload(moveId, pickedCrew)),
      })
      const data = await res.json().catch(() => ({}))
      const n = res.ok && data.ok ? readNegotiation(data.negotiation) : null
      if (n) {
        setLocalNegotiation({ requestId: offer.requestId, n })
        setPicking(false)
        return
      }
      if (data.fnCode === 'offer.notPending' || data.fnCode === 'offer.expired') {
        closeAsGone(data.fnCode)
        return
      }
      setNotice({ kind: 'error', text: data.error || t('web:priceConfirm.failed.error') })
    } catch {
      setNotice({ kind: 'error', text: t('web:priceConfirm.failed.error') })
    } finally {
      setBusy(null)
    }
  }

  const respond = async (decision: ClientDecision) => {
    if (!offer || !moveId || busy) return
    setBusy(decision)
    setNotice(null)
    try {
      const res = await fetch('/api/moves/crew-negotiation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(crewRespondPayload(moveId, decision)),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.ok) {
        const outcome = respondOutcome(decision)
        setAnsweredRequestId(offer.requestId)
        if (outcome === 'declined') setNotice({ kind: 'info', text: t('web:priceConfirm.declined.notice') })
        onResolved?.(outcome)
        return
      }
      if (data.fnCode === 'offer.notPending' || data.fnCode === 'offer.expired') {
        closeAsGone(data.fnCode)
        return
      }
      setNotice({ kind: 'error', text: data.error || t('web:priceConfirm.failed.error') })
    } catch {
      setNotice({ kind: 'error', text: t('web:priceConfirm.failed.error') })
    } finally {
      setBusy(null)
    }
  }

  const answer = async (decision: 'accept' | 'decline') => {
    if (!offer || !moveId || busy) return
    setBusy(decision)
    setNotice(null)
    try {
      const res = await fetch('/api/moves/offer-decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moveId, decision }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.ok) {
        setAnsweredRequestId(offer.requestId)
        if (decision === 'decline') setNotice({ kind: 'info', text: t('web:priceConfirm.declined.notice') })
        onResolved?.(decision === 'accept' ? 'accepted' : 'declined')
        return
      }
      if (res.status === 409) {
        closeAsGone(data.fnCode)
        return
      }
      setNotice({ kind: 'error', text: data.error || t('web:priceConfirm.failed.error') })
    } catch {
      setNotice({ kind: 'error', text: t('web:priceConfirm.failed.error') })
    } finally {
      setBusy(null)
    }
  }

  if (!showPrompt) {
    if (!notice) return null
    return (
      <div className="fixed inset-x-0 bottom-4 z-[90] flex justify-center px-4" role="status">
        <div
          className={`flex max-w-md items-start gap-3 rounded-2xl px-4 py-3 text-sm shadow-xl ${
            notice.kind === 'error'
              ? 'bg-red-50 text-red-800 ring-1 ring-red-200 dark:bg-red-950 dark:text-red-200 dark:ring-red-800'
              : 'bg-white text-neutral-800 ring-1 ring-neutral-200 dark:bg-neutral-800 dark:text-neutral-100 dark:ring-neutral-700'
          }`}
        >
          <p className="flex-1">{notice.text}</p>
          <button type="button" onClick={() => setNotice(null)} className="font-semibold underline">
            {t('common:action.ok.cta')}
          </button>
        </div>
      </div>
    )
  }

  const left = secondsLeft(offer, nowMs)
  const copy = clientPriceRiseCopy(offer)
  const increase = priceIncrease(offer)

  return (
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center bg-black/60 p-4 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pending-offer-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl ring-2 ring-amber-400/60 dark:bg-neutral-800">
        <div className="bg-amber-500 px-5 py-4 text-white">
          <h2 id="pending-offer-title" className="text-lg font-bold">
            {t('web:priceConfirm.title')}
          </h2>
          <p className="mt-1 text-sm font-medium tabular-nums" aria-live="polite">
            {t('web:priceConfirm.countdown.label', { time: formatCountdown(left) })}
          </p>
        </div>

        <div className="space-y-4 p-5">
          {view === 'price' && (
            <>
              <p className="text-sm text-neutral-700 dark:text-neutral-200">
                {t(copy.leadKey, copy.leadParams)} {t(copy.reasonKey)}
              </p>

              <dl className="space-y-2 text-sm">
                {copy.showDistance && (
                  <div className="flex justify-between gap-4">
                    <dt className="text-neutral-500 dark:text-neutral-400">{t('web:priceConfirm.distance.label')}</dt>
                    <dd className="font-medium text-neutral-900 dark:text-neutral-100">{formatDistanceKm(offer.approachM / 1000)}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-4">
                  <dt className="text-neutral-500 dark:text-neutral-400">{t('web:priceConfirm.previous.label')}</dt>
                  <dd className="font-medium text-neutral-900 dark:text-neutral-100">{formatMoney(offer.previousTotal, { currency })}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-neutral-500 dark:text-neutral-400">{t('web:priceConfirm.difference.label')}</dt>
                  <dd className="font-medium text-amber-700 dark:text-amber-300">+{formatMoney(increase, { currency })}</dd>
                </div>
                <div className="flex justify-between gap-4 border-t border-neutral-200 pt-2 text-base dark:border-neutral-700">
                  <dt className="font-semibold text-neutral-900 dark:text-neutral-100">{t('web:priceConfirm.new.label')}</dt>
                  <dd className="font-bold text-neutral-900 dark:text-neutral-100">{formatMoney(offer.total, { currency })}</dd>
                </div>
              </dl>

              {(() => {
                // This mover brings fewer extra helpers than asked; those are not billed (BACKLOG 27).
                const short = helperShortfallMessage(helperShortfall(offer))
                return short ? (
                  <p className="text-xs text-amber-700 dark:text-amber-400">{t(short.key, short.params)}</p>
                ) : null
              })()}
              <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('web:priceConfirm.helper')}</p>

              {crewNotice && (
                // i18n-keys: booking:pricing.crewNegotiation.declined, booking:pricing.crewNegotiation.expired
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200" role="status">
                  {t(`booking:pricing.crewNegotiation.${crewNotice}`)}
                </p>
              )}
            </>
          )}

          {view === 'picker' && (
            <fieldset className="space-y-2">
              <legend className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                {t('booking:pricing.crewNegotiation.askTitle')}
              </legend>
              <p className="pb-1 text-sm text-neutral-500 dark:text-neutral-400">{t('booking:pricing.crewNegotiation.askHelper')}</p>
              {options.map((o) => (
                <label
                  key={o.crew}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 px-3 py-2 text-sm ${
                    pickedCrew === o.crew
                      ? 'border-primary-600 bg-primary-50 dark:bg-primary-950'
                      : 'border-neutral-200 dark:border-neutral-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="crew-ask"
                    value={o.crew}
                    checked={pickedCrew === o.crew}
                    onChange={() => setPickedCrew(o.crew)}
                    className="text-primary-600"
                  />
                  <span className="text-neutral-800 dark:text-neutral-100">
                    {t('booking:pricing.crewNegotiation.option', { count: o.crew, amount: formatMoney(o.total, { currency }) })}
                  </span>
                </label>
              ))}
            </fieldset>
          )}

          {view === 'waiting' && negotiation && (
            <div className="space-y-2" role="status">
              <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                {t('booking:pricing.crewNegotiation.waiting')}
              </p>
              {negotiation.requestedCrew !== null && negotiation.requestedTotal !== null && (
                <p className="text-sm text-neutral-700 dark:text-neutral-200">
                  {t('booking:pricing.crewNegotiation.option', {
                    count: negotiation.requestedCrew,
                    amount: formatMoney(negotiation.requestedTotal, { currency }),
                  })}
                </p>
              )}
            </div>
          )}

          {view === 'counter' && negotiation && (
            <div className="space-y-2">
              <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                {t('booking:pricing.crewNegotiation.counterTitle')}
              </h3>
              <p className="text-sm text-neutral-700 dark:text-neutral-200">
                {t('booking:pricing.crewNegotiation.counterBody', {
                  count: negotiation.counterCrew ?? 0,
                  amount: formatMoney(negotiation.counterTotal ?? null, { currency }),
                })}
              </p>
            </div>
          )}

          {notice?.kind === 'error' && (
            <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-200" role="alert">
              {notice.text}
            </p>
          )}

          {view === 'price' && (
            <>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => answer('decline')}
                  disabled={busy !== null}
                  className="flex-1 rounded-xl border-2 border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
                >
                  {busy === 'decline' ? t('common:state.declining.label') : t('web:priceConfirm.decline.cta')}
                </button>
                <button
                  type="button"
                  onClick={() => answer('accept')}
                  disabled={busy !== null}
                  className="flex-[2] rounded-xl bg-primary-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === 'accept'
                    ? t('common:state.accepting.label')
                    : t('web:priceConfirm.accept.cta', { amount: formatMoney(offer.total, { currency }) })}
                </button>
              </div>
              {canAskSmallerCrew(options, negotiation) && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null)
                    setPickedCrew(options[0]?.crew ?? null)
                    setPicking(true)
                  }}
                  disabled={busy !== null}
                  className="w-full rounded-xl px-4 py-2 text-sm font-semibold text-primary-700 underline-offset-2 hover:underline disabled:opacity-50 dark:text-primary-300"
                >
                  {t('booking:pricing.crewNegotiation.askAction')}
                </button>
              )}
            </>
          )}

          {view === 'picker' && (
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setPicking(false)}
                disabled={busy !== null}
                className="flex-1 rounded-xl border-2 border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
              >
                {t('common:action.back.cta')}
              </button>
              <button
                type="button"
                onClick={askCrew}
                disabled={busy !== null || pickedCrew === null}
                className="flex-[2] rounded-xl bg-primary-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'ask' ? t('common:state.submitting.label') : t('booking:pricing.crewNegotiation.send')}
              </button>
            </div>
          )}

          {view === 'counter' && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => respond('accept')}
                disabled={busy !== null}
                className="w-full rounded-xl bg-primary-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'accept' ? t('common:state.accepting.label') : t('booking:pricing.crewNegotiation.accept')}
              </button>
              <button
                type="button"
                onClick={() => respond('original')}
                disabled={busy !== null}
                className="w-full rounded-xl border-2 border-primary-600 px-4 py-3 text-sm font-semibold text-primary-700 transition-colors hover:bg-primary-50 disabled:opacity-50 dark:text-primary-300 dark:hover:bg-neutral-700"
              >
                {busy === 'original'
                  ? t('common:state.accepting.label')
                  : t('booking:pricing.crewNegotiation.takeOriginal', { amount: formatMoney(offer.total, { currency }) })}
              </button>
              <button
                type="button"
                onClick={() => respond('search')}
                disabled={busy !== null}
                className="w-full rounded-xl border-2 border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
              >
                {busy === 'search' ? t('common:state.declining.label') : t('booking:pricing.crewNegotiation.backToSearch')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
