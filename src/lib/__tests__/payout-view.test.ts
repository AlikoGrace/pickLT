import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { LOCALES } from '../i18n-config'
import { classifyPayoutCall, payoutErrorMessage } from '../payouts-client'
import {
  PAYOUT_ACTIONS,
  PAYOUT_ACTION_FIELDS,
  PAYOUT_APP_RETURN_URL,
  PAYOUT_ERROR_FALLBACK,
  amountRefusal,
  centsToInput,
  cleanCode,
  holdActive,
  isCompleteCode,
  isPayoutAction,
  isPayoutAppReturn,
  isSafeExternalUrl,
  parseAmountToCents,
  payoutErrorKey,
  payoutReturnKind,
  payoutStatusKey,
  payoutStatusTone,
  resendSecondsLeft,
  toPayoutChallenge,
  toPayoutRows,
  toPayoutStatus,
} from '../payout-view'

/** The web side of mover payouts (plan payouts/0, §12): shapes, entry rules, labels and copy. */

const CATALOG_ROOT = path.resolve(__dirname, '../../locales')
const catalog = (locale: string, ns: string): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(path.join(CATALOG_ROOT, locale, `${ns}.json`), 'utf8'))

function lookup(root: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((node, seg) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[seg] : undefined), root)
}

/** `web:mover.payout.title` → the English string, or undefined. */
function english(fullKey: string): unknown {
  const [ns, key] = fullKey.split(':')
  return lookup(catalog('en', ns), key)
}

function strings(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]]
  if (!node || typeof node !== 'object') return []
  return Object.entries(node).flatMap(([k, v]) => strings(v, prefix ? `${prefix}.${k}` : k))
}

describe('payout actions', () => {
  it('are the seven mover actions of the contract, and not the Stripe event', () => {
    expect([...PAYOUT_ACTIONS].sort()).toEqual(['challenge', 'dashboard', 'list', 'onboard', 'retry', 'status', 'withdraw'])
    expect(isPayoutAction('withdraw')).toBe(true)
    for (const bad of ['stripe_event', 'reconcile', '', null, undefined, 7, ['status']]) expect(isPayoutAction(bad)).toBe(false)
  })

  it('never let the browser name the channel, an account or a bank', () => {
    const all = Object.values(PAYOUT_ACTION_FIELDS).flat()
    for (const field of ['via', 'platform', 'raw', 'signature', 'userId', 'destination', 'iban', 'stripeAccountId']) {
      expect(all).not.toContain(field)
    }
    expect(PAYOUT_ACTION_FIELDS.withdraw).toEqual(['challengeId', 'code'])
    expect(PAYOUT_ACTION_FIELDS.challenge).toEqual(['purpose', 'amountCents'])
  })
})

