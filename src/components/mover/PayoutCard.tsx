'use client'

import {
  BanknotesIcon,
  BuildingLibraryIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  NoSymbolIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import PayoutAppReturn from '@/components/mover/PayoutAppReturn'
import PayoutBankChangePanel from '@/components/mover/PayoutBankChangePanel'
import PayoutWithdrawPanel from '@/components/mover/PayoutWithdrawPanel'
import { formatDate, formatDateTime, formatDateWith, formatMoney } from '@/lib/format'
import {
  holdActive,
  isSafeExternalUrl,
  payoutReturnKind,
  payoutStatusKey,
  payoutStatusTone,
  toPayoutRow,
  toPayoutRows,
  toPayoutStatus,
  type PayoutReturnKind,
  type PayoutRow,
  type PayoutStatus,
} from '@/lib/payout-view'
import { callPayouts, payoutErrorMessage } from '@/lib/payouts-client'

/**
 * "Payouts" on the mover's earnings page (plan `payouts/0.master.md` §8, §12):
 * what can be withdrawn now, what is released next Monday, the bank account
 * Stripe holds (or the setup button), holds and freezes, Withdraw, the payout
 * history, and "Change bank account".
 *
 * Also the page Stripe returns to: `?payout=return` re-reads the account from
 * Stripe, `?payout=refresh` (the setup link expired) offers the setup again,
 * and `&app=1` adds the way back to the mover app.
 */

type Mode = 'idle' | 'withdraw' | 'bank'

/** Refusals of the whole account, not of an amount: Withdraw is switched off. */
const BLOCKING = ['payout.notEnabled', 'payout.setupIncomplete', 'payout.frozen', 'payout.onHold', 'payout.tooSoon', 'payout.notVerified']

// i18n-keys: web:mover.payout.hold.bank, web:mover.payout.hold.email, web:mover.payout.hold.phone
// i18n-keys: web:mover.payout.hold.password, web:mover.payout.hold.admin
const holdKey = (reason: string | null) => `web:mover.payout.hold.${reason ?? 'admin'}`

export default function PayoutCard() {
  const { t } = useTranslation()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  // Read once: the address is cleaned below, the answer to it stays on screen.
  const [returned] = useState<PayoutReturnKind | null>(() => payoutReturnKind(searchParams.get('payout')))
  const [fromApp] = useState(() => returned !== null && searchParams.get('app') === '1')

  const [status, setStatus] = useState<PayoutStatus | null>(null)
  const [rows, setRows] = useState<PayoutRow[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('idle')
  const [opening, setOpening] = useState(false)
  const [retrying, setRetrying] = useState<string | null>(null)

  const load = useCallback(
    async (refresh: boolean) => {
      const [statusRes, listRes] = await Promise.all([
        callPayouts('status', refresh ? { refresh: true } : {}),
        callPayouts('list'),
      ])
      if (listRes.ok) setRows(toPayoutRows(listRes.data.payouts))
      const next = statusRes.ok ? toPayoutStatus(statusRes.data) : null
      if (next) {
        setStatus(next)
        setLoadError(null)
      } else if (!statusRes.ok && statusRes.fnCode === 'payout.notEnabled') {
        setStatus(toPayoutStatus({ enabled: false }))
        setLoadError(null)
      } else {
        setLoadError(t('web:mover.payout.error.load'))
      }
    },
    [t],
  )

  const loaded = useRef(false)
  useEffect(() => {
    if (loaded.current) return
    loaded.current = true
    void load(returned !== null)
    // The answer is in state: a reload must not ask Stripe again.
    if (returned !== null) router.replace(pathname)
  }, [load, returned, router, pathname])

  // Back on this tab (after Stripe's dashboard, or the emailed code): the bank
  // or a hold may have changed.
  const bankVisited = useRef(false)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !loaded.current) return
      // After Stripe's bank settings, have the account re-read from Stripe once.
      void load(bankVisited.current)
      bankVisited.current = false
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [load])

  const startSetup = async () => {
    setOpening(true)
    setError(null)
    const res = await callPayouts('onboard')
    if (res.ok && isSafeExternalUrl(res.data.url)) {
      window.location.assign(res.data.url)
      return
    }
    setOpening(false)
    setError(res.ok ? t('web:mover.payout.error.generic') : payoutErrorMessage(t, res, { holdUntil: status?.holdUntil }))
  }

  const retry = async (row: PayoutRow) => {
    setRetrying(row.id)
    setError(null)
    const res = await callPayouts('retry', { payoutId: row.id })
    setRetrying(null)
    if (!res.ok) {
      setError(payoutErrorMessage(t, res, { holdUntil: status?.holdUntil }))
      return
    }
    const updated = toPayoutRow(res.data.payout)
    if (updated) setRows((list) => list.map((r) => (r.id === updated.id ? updated : r)))
    void load(false)
  }

  const appReturn = fromApp ? <PayoutAppReturn /> : null

  if (!status) {
    return (
      <section className="mb-6">
        {appReturn}
        {loadError && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 text-sm text-neutral-500 shadow-sm dark:bg-neutral-800 dark:text-neutral-400">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void load(false)}
              className="rounded-full bg-neutral-100 px-4 py-1.5 font-medium text-neutral-700 hover:bg-neutral-200 dark:bg-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-600"
            >
              {t('common:action.tryAgain.cta')}
            </button>
          </div>
        )}
      </section>
    )
  }

  // Not offered in this market: one line, nothing to press.
  if (!status.enabled) {
    return (
      <section className="mb-6">
        {appReturn}
        <div className="rounded-2xl bg-white p-4 shadow-sm dark:bg-neutral-800">
          <div className="flex items-center gap-2 text-sm font-semibold text-neutral-700 dark:text-neutral-200">
            <BanknotesIcon className="h-5 w-5 text-neutral-400" />
            {t('web:mover.payout.title')}
          </div>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-300">{t('web:mover.payout.notEnabled.body')}</p>
        </div>
      </section>
    )
  }

  const currency = status.currency
  const money = (amountCents: number) => formatMoney(amountCents / 100, { currency })
  const ready = status.setupStatus === 'ready' && status.payoutsEnabled
  const onHold = holdActive(status.holdUntil, Date.now())
  const belowMinimum = status.withdrawableCents < Math.max(status.minCents, 1)
  const blocking = status.refusal && BLOCKING.includes(status.refusal) ? status.refusal : null
  const canWithdraw = ready && !status.frozen && !onHold && !blocking && !belowMinimum
  // Holds, freezes and the setup have their own lines; this is for the rest.
  const otherRefusal =
    ready && blocking && !['payout.frozen', 'payout.onHold', 'payout.setupIncomplete'].includes(blocking)
      ? payoutErrorMessage(t, { fnCode: blocking }, { holdUntil: status.holdUntil })
      : null

  const returnNotice =
    returned === 'refresh' && !ready
      ? { tone: 'amber' as const, text: t('web:mover.payout.return.expired') }
      : returned !== null
        ? ready
          ? { tone: 'green' as const, text: t('web:mover.payout.return.complete') }
          : { tone: 'blue' as const, text: t('web:mover.payout.return.pending') }
        : null

  const setupButton = (
    <button
      type="button"
      onClick={() => void startSetup()}
      disabled={opening}
      className="rounded-full bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-10"
    >
      {opening
        ? t('web:mover.payout.setup.opening.cta')
        : status.setupStatus === 'none'
          ? t('web:mover.payout.setup.cta')
          : t('web:mover.payout.setup.continue.cta')}
    </button>
  )

  return (
    <section className="mb-6">
      {appReturn}
      <div className="rounded-2xl bg-white p-4 shadow-sm dark:bg-neutral-800">
        <div className="flex items-center gap-2 text-sm font-semibold text-neutral-700 dark:text-neutral-200">
          <BanknotesIcon className="h-5 w-5 text-primary-600 dark:text-primary-400" />
          {t('web:mover.payout.title')}
        </div>

        {returnNotice && (
          <p
            className={clsx(
              'mt-3 rounded-xl border px-3 py-2 text-sm',
              returnNotice.tone === 'green' && 'border-green-200 bg-green-50 text-green-800 dark:border-green-500/50 dark:bg-neutral-900 dark:text-green-300',
              returnNotice.tone === 'blue' && 'border-primary-200 bg-primary-50 text-primary-800 dark:border-primary-500/50 dark:bg-neutral-900 dark:text-primary-300',
              returnNotice.tone === 'amber' && 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/50 dark:bg-neutral-900 dark:text-amber-300',
            )}
          >
            {returnNotice.text}
          </p>
        )}

        <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-300">{t('web:mover.payout.available.label')}</p>
        <p className="text-3xl font-bold break-words text-neutral-900 dark:text-neutral-100">{money(status.withdrawableCents)}</p>

        <dl className="mt-3 space-y-1.5 text-sm">
          <div className="flex items-start justify-between gap-3">
            <dt className="flex min-w-0 items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
              <ClockIcon className="h-4 w-4 flex-shrink-0 text-neutral-400" />
              {status.nextReleaseAt
                ? t('web:mover.payout.pending.label', {
                    date: formatDateWith(status.nextReleaseAt, { weekday: 'long', day: 'numeric', month: 'short' }),
                  })
                : t('web:mover.payout.pending.undated')}
            </dt>
            <dd className="flex-shrink-0 font-semibold text-neutral-900 dark:text-neutral-100">{money(status.pendingCents)}</dd>
          </div>
          {status.heldCents > 0 && (
            <div className="flex items-start justify-between gap-3">
              <dt className="flex min-w-0 items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                <ExclamationTriangleIcon className="h-4 w-4 flex-shrink-0 text-amber-500" />
                {t('web:mover.payout.held.label')}
              </dt>
              <dd className="flex-shrink-0 font-semibold text-neutral-900 dark:text-neutral-100">{money(status.heldCents)}</dd>
            </div>
          )}
          {ready && (
            <div className="flex items-start justify-between gap-3">
              <dt className="flex min-w-0 items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                <BuildingLibraryIcon className="h-4 w-4 flex-shrink-0 text-neutral-400" />
                {t('web:mover.payout.bank.label')}
              </dt>
              <dd className="min-w-0 truncate font-semibold text-neutral-900 dark:text-neutral-100">
                {[status.bankName, status.bankLast4 ? `•••• ${status.bankLast4}` : null].filter(Boolean).join(' ') ||
                  t('web:mover.payout.bank.connected')}
              </dd>
            </div>
          )}
        </dl>

        {status.frozen && (
          <p className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/50 dark:bg-neutral-900 dark:text-red-300">
            <NoSymbolIcon className="mt-0.5 h-4 w-4 flex-shrink-0" />
            {t('web:mover.payout.frozen.body')}
          </p>
        )}
        {onHold && (
          <p className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/50 dark:bg-neutral-900 dark:text-amber-300">
            <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 flex-shrink-0" />
            {t(holdKey(status.holdReason), { date: formatDateTime(status.holdUntil) })}
          </p>
        )}
        {otherRefusal && <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">{otherRefusal}</p>}
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        {!ready ? (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-neutral-600 dark:text-neutral-300">
              {status.setupStatus === 'restricted'
                ? t('web:mover.payout.setup.restricted.body')
                : status.setupStatus === 'none'
                  ? t('web:mover.payout.setup.body')
                  : t('web:mover.payout.setup.pending.body')}
            </p>
            {setupButton}
          </div>
        ) : mode === 'idle' ? (
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setError(null)
                  setMode('withdraw')
                }}
                disabled={!canWithdraw}
                className="rounded-full bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-10"
              >
                {t('web:mover.payout.withdraw.cta')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null)
                  setMode('bank')
                }}
                className="rounded-full px-4 py-2 text-sm font-medium text-primary-600 hover:bg-primary-50 dark:text-primary-400 dark:hover:bg-neutral-700"
              >
                {t('web:mover.payout.bank.change.cta')}
              </button>
            </div>
            {belowMinimum && !status.frozen && !onHold && !blocking && (
              <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                {t('web:mover.payout.minimum.helper', { amount: money(status.minCents) })}
              </p>
            )}
          </div>
        ) : mode === 'withdraw' ? (
          <PayoutWithdrawPanel status={status} onRequested={() => void load(false)} onClose={() => setMode('idle')} />
        ) : (
          <PayoutBankChangePanel
            holdUntil={status.holdUntil}
            onOpened={() => {
              bankVisited.current = true
            }}
            onClose={() => setMode('idle')}
          />
        )}

        <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">{t('web:mover.payout.helper')}</p>
      </div>

      {rows.length > 0 && (
        <>
          <h2 className="mt-6 mb-3 text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            {t('web:mover.payout.history.title')}
          </h2>
          <ul className="divide-y divide-neutral-100 rounded-2xl bg-white shadow-sm dark:divide-neutral-700 dark:bg-neutral-800">
            {rows.map((row) => {
              const tone = payoutStatusTone(row.status)
              return (
                <li key={row.id} className="p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-neutral-900 dark:text-neutral-100">
                        {formatMoney(row.amountCents / 100, { currency: row.currency })}
                      </p>
                      <p className="truncate text-sm text-neutral-500 dark:text-neutral-400">
                        {[
                          row.createdAt ? formatDate(row.createdAt) : null,
                          row.arrivalDate && (row.status === 'in_transit' || row.status === 'transferred')
                            ? t('web:mover.payout.history.arrival', { date: formatDate(row.arrivalDate) })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <span
                      className={clsx(
                        'flex-shrink-0 rounded-full px-2.5 py-1 text-xs font-medium',
                        tone === 'green' && 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300',
                        tone === 'blue' && 'bg-primary-100 text-primary-700 dark:bg-primary-500/15 dark:text-primary-300',
                        tone === 'red' && 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300',
                      )}
                    >
                      {t(payoutStatusKey(row.status))}
                    </span>
                  </div>
                  {row.status === 'bank_failed' && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 text-sm text-neutral-600 dark:text-neutral-300">
                        {t('web:mover.payout.history.bankFailed.helper')}
                      </p>
                      <button
                        type="button"
                        onClick={() => void retry(row)}
                        disabled={retrying !== null}
                        className="rounded-full bg-neutral-100 px-4 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-200 disabled:opacity-50 dark:bg-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-600"
                      >
                        {retrying === row.id ? t('web:mover.payout.history.retrying.cta') : t('web:mover.payout.history.retry.cta')}
                      </button>
                    </div>
                  )}
                  {row.status === 'failed' && (
                    <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-300">{t('web:mover.payout.history.failed.helper')}</p>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}
