'use client'

import { REPORT_OTHER_TEXT_MIN, REPORT_REASONS, REPORT_TEXT_MAX, type ReportReason, type ReportTargetType } from '@/lib/report-rules'
import { submitReport } from '@/lib/reports'
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  open: boolean
  onClose: () => void
  targetType: ReportTargetType
  targetId: string
}

type Phase = { kind: 'form' } | { kind: 'sent'; duplicate: boolean }

/**
 * Report a user, review, message or move (plan legal/11, phase D). Reasons
 * come from the shared rules; "False or misleading review" is offered for
 * reviews only. The function decides who may report what; this only collects.
 */
// i18n-keys: legal:report.reason.spam.label, legal:report.reason.harassment.label,
// i18n-keys: legal:report.reason.fraud.label, legal:report.reason.unsafe.label,
// i18n-keys: legal:report.reason.illegal.label, legal:report.reason.inappropriate.label,
// i18n-keys: legal:report.reason.fakeReview.label, legal:report.reason.other.label
export default function ReportDialog({ open, onClose, targetType, targetId }: Props) {
  const { t } = useTranslation()
  const [reason, setReason] = useState<ReportReason | null>(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'form' })

  useEffect(() => {
    if (!open) return
    setReason(null)
    setText('')
    setErrorKey(null)
    setPhase({ kind: 'form' })
  }, [open, targetType, targetId])

  const reasons = REPORT_REASONS.filter((r) => r !== 'fakeReview' || targetType === 'review')
  const needsText = reason === 'other' && text.trim().length < REPORT_OTHER_TEXT_MIN

  const submit = async () => {
    if (!reason || sending) return
    if (needsText) {
      setErrorKey('legal:report.text.requiredHint')
      return
    }
    setSending(true)
    setErrorKey(null)
    const outcome = await submitReport({ targetType, targetId, reason, text: text.trim() || null })
    setSending(false)
    if (outcome.status === 'sent') setPhase({ kind: 'sent', duplicate: outcome.duplicate })
    else setErrorKey(outcome.errorKey)
  }

  return (
    <Dialog open={open} onClose={() => !sending && onClose()} className="relative z-[60]">
      <div className="fixed inset-0 bg-black/40" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-xl dark:bg-neutral-900">
          <div className="flex items-start justify-between gap-4">
            <DialogTitle className="text-lg font-semibold text-neutral-900 dark:text-white">
              {phase.kind === 'sent' ? t('legal:report.sent.title') : t('legal:report.sheet.title')}
            </DialogTitle>
            <button
              type="button"
              onClick={onClose}
              disabled={sending}
              aria-label={t('web:chat.close.cta')}
              className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>

          {phase.kind === 'sent' ? (
            <>
              <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-300">
                {phase.duplicate ? t('legal:report.duplicate.body') : t('legal:report.sent.body')}
              </p>
              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-full bg-primary-600 px-5 py-2 text-sm font-semibold text-white hover:bg-primary-700"
                >
                  {t('common:action.done.cta')}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">{t('legal:report.sheet.intro')}</p>
              <div className="mt-4 space-y-2" role="radiogroup">
                {reasons.map((r) => (
                  <label
                    key={r}
                    className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-2.5 text-sm ${
                      reason === r
                        ? 'border-primary-500 bg-primary-600/5 text-primary-700 dark:text-primary-300'
                        : 'border-neutral-200 text-neutral-800 hover:border-neutral-300 dark:border-neutral-700 dark:text-neutral-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="report-reason"
                      value={r}
                      checked={reason === r}
                      onChange={() => setReason(r)}
                      className="text-primary-600 focus:ring-primary-500"
                    />
                    {t(`legal:report.reason.${r}.label`)}
                  </label>
                ))}
              </div>
              <label className="mt-4 block text-sm font-medium text-neutral-800 dark:text-neutral-200">
                {t('legal:report.text.label')}
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={3}
                  maxLength={REPORT_TEXT_MAX}
                  placeholder={t('legal:report.text.placeholder')}
                  className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-primary-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-white"
                />
              </label>
              {errorKey && <p className="mt-2 text-sm text-red-600">{t(errorKey)}</p>}
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={sending}
                  className="rounded-full px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100 disabled:opacity-60 dark:text-neutral-300 dark:hover:bg-neutral-800"
                >
                  {t('common:action.cancel.cta')}
                </button>
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={!reason || sending}
                  className="rounded-full bg-primary-600 px-5 py-2 text-sm font-semibold text-white hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {t('legal:report.submit.cta')}
                </button>
              </div>
            </>
          )}
        </DialogPanel>
      </div>
    </Dialog>
  )
}
