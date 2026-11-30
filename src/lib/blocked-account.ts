// An admin blocked the account (Appwrite auth status false). Appwrite refuses
// the sign-in with `user_blocked` before any of our code runs, so the reason
// cannot be shown here; it was sent by notification (plan pickltmobile
// legal/10, D6). The sign-in page shows `errors:appwrite.userBlocked` instead
// of Appwrite's English message.

export function isBlockedAccountError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  return (err as { type?: unknown }).type === 'user_blocked'
}
