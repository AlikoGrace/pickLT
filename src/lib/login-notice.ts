/**
 * Which notice the login page shows above the sign-in choices (BACKLOG 26).
 *
 * "Continue with your move, your progress has been saved" used to show for
 * any `?redirect=`, so a user who had just deleted their account and was sent
 * back from /account or /settings read that their progress was saved. It now
 * shows only when the way back leads into the booking flow, where a draft
 * really is kept; after a deletion the page says the account was deleted.
 */
export type LoginNotice = 'accountDeleted' | 'resumeMove' | null

/** Booking-flow pages whose draft survives the sign-in (kept in the browser). */
const BOOKING_PATHS = ['/move-choice', '/add-listing', '/instant-move', '/move-preview']

export function isBookingPath(path: string | null | undefined): boolean {
  if (!path) return false
  const pathname = path.split(/[?#]/)[0]
  return BOOKING_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

export function loginNotice(params: { redirect?: string | null; deleted?: string | null }): LoginNotice {
  if (params.deleted === '1') return 'accountDeleted'
  return isBookingPath(params.redirect) ? 'resumeMove' : null
}

/** Where to send someone whose account was just deleted. */
export function afterDeletionUrl(mover: boolean): string {
  return mover ? '/login?type=mover&deleted=1' : '/login?deleted=1'
}
