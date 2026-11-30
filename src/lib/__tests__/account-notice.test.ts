import { describe, expect, it } from 'vitest'

import { isBlockedAccountError } from '../blocked-account'
import { COMPANY } from '../legal/company'
import { moverDetailsChanged, moverDetailsOf } from '../mover-details'
import { SUPPORT_EMAIL_FALLBACK, supportEmail, supportMailto } from '../support'
import type { MoverProfileDoc } from '../types'

// Plan pickltmobile/.agent/plans/legal/10: the reason for a rejection or
// suspension reaches the web mover banner, with a way to contact support, and
// a blocked account gets a translated sign-in message.

const row = (extra: Record<string, unknown> = {}) =>
  ({ $id: 'mp_1', verificationStatus: 'suspended', languages: [], ...extra }) as unknown as MoverProfileDoc

describe('moverDetailsOf: profile decision', () => {
  it('carries the reason (trimmed) and the decision time', () => {
    const d = moverDetailsOf(row({ verificationReason: '  Repeated no-shows ', verificationDecidedAt: '2026-11-30T10:00:00.000Z' }))
    expect(d.verificationReason).toBe('Repeated no-shows')
    expect(d.verificationDecidedAt).toBe('2026-11-30T10:00:00.000Z')
  })

  it('a row from before the schema reads as no reason', () => {
    const d = moverDetailsOf(row())
    expect(d.verificationReason).toBeNull()
    expect(d.verificationDecidedAt).toBeNull()
    expect(moverDetailsOf(row({ verificationReason: '  ' })).verificationReason).toBeNull()
  })

  it('a new reason on the live row is a change', () => {
    const current = moverDetailsOf(row({ verificationReason: 'Late twice' }))
    expect(moverDetailsChanged(current, row({ verificationReason: 'Late twice' }))).toBe(false)
    expect(moverDetailsChanged(current, row({ verificationReason: 'Fake licence' }))).toBe(true)
  })
})

describe('support contact', () => {
  it('uses the company email when set, else the placeholder', () => {
    expect(supportEmail({ ...COMPANY, email: '' })).toBe(SUPPORT_EMAIL_FALLBACK)
    expect(supportEmail({ ...COMPANY, email: ' help@example.test ' })).toBe('help@example.test')
  })

  it('builds an encoded mailto link', () => {
    expect(supportMailto({ to: 'help@example.test', subject: 'Konto & Status', body: 'Profil-ID: mp_1' })).toBe(
      'mailto:help@example.test?subject=Konto%20%26%20Status&body=Profil-ID%3A%20mp_1',
    )
    expect(supportMailto({ to: 'help@example.test' })).toBe('mailto:help@example.test')
  })
})

describe('isBlockedAccountError', () => {
  it('recognises only Appwrite user_blocked', () => {
    expect(isBlockedAccountError({ type: 'user_blocked', code: 401, message: 'The current user has been blocked.' })).toBe(true)
    expect(isBlockedAccountError({ type: 'user_invalid_credentials', code: 401 })).toBe(false)
    expect(isBlockedAccountError(new Error('user_blocked'))).toBe(false)
    expect(isBlockedAccountError(null)).toBe(false)
  })
})
