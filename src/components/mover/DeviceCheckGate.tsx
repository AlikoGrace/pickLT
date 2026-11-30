'use client'

import { ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  checkDevice,
  confirmDevice,
  deviceErrorKey,
  sendDeviceCode,
  type CodeChannel,
  type DeviceCheck,
} from '@/lib/device-client'

/**
 * Sign-in from a different phone, web mover side (plan legal/8 in
 * pickltmobile). Runs `registerdevice` `check` when the mover dashboard opens
 * (and again when the tab comes back to the front). A browser the mover has
 * not confirmed sees the confirmation panel instead of the page; the server
 * refuses work and money from it regardless. A failed check never blocks: the
 * server gate is what protects.
 */
export default function DeviceCheckGate({ userId, onSignOut, children }: { userId: string; onSignOut: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  const [check, setCheck] = useState<DeviceCheck | null>(null)
  const [sent, setSent] = useState<{ channel: CodeChannel; destination: string | null } | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const forRef = useRef(userId)

  const run = useCallback(async () => {
    const id = userId
    try {
      const res = await checkDevice()
      if (forRef.current === id) setCheck(res)
    } catch {
      if (forRef.current === id) setCheck(null)
    }
  }, [userId])

  useEffect(() => {
    forRef.current = userId
    setCheck(null)
    setSent(null)
    void run()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void run()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [userId, run])

  if (check?.status !== 'confirmRequired') return <>{children}</>

  const hasSms = !!check.channels?.sms
  const hasEmail = !!check.channels?.email

  const send = async (channel: CodeChannel) => {
    if (busy) return
    setBusy(true)
    setProblem(null)
    try {
      setSent(await sendDeviceCode(channel))
      setCode('')
    } catch (err) {
      setProblem(t(deviceErrorKey(err, 'errors:generic.fallback')))
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    if (busy || !/^\d{6}$/.test(code)) return
    setBusy(true)
    setProblem(null)
    try {
      await confirmDevice(code)
      setCheck({ status: 'trusted', channels: null })
    } catch (err) {
      setProblem(t(deviceErrorKey(err, 'errors:generic.fallback')))
    } finally {
      setBusy(false)
    }
  }

  const primary =
    'w-full rounded-xl bg-primary-600 px-4 py-3 text-sm font-semibold text-white hover:bg-primary-700 disabled:opacity-50'
  const secondary =
    'w-full rounded-xl border border-neutral-300 px-4 py-3 text-sm font-semibold text-neutral-800 hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-100 dark:hover:bg-neutral-800'
  const link = 'text-sm font-medium text-primary-600 hover:underline disabled:opacity-50 dark:text-primary-400'

  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <div className="space-y-5 rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-700 dark:bg-neutral-800">
        <div className="space-y-2">
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">{t('auth:deviceCheck.title')}</h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-300">{t('auth:deviceCheck.body')}</p>
        </div>

        {sent ? (
          <div className="space-y-4">
            <p className="text-sm text-neutral-600 dark:text-neutral-300">
              {t('auth:deviceCheck.sentTo', { destination: sent.destination ?? '' })}
            </p>
            <label className="block space-y-1">
              <span className="text-sm font-medium text-neutral-800 dark:text-neutral-200">{t('auth:deviceCheck.codeLabel')}</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full rounded-xl border border-neutral-300 bg-white px-4 py-3 text-center text-lg tracking-[0.4em] dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
              />
            </label>
            <button type="button" className={primary} onClick={confirm} disabled={busy || code.length !== 6}>
              {t('auth:deviceCheck.confirm')}
            </button>
            <div className="flex flex-col items-center gap-2">
              <button type="button" className={link} onClick={() => send(sent.channel)} disabled={busy}>
                {t('auth:deviceCheck.resend')}
              </button>
              {sent.channel === 'sms' && hasEmail ? (
                <button type="button" className={link} onClick={() => send('email')} disabled={busy}>
                  {t('auth:deviceCheck.emailInstead')}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {hasSms ? (
              <button type="button" className={primary} onClick={() => send('sms')} disabled={busy}>
                {t('auth:deviceCheck.sendSms')}
              </button>
            ) : null}
            {hasEmail ? (
              <button type="button" className={hasSms ? secondary : primary} onClick={() => send('email')} disabled={busy}>
                {t('auth:deviceCheck.sendEmail')}
              </button>
            ) : null}
          </div>
        )}

        {problem ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {problem}
          </p>
        ) : null}

        <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('auth:deviceCheck.help')}</p>
        <div className="text-center">
          <button type="button" className="text-sm text-neutral-500 hover:underline dark:text-neutral-400" onClick={onSignOut} disabled={busy}>
            {t('auth:deviceCheck.signOut')}
          </button>
        </div>
      </div>
    </div>
  )
}
