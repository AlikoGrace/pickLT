'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { deviceErrorKey, listDevices, removeDevice, type DeviceRow } from '@/lib/device-client'
import { formatDateTime } from '@/lib/format'

/**
 * "Your devices" on the web mover settings page (plan legal/8 in
 * pickltmobile): the phones and browsers on the account, each with Remove.
 * This browser is marked and cannot be removed here. A removed device is
 * asked to confirm again the next time it is used.
 */
export default function DeviceListSection({ className }: { className?: string }) {
  const { t } = useTranslation()
  const [devices, setDevices] = useState<DeviceRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setDevices(await listDevices())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const remove = async (id: string) => {
    setBusy(true)
    setMessage(null)
    try {
      await removeDevice(id)
      setDevices((list) => (list ?? []).filter((d) => d.id !== id))
      setMessage(t('profile:devices.removed'))
    } catch (err) {
      setMessage(t(deviceErrorKey(err, 'profile:devices.removeFailed')))
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  // i18n-keys: profile:devices.platform.android, profile:devices.platform.ios, profile:devices.platform.web
  const name = (row: DeviceRow) =>
    row.label || (row.platform ? t(`profile:devices.platform.${row.platform}`) : t('profile:devices.unnamed'))

  return (
    <section className={`rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-700 dark:bg-neutral-800 ${className ?? ''}`}>
      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{t('profile:devices.title')}</h2>
      <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{t('profile:devices.intro')}</p>

      {failed ? <p className="mt-3 text-sm text-red-600 dark:text-red-400">{t('profile:devices.loadFailed')}</p> : null}
      {devices && devices.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">{t('profile:devices.empty')}</p>
      ) : null}

      <ul className="mt-3 divide-y divide-neutral-200 dark:divide-neutral-700">
        {(devices ?? []).map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-neutral-900 dark:text-neutral-100">{name(row)}</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {row.current
                  ? t('profile:devices.thisDevice')
                  : !row.trusted
                    ? t('profile:devices.pending')
                    : row.lastSeenAt
                      ? t('profile:devices.lastUsed', { date: formatDateTime(row.lastSeenAt) })
                      : ''}
              </p>
            </div>
            {row.current ? null : confirming === row.id ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => remove(row.id)}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {t('profile:devices.remove')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(null)}
                  className="rounded-lg px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-700"
                >
                  {t('common:action.cancel.cta')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(row.id)}
                className="text-sm font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
              >
                {t('profile:devices.remove')}
              </button>
            )}
            {confirming === row.id ? (
              <p className="w-full text-xs text-neutral-500 dark:text-neutral-400">{t('profile:devices.removeConfirm.body')}</p>
            ) : null}
          </li>
        ))}
      </ul>

      {message ? (
        <p role="status" className="mt-2 text-sm text-neutral-700 dark:text-neutral-300">
          {message}
        </p>
      ) : null}
      <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">{t('profile:devices.reinstallNote')}</p>
    </section>
  )
}
