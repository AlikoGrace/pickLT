import { describe, expect, it } from 'vitest'

import { composeAddressLabel, dedupeLabelSegments } from '../address-label'

describe('composeAddressLabel', () => {
  it('joins a place name with its region context', () => {
    // The reported bug: picking "Adum" wrote only the context.
    expect(composeAddressLabel('Adum', 'Kumasi, Ashanti, Ghana')).toBe(
      'Adum, Kumasi, Ashanti, Ghana',
    )
  })

  it('leaves a full street address alone (already contains the name)', () => {
    expect(
      composeAddressLabel('12 Hauptstrasse', '12 Hauptstrasse, 10115 Berlin, Germany'),
    ).toBe('12 Hauptstrasse, 10115 Berlin, Germany')
  })

  it('does not duplicate when the city is picked itself', () => {
    expect(composeAddressLabel('Kumasi', 'Kumasi, Ashanti, Ghana')).toBe(
      'Kumasi, Ashanti, Ghana',
    )
  })

  it('still joins when the name only appears in a later segment', () => {
    expect(composeAddressLabel('Ashanti', 'Kumasi, Ashanti, Ghana')).toBe(
      'Ashanti, Kumasi, Ashanti, Ghana',
    )
  })

  it('falls back cleanly when either side is missing', () => {
    expect(composeAddressLabel('Adum', '')).toBe('Adum')
    expect(composeAddressLabel('', 'Kumasi, Ghana')).toBe('Kumasi, Ghana')
    expect(composeAddressLabel(null, undefined)).toBe('')
  })
})

describe('dedupeLabelSegments (device pass 2026-11-30)', () => {
  it('never repeats the country', () => {
    expect(dedupeLabelSegments('College of Science, KNUST, Ashanti Region, Ghana, Ghana')).toBe(
      'College of Science, KNUST, Ashanti Region, Ghana',
    )
  })

  it('drops a segment that repeats the one before it, ignoring case and spacing', () => {
    expect(dedupeLabelSegments('Adum,  Kumasi , kumasi, Ghana')).toBe('Adum, Kumasi, Ghana')
  })

  it('drops a trailing run that repeats the run before it', () => {
    expect(dedupeLabelSegments('KNUST, Ashanti Region, Ghana, Ashanti Region, Ghana')).toBe('KNUST, Ashanti Region, Ghana')
  })

  it('keeps a place that only shares a name with a later part of its context', () => {
    expect(dedupeLabelSegments('Ashanti, Kumasi, Ashanti, Ghana')).toBe('Ashanti, Kumasi, Ashanti, Ghana')
  })

  it('leaves a label without repeats alone, and empty input empty', () => {
    expect(dedupeLabelSegments('12 Hauptstrasse, 10115 Berlin, Germany')).toBe('12 Hauptstrasse, 10115 Berlin, Germany')
    expect(dedupeLabelSegments('')).toBe('')
    expect(dedupeLabelSegments(null)).toBe('')
  })

  it('composeAddressLabel never repeats the country either', () => {
    expect(composeAddressLabel('College of Science', 'KNUST, Ashanti Region, Ghana, Ghana')).toBe(
      'College of Science, KNUST, Ashanti Region, Ghana',
    )
  })
})