describe('payout replies', () => {
  it('reads a status and gives every field a safe value', () => {
    const s = toPayoutStatus({
      ok: true,
      enabled: true,
      setupStatus: 'ready',
      payoutsEnabled: true,
      bankLast4: '3000',
      bankName: 'STRIPE TEST BANK',
      holdUntil: null,
      holdReason: null,
      frozen: false,
      currency: 'EUR',
      balanceCents: 24701,
      withdrawableCents: 18701,
      pendingCents: 6000,
      heldCents: 0,
      promoCreditCents: 0,
      minCents: 1000,
      nextReleaseAt: '2026-12-13T23:00:00.000Z',
      lastPayoutAt: null,
      refusal: null,
    })
    expect(s).toMatchObject({ enabled: true, setupStatus: 'ready', bankLast4: '3000', withdrawableCents: 18701, pendingCents: 6000, minCents: 1000, refusal: null })

    expect(toPayoutStatus({ enabled: 'yes', setupStatus: 'weird', withdrawableCents: -5, holdReason: 'other' })).toMatchObject({
      enabled: false,
      setupStatus: 'none',
      payoutsEnabled: false,
      withdrawableCents: 0,
      holdReason: null,
      currency: 'EUR',
    })
    expect(toPayoutStatus(null)).toBeNull()
    expect(toPayoutStatus([])).toBeNull()
  })

  it('reads the payout list and skips rows without an id', () => {
    const rows = toPayoutRows([
      { id: 'po_1', amountCents: 18701, currency: 'EUR', status: 'paid', arrivalDate: '2026-12-10T00:00:00.000Z', failureCode: null, createdAt: '2026-12-08T10:00:00.000Z' },
      { amountCents: 5 },
      'nonsense',
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'po_1', amountCents: 18701, status: 'paid' })
    expect(toPayoutRows(undefined)).toEqual([])
  })

  it('reads a challenge', () => {
    expect(toPayoutChallenge({ ok: true, challengeId: 'ch_1', expiresAt: '2026-12-08T10:10:00.000Z', emailHint: 'm***@example.com' })).toEqual({
      challengeId: 'ch_1',
      expiresAt: '2026-12-08T10:10:00.000Z',
      emailHint: 'm***@example.com',
    })
    expect(toPayoutChallenge({ ok: true })).toBeNull()
  })

  it('knows when a hold is still running', () => {
    const now = Date.parse('2026-12-09T12:00:00.000Z')
    expect(holdActive('2026-12-10T12:00:00.000Z', now)).toBe(true)
    expect(holdActive('2026-12-09T11:59:59.000Z', now)).toBe(false)
    expect(holdActive(null, now)).toBe(false)
    expect(holdActive('nonsense', now)).toBe(false)
  })

  it('classifies a route answer', () => {
    expect(classifyPayoutCall(200, '{"ok":true,"url":"https://connect.stripe.com/x"}')).toEqual({
      ok: true,
      data: { ok: true, url: 'https://connect.stripe.com/x' },
    })
    expect(classifyPayoutCall(403, '{"ok":false,"fnCode":"payout.onHold","fnParams":{"until":"2026-12-10T12:00:00.000Z"}}')).toEqual({
      ok: false,
      fnCode: 'payout.onHold',
      fnParams: { until: '2026-12-10T12:00:00.000Z' },
      httpStatus: 403,
    })
    expect(classifyPayoutCall(200, '{"ok":false,"fnCode":"otp.invalid"}')).toMatchObject({ ok: false, fnCode: 'otp.invalid' })
    expect(classifyPayoutCall(502, '<html>')).toMatchObject({ ok: false, fnCode: 'generic.unexpected', fnParams: {} })
  })
})

describe('payout amount entry', () => {
  it('reads what a mover types, with a comma or a point', () => {
    expect(parseAmountToCents('187,01')).toBe(18701)
    expect(parseAmountToCents('187.01')).toBe(18701)
    expect(parseAmountToCents('187')).toBe(18700)
    expect(parseAmountToCents('187,5')).toBe(18750)
    expect(parseAmountToCents(' 10.00 ')).toBe(1000)
    expect(parseAmountToCents('1.234,56')).toBe(123456)
    expect(parseAmountToCents('1,234.56')).toBe(123456)
    expect(parseAmountToCents('1 234,56')).toBe(123456)
    expect(parseAmountToCents('1.234')).toBe(123400)
    // Three digits after the only mark read as thousands; the amount is shown back before the code is entered.
    expect(parseAmountToCents('10,001')).toBe(1000100)
    expect(parseAmountToCents('0,01')).toBe(1)
  })

  it('refuses what is not a positive amount with at most two decimals', () => {
    for (const bad of ['', '0', '0,00', '-5', 'abc', '12,345,6', '1.2.3', '10.0001', '1,2345', '€10', '1e3', '12..5', ',50']) {
      expect(parseAmountToCents(bad), bad).toBeNull()
    }
  })

  it('shows cents as a plain decimal', () => {
    expect(centsToInput(18701)).toBe('187.01')
    expect(centsToInput(1000)).toBe('10.00')
    expect(parseAmountToCents(centsToInput(18701))).toBe(18701)
  })

  it('checks the amount against the minimum and what is available', () => {
    const status = { withdrawableCents: 18701, minCents: 1000 }
    expect(amountRefusal(18701, status)).toBeNull()
    expect(amountRefusal(1000, status)).toBeNull()
    expect(amountRefusal(999, status)).toBe('payout.belowMinimum')
    expect(amountRefusal(18702, status)).toBe('payout.aboveAvailable')
    expect(amountRefusal(null, status)).toBe('payout.invalidAmount')
    expect(amountRefusal(0, status)).toBe('payout.invalidAmount')
    expect(amountRefusal(10.5, status)).toBe('payout.invalidAmount')
  })
})

