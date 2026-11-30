import { describe, expect, it } from 'vitest'

import { visibleMoveReview } from '@/lib/move-review'
import {
  classifyReportResponse,
  classifySupportResponse,
  REPORT_ERROR_CODES,
  SUPPORT_ERROR_CODES,
} from '@/lib/reports'

/** Web reports and support requests (plan legal/11, phase D): what the function's answer means. */
describe('classifyReportResponse', () => {
  it('reads a stored report', () => {
    expect(classifyReportResponse(200, JSON.stringify({ ok: true, duplicate: false, reportId: 'r1' }))).toEqual({
      status: 'sent',
      reportId: 'r1',
      duplicate: false,
    })
  })

  it('reads a duplicate', () => {
    expect(classifyReportResponse(200, JSON.stringify({ ok: true, duplicate: true, reportId: 'r0' }))).toEqual({
      status: 'sent',
      reportId: 'r0',
      duplicate: true,
    })
  })

  it.each([...REPORT_ERROR_CODES])('maps %s to its sentence', (code) => {
    expect(classifyReportResponse(400, JSON.stringify({ error: 'x', fnCode: code }))).toEqual({
      status: 'failed',
      errorKey: `errors:${code}`,
    })
  })

  it('falls back for an unknown code, a malformed body and a 2xx without ok', () => {
    const fallback = { status: 'failed', errorKey: 'legal:report.failed.error' }
    expect(classifyReportResponse(500, JSON.stringify({ fnCode: 'generic.unexpected' }))).toEqual(fallback)
    expect(classifyReportResponse(500, '<html>')).toEqual(fallback)
    expect(classifyReportResponse(200, '')).toEqual(fallback)
    expect(classifyReportResponse(200, JSON.stringify({ ok: true }))).toEqual(fallback)
    expect(classifyReportResponse(400, JSON.stringify({ fnCode: 'support.rateLimited' }))).toEqual(fallback)
  })
})

describe('classifySupportResponse', () => {
  it('reads a stored request', () => {
    expect(classifySupportResponse(200, JSON.stringify({ ok: true, requestId: 's1' }))).toEqual({ status: 'sent', requestId: 's1' })
  })

  it.each([...SUPPORT_ERROR_CODES])('maps %s to its sentence', (code) => {
    expect(classifySupportResponse(429, JSON.stringify({ fnCode: code }))).toEqual({ status: 'failed', errorKey: `errors:${code}` })
  })

  it('falls back otherwise', () => {
    const fallback = { status: 'failed', errorKey: 'legal:support.failed.error' }
    expect(classifySupportResponse(500, 'nope')).toEqual(fallback)
    expect(classifySupportResponse(400, JSON.stringify({ fnCode: 'report.self' }))).toEqual(fallback)
  })
})

describe('visibleMoveReview', () => {
  it('leaves a hidden review out', () => {
    expect(visibleMoveReview([{ $id: 'a', rating: 2, comment: 'meh', hidden: true }])).toBeNull()
    expect(visibleMoveReview([{ $id: 'b', rating: 4, comment: '  ' }])).toEqual({ id: 'b', rating: 4, comment: null })
    expect(visibleMoveReview([])).toBeNull()
  })
})
