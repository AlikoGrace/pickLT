import fs from 'node:fs'
import path from 'node:path'
import { createInstance } from 'i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { formatWorkDuration } from '../format'
import { LOCALES } from '../i18n-config'
import { getLegalContent } from '../legal'
import { resolveNotificationText } from '../notification-i18n'
import { WORK_HOURS_DEFAULT_CONFIG } from '../work-hours'
import { workHoursCardView, workSnapshotFromProfile } from '../work-hours-view'

/**
 * Working hours, phase B on the web mover dashboard (plan
 * `legal/9.working-hours.md`; mirrors pickltmover
 * `__tests__/work-hours-display.test.ts`). The duration format in all eight
 * locales, the card's states from the profile snapshot, the help entry and
 * the one-hour notification copy. Nothing here blocks anything.
 */

/** `Intl` puts a (narrow) no-break space between number and unit in some locales. */
const norm = (s: string) => s.replace(/[  ]/g, ' ')

function catalog(locale: string, ns: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../locales/${locale}/${ns}.json`), 'utf8'))
}

// 2026-11-30 14:00 in Berlin (13:00 UTC).
const NOW = Date.parse('2026-11-30T13:00:00Z')
const H = 3600
const TZ = 'Europe/Berlin'

describe('formatWorkDuration', () => {
  const cases: Record<string, [string, string, string, string]> = {
    en: ['5 hr 20 min', '45 min', '8 hr', '0 min'],
    de: ['5 Std. 20 Min.', '45 Min.', '8 Std.', '0 Min.'],
    fr: ['5 h 20 min', '45 min', '8 h', '0 min'],
    es: ['5 h 20 min', '45 min', '8 h', '0 min'],
    it: ['5 h 20 min', '45 min', '8 h', '0 min'],
    nl: ['5 uur 20 min', '45 min', '8 uur', '0 min'],
    pl: ['5 godz. 20 min', '45 min', '8 godz.', '0 min'],
    tr: ['5 sa. 20 dk.', '45 dk.', '8 sa.', '0 dk.'],
  }

  it('covers every supported locale', () => {
    expect(Object.keys(cases).sort()).toEqual([...LOCALES].sort())
  })

  it.each(Object.entries(cases))('%s', (locale, [hm, m, h, zero]) => {
    expect(norm(formatWorkDuration(5 * H + 20 * 60, { locale }))).toBe(hm)
    expect(norm(formatWorkDuration(45 * 60, { locale }))).toBe(m)
    expect(norm(formatWorkDuration(8 * H, { locale }))).toBe(h)
    expect(norm(formatWorkDuration(0, { locale }))).toBe(zero)
  })

  it('floors to the minute and never goes negative', () => {
    expect(norm(formatWorkDuration(8 * H - 30, { locale: 'fr' }))).toBe('7 h 59 min')
    expect(norm(formatWorkDuration(-120, { locale: 'fr' }))).toBe('0 min')
    expect(formatWorkDuration(null)).toBe('-')
  })

  describe('an engine without the unit style', () => {
    afterEach(() => vi.restoreAllMocks())
    it('falls back to h / min', () => {
      const Real = Intl.NumberFormat
      vi.spyOn(Intl, 'NumberFormat').mockImplementation(((locale: string, options?: Intl.NumberFormatOptions) => {
        if (options?.style === 'unit') throw new RangeError('unit style unsupported')
        return new Real(locale, options)
      }) as unknown as typeof Intl.NumberFormat)
      expect(formatWorkDuration(5 * H + 20 * 60, { locale: 'de-AT' })).toBe('5 h 20 min')
    })
  })
})

describe('workSnapshotFromProfile', () => {
  it('reads the columns and tolerates an old row', () => {
    expect(
      workSnapshotFromProfile({
        workDate: '2026-11-30',
        workSecondsToday: 600,
        workOpenSince: '2026-11-30T12:00:00.000Z',
        workLimitSeconds: 28800,
        workLimitReached: false,
        workExtraStatus: 'none',
        residenceDocFront: 'https://x',
      }),
    ).toEqual({
      workDate: '2026-11-30',
      workSecondsToday: 600,
      workOpenSince: '2026-11-30T12:00:00.000Z',
      workLimitSeconds: 28800,
      workLimitReached: false,
      workExtraStatus: 'none',
    })
    expect(workSnapshotFromProfile({ $id: 'mp_1' })).toMatchObject({ workSecondsToday: null, workOpenSince: null, workLimitReached: false })
    expect(workSnapshotFromProfile(null)).toBeNull()
  })
})

describe('workHoursCardView', () => {
  const today = '2026-11-30'

  it('an old row shows 0 of 8 hours', () => {
    const v = workHoursCardView(workSnapshotFromProfile({}), NOW, WORK_HOURS_DEFAULT_CONFIG, TZ, 'fr')
    expect(v).toMatchObject({ workedSeconds: 0, limitSeconds: 8 * H, progress: 0, tone: 'normal' })
    expect(norm(v.limitLabel)).toBe('8 h')
  })

  it('adds the running segment and ticks with nowMs', () => {
    const snap = { workDate: today, workSecondsToday: 4 * H, workOpenSince: '2026-11-30T11:40:00.000Z' }
    expect(norm(workHoursCardView(snap, NOW, undefined, TZ, 'fr').workedLabel)).toBe('5 h 20 min')
    expect(norm(workHoursCardView(snap, NOW + 10 * 60_000, undefined, TZ, 'fr').workedLabel)).toBe('5 h 30 min')
  })

  it('is amber in the last hour and reached at 8 hours', () => {
    const last = workHoursCardView({ workDate: today, workSecondsToday: 7 * H + 15 * 60 }, NOW, undefined, TZ, 'fr')
    expect(last.tone).toBe('lastHour')
    expect(norm(last.remainingLabel)).toBe('45 min')
    const reached = workHoursCardView({ workDate: today, workSecondsToday: 8 * H + 60 }, NOW, undefined, TZ, 'fr')
    expect(reached).toMatchObject({ tone: 'reached', progress: 1, remainingSeconds: 0 })
  })

  it("yesterday's snapshot reads as a fresh day", () => {
    expect(workHoursCardView({ workDate: '2026-11-29', workSecondsToday: 8 * H }, NOW, undefined, TZ).workedSeconds).toBe(0)
  })
})

describe('copy', () => {
  it.each([...LOCALES])('%s has the card strings, with no dash punctuation', (locale) => {
    const copy = catalog(locale, 'web').mover.workHours
    expect(Object.keys(copy).sort()).toEqual(['helpCta', 'hint', 'left', 'reached', 'today'])
    expect(JSON.stringify(copy)).not.toMatch(/—| – /)
  })

  it.each([...LOCALES])('%s help page explains the rule for movers', (locale) => {
    const topic = getLegalContent(locale)
      .help.groups.find((g) => g.id === 'movers')
      ?.topics.find((t) => t.id === 'hours')
    expect(topic?.answer.join(' ')).toMatch(/8/)
  })

  it('the English help promises no extra hours and no block (phase C waits for the lawyer)', () => {
    const answer = getLegalContent('en')
      .help.groups.find((g) => g.id === 'movers')!
      .topics.find((t) => t.id === 'hours')!
      .answer.join(' ')
    expect(answer).toMatch(/midnight, German time/)
    expect(answer).toMatch(/information only/)
    expect(answer).not.toMatch(/extra|more hours|blocked|cannot go online/i)
  })

  it.each([...LOCALES])('%s renders the one-hour notification', (locale) => {
    const instance = createInstance()
    instance.init({
      lng: locale,
      fallbackLng: 'en',
      ns: ['notifications'],
      defaultNS: 'notifications',
      resources: { [locale]: { notifications: catalog(locale, 'notifications') } },
      interpolation: { escapeValue: false },
    })
    const row = {
      title: 'One hour of working time left today',
      body: "You have about 1 hour left of today's 8 working hours.",
      data: JSON.stringify({ i18nKey: 'workHours.oneHourLeft' }),
    }
    const out = resolveNotificationText(row, instance.t)
    expect(out.body).toMatch(/8/)
    if (locale === 'en') expect(out).toEqual({ title: row.title, body: row.body })
    else expect(out.title).not.toBe(row.title)
  })
})