describe('payout code entry', () => {
  it('keeps six digits of what was typed or pasted', () => {
    expect(cleanCode('12 34-56')).toBe('123456')
    expect(cleanCode('1234567')).toBe('123456')
    expect(cleanCode('abc')).toBe('')
    expect(isCompleteCode('012345')).toBe(true)
    expect(isCompleteCode('12345')).toBe(false)
  })

  it('allows a new code once a minute', () => {
    const sent = 1_000_000
    expect(resendSecondsLeft(sent, sent)).toBe(60)
    expect(resendSecondsLeft(sent, sent + 500)).toBe(60)
    expect(resendSecondsLeft(sent, sent + 59_001)).toBe(1)
    expect(resendSecondsLeft(sent, sent + 60_000)).toBe(0)
    expect(resendSecondsLeft(sent, sent + 120_000)).toBe(0)
  })
})

describe('payout copy', () => {
  const CONTRACT_CODES = [
    'payout.notEnabled',
    'payout.setupIncomplete',
    'payout.frozen',
    'payout.onHold',
    'payout.tooSoon',
    'payout.belowMinimum',
    'payout.aboveAvailable',
    'payout.invalidAmount',
    'payout.notVerified',
    'payout.transferFailed',
    'payout.tryLater',
    'payout.notFound',
    'otp.invalid',
    'otp.expired',
    'otp.tooManyAttempts',
    'otp.cooldown',
    'mover.notAMover',
    'api.unauthorized',
    'device.notTrusted',
  ]

  it('every code of the contract has a sentence of its own', () => {
    for (const code of CONTRACT_CODES) {
      const key = payoutErrorKey(code)
      expect(key, code).not.toBe(PAYOUT_ERROR_FALLBACK)
      expect(typeof english(key), key).toBe('string')
    }
    expect(payoutErrorKey('payout.onHold')).toBe('errors:payout.onHold')
    expect(payoutErrorKey('otp.invalid')).toBe('errors:otp.invalid')
  })

  it('anything else falls back to a sentence that exists', () => {
    for (const code of ['generic.unexpected', 'payout.somethingNew', '', null, undefined]) {
      expect(payoutErrorKey(code)).toBe(PAYOUT_ERROR_FALLBACK)
    }
    expect(typeof english(PAYOUT_ERROR_FALLBACK)).toBe('string')
  })

  it('every status of a payout has a label', () => {
    for (const status of ['requested', 'transferred', 'in_transit', 'paid', 'bank_failed', 'failed']) {
      expect(typeof english(payoutStatusKey(status)), status).toBe('string')
    }
    expect(payoutStatusKey('something_new')).toBe(payoutStatusKey('requested'))
    expect(payoutStatusTone('paid')).toBe('green')
    expect(payoutStatusTone('bank_failed')).toBe('red')
    expect(payoutStatusTone('failed')).toBe('red')
    expect(payoutStatusTone('in_transit')).toBe('blue')
  })

  it('every hold reason has a sentence with its date', () => {
    for (const reason of ['bank', 'email', 'phone', 'password', 'admin']) {
      expect(english(`web:mover.payout.hold.${reason}`), reason).toContain('{{date}}')
    }
    // The refusal the function sends for a hold is dated the same way.
    expect(english('errors:payout.onHold')).toContain('{{date}}')
    expect(english('errors:payout.belowMinimum')).toMatch(/\{\{amount\}\}.*\{\{currency\}\}/)
  })

  it('the four notifications have a title and a body with the contract params', () => {
    const notifications = catalog('en', 'notifications')
    for (const key of ['requested', 'paid', 'failed']) {
      expect(typeof lookup(notifications, `payout.${key}.title`), key).toBe('string')
      const body = lookup(notifications, `payout.${key}.body`) as string
      expect(body).toContain('{{amount}}')
      expect(body).toContain('{{currency}}')
    }
    expect(typeof lookup(notifications, 'payout.hold.title')).toBe('string')
    expect(lookup(notifications, 'payout.hold.body')).toContain('{{date}}')
  })

  it('no payout copy carries a dash used as punctuation, in any locale', () => {
    for (const locale of LOCALES) {
      const all = [
        ...strings(lookup(catalog(locale, 'web'), 'mover.payout'), 'web:mover.payout'),
        ...strings(lookup(catalog(locale, 'errors'), 'payout'), 'errors:payout'),
        ...strings(lookup(catalog(locale, 'notifications'), 'payout'), 'notifications:payout'),
      ]
      expect(all.length, locale).toBeGreaterThan(80)
      for (const [key, text] of all) {
        expect(text, `${locale} ${key}`).not.toMatch(/—|\s–\s|\s-\s/)
      }
    }
  })

  it('is translated: no locale repeats the English sentences', () => {
    const en = new Map(strings(lookup(catalog('en', 'web'), 'mover.payout')))
    for (const locale of LOCALES.filter((l) => l !== 'en')) {
      const same = strings(lookup(catalog(locale, 'web'), 'mover.payout')).filter(([k, v]) => en.get(k) === v && v.length > 12)
      expect(same.map(([k]) => k), locale).toEqual([])
    }
  })

  it('a refusal is put into words with its params', () => {
    const t = ((key: string, params?: Record<string, unknown>) => `${key}|${JSON.stringify(params ?? {})}`) as never
    expect(payoutErrorMessage(t, { fnCode: 'payout.tooSoon' })).toBe('errors:payout.tooSoon|{}')
    expect(payoutErrorMessage(t, { fnCode: 'payout.belowMinimum', fnParams: { amount: '10.00', currency: 'EUR' } })).toBe(
      'errors:payout.belowMinimum|{"amount":"10.00","currency":"EUR"}',
    )
    // The function did not say how much: the page's own figure is used.
    expect(payoutErrorMessage(t, { fnCode: 'payout.belowMinimum' }, { minimum: '€10.00' })).toBe(
      'web:mover.payout.minimum.helper|{"amount":"€10.00"}',
    )
    // A hold is dated from the refusal, else from the last status, else not at all.
    expect(payoutErrorMessage(t, { fnCode: 'payout.onHold', fnParams: { until: '2026-12-10T12:00:00.000Z' } })).toMatch(/^errors:payout\.onHold\|\{"date":"[^"]*2026[^"]*"\}$/)
    expect(payoutErrorMessage(t, { fnCode: 'payout.onHold' }, { holdUntil: '2026-12-10T12:00:00.000Z' })).toMatch(/^errors:payout\.onHold\|\{"date":"/)
    expect(payoutErrorMessage(t, { fnCode: 'payout.onHold' })).toBe('web:mover.payout.hold.undated|{}')
    expect(payoutErrorMessage(t, { fnCode: 'generic.unexpected' })).toBe(`${PAYOUT_ERROR_FALLBACK}|{}`)
  })
})

describe('the way back from Stripe', () => {
  it('reads ?payout=return and ?payout=refresh, nothing else', () => {
    expect(payoutReturnKind('return')).toBe('return')
    expect(payoutReturnKind('refresh')).toBe('refresh')
    for (const other of ['', 'done', 'RETURN', null, undefined]) expect(payoutReturnKind(other)).toBeNull()
  })

  it('shows only /earnings?payout=...&app=1 without a session', () => {
    expect(isPayoutAppReturn('/earnings', '?payout=return&app=1')).toBe(true)
    expect(isPayoutAppReturn('/earnings', 'app=1&payout=refresh')).toBe(true)
    expect(isPayoutAppReturn('/earnings', new URLSearchParams('payout=return&app=1'))).toBe(true)

    expect(isPayoutAppReturn('/earnings', '?payout=return')).toBe(false)
    expect(isPayoutAppReturn('/earnings', '?app=1')).toBe(false)
    expect(isPayoutAppReturn('/earnings', '?payout=other&app=1')).toBe(false)
    expect(isPayoutAppReturn('/earnings', '?payout=return&app=true')).toBe(false)
    expect(isPayoutAppReturn('/earnings', '')).toBe(false)
    expect(isPayoutAppReturn('/earnings', null)).toBe(false)
    // No other protected page opens this way.
    expect(isPayoutAppReturn('/earnings/history', '?payout=return&app=1')).toBe(false)
    expect(isPayoutAppReturn('/dashboard', '?payout=return&app=1')).toBe(false)
    expect(isPayoutAppReturn('/settings', '?payout=return&app=1')).toBe(false)
  })

  it('the middleware and the mover layout both ask the same rule', () => {
    const src = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8')
    expect(src('middleware.ts')).toContain('isPayoutAppReturn(pathname, req.nextUrl.searchParams)')
    expect(src('app/(mover)/mover-dashboard-layout.tsx')).toContain('isPayoutAppReturn(pathname, window.location.search)')
  })

  it('opens the mover app through its deep link, and only https pages elsewhere', () => {
    expect(PAYOUT_APP_RETURN_URL).toBe('pickltemover://payout-return')
    expect(isSafeExternalUrl('https://connect.stripe.com/setup/e/acct_1/abc')).toBe(true)
    for (const bad of ['http://connect.stripe.com/x', 'javascript:alert(1)', '//evil.example', 'https://', '', null, undefined, 7]) {
      expect(isSafeExternalUrl(bad), String(bad)).toBe(false)
    }
  })
})
