'use client'

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cleanCode, isCompleteCode, resendSecondsLeft } from '@/lib/payout-view'

/**
 * The emailed 6-digit code (plan `payouts/0.master.md` §5): where it was sent
 * (masked), the field, and "send a new code" once per minute. Used before a
 * withdrawal and before the link to Stripe's bank settings.
 *
 * `onSubmit` and `onResend` answer with the sentence to show when they fail,
 * or null when they went through.
 */

interface Props {
  emailHint: string
  /** When the current code was sent: the resend button waits a minute from here. */
  sentAtMs: number
  submitLabel: string
  busyLabel: string
  onSubmit: (code: string) => Promise<string | null>
  onResend: () => Promise<string | null>
  onCancel: () => void
}

export default function PayoutCodePanel({ emailHint, sentAtMs, submitLabel, busyLabel, onSubmit, onResend, onCancel }: Props) {
  const { t } = useTranslation()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [resending, setResending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const secondsLeft = resendSecondsLeft(sentAtMs, nowMs)
  const waiting = secondsLeft > 0
  useEffect(() => {
    if (!waiting) return
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [waiting, sentAtMs])

  const submit = async () => {
    if (!isCompleteCode(code) || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    const failure = await onSubmit(code)
    setBusy(false)
    if (failure) {
      setError(failure)
      setCode('')
    }
  }

  const resend = async () => {
    if (waiting || resending || busy) return
    setResending(true)
    setError(null)
    setNotice(null)
    const failure = await onResend()
    setResending(false)
    setNowMs(Date.now())
    if (failure) {
      setError(failure)
    } else {
      setCode('')
      setNotice(t('web:mover.payout.code.resent'))
    }
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <p className="text-sm text-neutral-600 dark:text-neutral-300">
        {emailHint ? t('web:mover.payout.code.body', { email: emailHint }) : t('web:mover.payout.code.bodyNoHint')}
      </p>
      <label className="block">
        <span className="text-sm font-medium text-neutral-700 dark:text-neutral-200">{t('web:mover.payout.code.label')}</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          value={code}
          onChange={(e) => setCode(cleanCode(e.target.value))}
          disabled={busy}
          placeholder="000000"
          className="mt-1 block w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-center font-mono text-2xl tracking-[0.4em] text-neutral-900 placeholder:text-neutral-300 focus:border-primary-500 focus:ring-primary-500 disabled:opacity-60 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder:text-neutral-600"
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {notice && <p className="text-sm text-green-700 dark:text-green-300">{notice}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={!isCompleteCode(code) || busy}
          className="flex-1 rounded-full bg-primary-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-10"
        >
          {busy ? busyLabel : submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-full px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-800"
        >
          {t('web:mover.payout.cancel.cta')}
        </button>
      </div>
      <button
        type="button"
        onClick={() => void resend()}
        disabled={waiting || resending || busy}
        className="text-sm font-medium text-primary-600 hover:text-primary-700 disabled:cursor-not-allowed disabled:text-neutral-400 dark:text-primary-400 dark:hover:text-primary-300 dark:disabled:text-neutral-500"
      >
        {waiting
          ? t('web:mover.payout.code.resend.wait', { seconds: secondsLeft })
          : t('web:mover.payout.code.resend.cta')}
      </button>
    </form>
  )
}
