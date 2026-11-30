import { describe, expect, it } from 'vitest'
import { afterDeletionUrl, loginNotice } from '../login-notice'

describe('login notice (BACKLOG 26)', () => {
  it.each(['/account', '/settings', '/dashboard', '/my-scheduled-moves', '/account-billing'])(
    'no "progress saved" when coming back from %s',
    (redirect) => {
      expect(loginNotice({ redirect })).toBeNull()
    },
  )

  it.each(['/add-listing/3', '/add-listing', '/move-preview', '/instant-move/select-mover', '/move-choice?x=1'])(
    'the resume notice for the booking page %s',
    (redirect) => {
      expect(loginNotice({ redirect })).toBe('resumeMove')
    },
  )

  it('a deletion wins, whatever the redirect', () => {
    expect(loginNotice({ deleted: '1', redirect: '/add-listing/2' })).toBe('accountDeleted')
    expect(loginNotice({ deleted: '1' })).toBe('accountDeleted')
  })

  it('no redirect, no notice; look-alike paths do not count', () => {
    expect(loginNotice({})).toBeNull()
    expect(loginNotice({ redirect: '/add-listingx' })).toBeNull()
  })

  it('after a deletion the page knows, and a mover stays on the mover sign-in', () => {
    expect(loginNotice({ deleted: new URL(afterDeletionUrl(false), 'http://x').searchParams.get('deleted') })).toBe('accountDeleted')
    expect(afterDeletionUrl(true)).toBe('/login?type=mover&deleted=1')
  })
})
