/**
 * Browser calls to this site's `/api/mover/payouts` route (plan
 * `pickltmobile/.agent/plans/payouts/0.master.md` §12). The route answers like
 * the function does: its JSON on success, `{ ok: false, error, fnCode,
 * fnParams? }` and a status on a refusal.
 */

import type { TFunction } from 'i18next'

import { formatDateTime } from '@/lib/format'
import { installHeaders } from '@/lib/install-id'
import { payoutErrorKey, type PayoutAction } from '@/lib/payout-view'

export type PayoutCallResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; fnCode: string; fnParams: Record<string, unknown>; httpStatus: number }

const FAILED: PayoutCallResult = { ok: false, fnCode: 'generic.unexpected', fnParams: {}, httpStatus: 0 }

/** Read a route answer. Exported for the tests. */
export function classifyPayoutCall(status: number, text: string): PayoutCallResult {
  let obj: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>
  } catch {
    obj = null
  }
  if (status >= 200 && status < 300 && obj && obj.ok !== false) return { ok: true, data: obj }
  const fnParams =
    obj?.fnParams && typeof obj.fnParams === 'object' && !Array.isArray(obj.fnParams)
      ? (obj.fnParams as Record<string, unknown>)
      : {}
  return {
    ok: false,
    fnCode: typeof obj?.fnCode === 'string' && obj.fnCode ? obj.fnCode : 'generic.unexpected',
    fnParams,
    httpStatus: status,
  }
}

export async function callPayouts(action: PayoutAction, body: Record<string, unknown> = {}): Promise<PayoutCallResult> {
  try {
    const res = await fetch('/api/mover/payouts', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...installHeaders() },
      body: JSON.stringify({ ...body, action }),
    })
    return classifyPayoutCall(res.status, await res.text())
  } catch {
    return FAILED
  }
}

/**
 * A refusal in the reader's language. `holdUntil` (from the last status) dates
 * a hold the function did not date itself; `minimum` (formatted money) names
 * the smallest payout when the function did not.
 */
export function payoutErrorMessage(
  t: TFunction,
  failure: { fnCode: string; fnParams?: Record<string, unknown> },
  context: { holdUntil?: string | null; minimum?: string } = {},
): string {
  const params: Record<string, unknown> = { ...(failure.fnParams ?? {}) }
  if (failure.fnCode === 'payout.onHold') {
    const until = typeof params.until === 'string' && params.until ? params.until : context.holdUntil
    // A hold nobody can date still has to read as a sentence.
    if (!until || !Number.isFinite(Date.parse(until))) return t('web:mover.payout.hold.undated')
    // The function names the instant `until`; the sentence takes it as `{{date}}`.
    params.date = formatDateTime(until)
    delete params.until
  }
  if (failure.fnCode === 'payout.belowMinimum' && (params.amount == null || params.currency == null)) {
    return context.minimum
      ? t('web:mover.payout.minimum.helper', { amount: context.minimum })
      : t('errors:payout.invalidAmount')
  }
  return t(payoutErrorKey(failure.fnCode), params)
}
