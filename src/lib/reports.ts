/**
 * Reports and support requests from the web (plan
 * `pickltmobile/.agent/plans/legal/11.reporting-moderation-and-appeals.md`, phase D).
 *
 * The call goes straight to the `submitreport` Appwrite function with the
 * browser's own Appwrite session (the path `chat.ts` and `account-delete.ts`
 * use), so the function sees the reporter through `x-appwrite-user-id`. The
 * classifiers are pure and are what the tests exercise.
 */

import type { ReportReason, ReportTargetType, SupportRefType, SupportType } from '@/lib/report-rules'

export const SUBMIT_REPORT_FUNCTION = process.env.NEXT_PUBLIC_FUNCTION_SUBMIT_REPORT || 'submitreport'

/** fnCodes with their own sentence in the `errors` namespace. */
export const REPORT_ERROR_CODES = [
  'report.invalidTarget',
  'report.invalidReason',
  'report.textRequired',
  'report.textTooLong',
  'report.notFound',
  'report.notParty',
  'report.self',
  'report.rateLimited',
] as const

export const SUPPORT_ERROR_CODES = [
  'support.invalidType',
  'support.invalidReference',
  'support.textRequired',
  'support.textTooLong',
  'support.rateLimited',
] as const

export type ReportOutcome =
  | { status: 'sent'; reportId: string; duplicate: boolean }
  | { status: 'failed'; errorKey: string }

export type SupportOutcome = { status: 'sent'; requestId: string } | { status: 'failed'; errorKey: string }

function parse(body: string): Record<string, unknown> | null {
  try {
    const v: unknown = body ? JSON.parse(body) : null
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function errorKey(obj: Record<string, unknown> | null, known: readonly string[], fallback: string): string {
  const code = typeof obj?.fnCode === 'string' ? obj.fnCode : ''
  return known.includes(code) ? `errors:${code}` : fallback
}

// i18n-keys: errors:report.invalidTarget, errors:report.invalidReason, errors:report.textRequired
// i18n-keys: errors:report.textTooLong, errors:report.notFound, errors:report.notParty
// i18n-keys: errors:report.self, errors:report.rateLimited, legal:report.failed.error
export function classifyReportResponse(status: number, body: string): ReportOutcome {
  const obj = parse(body)
  if (status >= 200 && status < 300 && obj?.ok === true && typeof obj.reportId === 'string') {
    return { status: 'sent', reportId: obj.reportId, duplicate: obj.duplicate === true }
  }
  return { status: 'failed', errorKey: errorKey(obj, REPORT_ERROR_CODES, 'legal:report.failed.error') }
}

// i18n-keys: errors:support.invalidType, errors:support.invalidReference, errors:support.textRequired
// i18n-keys: errors:support.textTooLong, errors:support.rateLimited, legal:support.failed.error
export function classifySupportResponse(status: number, body: string): SupportOutcome {
  const obj = parse(body)
  if (status >= 200 && status < 300 && obj?.ok === true && typeof obj.requestId === 'string') {
    return { status: 'sent', requestId: obj.requestId }
  }
  return { status: 'failed', errorKey: errorKey(obj, SUPPORT_ERROR_CODES, 'legal:support.failed.error') }
}

async function execute(payload: Record<string, unknown>): Promise<{ status: number; body: string }> {
  // Imported here so the pure helpers above load without the browser SDK.
  const [{ ExecutionMethod }, { functions }] = await Promise.all([import('appwrite'), import('@/lib/appwrite')])
  const execution = await functions.createExecution({
    functionId: SUBMIT_REPORT_FUNCTION,
    body: JSON.stringify(payload),
    async: false,
    xpath: '/',
    method: ExecutionMethod.POST,
    headers: { 'content-type': 'application/json' },
  })
  return { status: execution.responseStatusCode, body: execution.responseBody }
}

export async function submitReport(input: {
  targetType: ReportTargetType
  targetId: string
  reason: ReportReason
  text?: string | null
}): Promise<ReportOutcome> {
  try {
    const { status, body } = await execute({ action: 'report', ...input })
    return classifyReportResponse(status, body)
  } catch {
    return { status: 'failed', errorKey: 'legal:report.failed.error' }
  }
}

export async function submitSupportRequest(input: {
  type: SupportType
  refType?: SupportRefType
  refId?: string | null
  reference?: string | null
  text: string
}): Promise<SupportOutcome> {
  try {
    const { status, body } = await execute({ action: 'support', ...input })
    return classifySupportResponse(status, body)
  } catch {
    return { status: 'failed', errorKey: 'legal:support.failed.error' }
  }
}
