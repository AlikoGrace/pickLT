/**
 * One account, one app (plan auth/2). Byte-identical in syncuser and
 * googleauth (and mirrored to pickltmover).
 *
 * `existing` is the users doc's `userType` (null on legacy rows), `requested`
 * is the app the caller signs in to (`client` | `mover`; anything else means
 * the caller isn't gated). Returns the refusal for a mismatch, or
 * `{ backfill }` when a legacy row without a role should take the app's.
 */
export function roleGate(existing, requested) {
  if (requested !== 'client' && requested !== 'mover') return { allowed: true };
  if (existing == null) return { allowed: true, backfill: requested };
  if (existing === requested) return { allowed: true };
  if (existing === 'admin') {
    return {
      allowed: false,
      fnCode: 'auth.adminAccount',
      error: 'This is an admin account. Admin accounts can only sign in to the admin dashboard.',
    };
  }
  if (existing === 'client') {
    return {
      allowed: false,
      fnCode: 'auth.registeredAsClient',
      error: 'This email is registered to a client account and cannot be used here.',
    };
  }
  return {
    allowed: false,
    fnCode: 'auth.registeredAsMover',
    error: 'This email is registered to a mover account and cannot be used here.',
  };
}
