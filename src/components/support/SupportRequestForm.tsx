'use client'

import {
  SUPPORT_REFERENCE_MAX,
  SUPPORT_TEXT_MAX,
  SUPPORT_TEXT_MIN,
  SUPPORT_TYPES,
  type SupportRefType,
  type SupportType,
} from '@/lib/report-rules'
import { submitSupportRequest } from '@/lib/reports'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** Structured link when opened from a context (e.g. a report outcome). */
  refType?: SupportRefType
  refId?: string | null
  initialType?: SupportType
}

/**
 * Contact support / appeal a decision (plan legal/11, phase D; gap D8). One
 * form for the client page and the mover settings page; the `submitreport`
 * function stores it and acknowledges it with a notification.
 */
// i18n-keys: legal:support.type.complaint.label, legal:support.type.appeal.label, legal:support.type.other.label
export default function SupportRequestForm({ refType = 'none', refId = null, initialType = 'complaint' }: Props) {
  const { t } = useTranslation()
  const [type, setType] = useState<SupportType>(initialType)
  const [reference, setReference] = useState('')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  const submit = async () => {
    if (sending) return
    if (text.trim().length < SUPPORT_TEXT_MIN) {
      setErrorKey('errors:support.textRequired')
      return
    }
    setSending(true)
    setErrorKey(null)
    const outcome = await submitSupportRequest({
      type,
      refType,
      refId: refType === 'none' ? null : refId,
      reference: reference.trim() || null,
      text: text.trim(),
    })
    setSending(false)
    if (outcome.status === 'sent') setSent(true)
    else setErrorKey(outcome.errorKey)
  }

  if (sent) {
    return (
      <div className="rounded-2xl border border-green-200 bg-green-50 p-6 dark:border-green-800 dark:bg-green-900/20">
        <h2 className="text-lg font-semibold text-green-800 dark:text-green-200">{t('legal:support.sent.title')}</h2>
        <p className="mt-1 text-sm text-green-700 dark:text-green-300">{t('legal:support.sent.body')}</p>
      </div>
    )
  }

  const field =
    'mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-primary-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-white'

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <p className="text-sm text-neutral-600 dark:text-neutral-300">{t('legal:support.intro')}</p>

      <fieldset>
        <legend className="text-sm font-medium text-neutral-800 dark:text-neutral-200">{t('legal:support.type.label')}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {SUPPORT_TYPES.map((s) => (
            <label
              key={s}
              className={`cursor-pointer rounded-full border px-4 py-2 text-sm ${
                type === s
                  ? 'border-primary-500 bg-primary-600/5 text-primary-700 dark:text-primary-300'
                  : 'border-neutral-200 text-neutral-700 hover:border-neutral-300 dark:border-neutral-700 dark:text-neutral-200'
              }`}
            >
              <input type="radio" name="support-type" value={s} checked={type === s} onChange={() => setType(s)} className="sr-only" />
              {t(`legal:support.type.${s}.label`)}
            </label>
          ))}
        </div>
      </fieldset>

      <label className="block text-sm font-medium text-neutral-800 dark:text-neutral-200">
        {t('legal:support.reference.label')}
        <input
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          maxLength={SUPPORT_REFERENCE_MAX}
          placeholder={t('legal:support.reference.placeholder')}
          className={field}
        />
      </label>

      <label className="block text-sm font-medium text-neutral-800 dark:text-neutral-200">
        {t('legal:support.text.label')}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          maxLength={SUPPORT_TEXT_MAX}
          placeholder={t('legal:support.text.placeholder')}
          className={field}
        />
      </label>

      {errorKey && <p className="text-sm text-red-600">{t(errorKey)}</p>}

      <button
        type="submit"
        disabled={sending || !text.trim()}
        className="rounded-full bg-primary-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {t('legal:support.submit.cta')}
      </button>
    </form>
  )
}
