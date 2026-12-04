import { roleGate } from './role-gate.js';

/**
 * Only client accounts book (plan auth/6). `roleGate` is the one-account,
 * one-app rule; here it runs on every booking call, not only at sign-in, so a
 * mover or admin session cannot create or offer a move with a hand-made call.
 *
 * Returns null when the caller may book, else `{ status, body }` to answer
 * with. No users row yet, or a legacy row without a role, books as a client.
 * Without `usersCollection` nothing is checked (`audit:fn-env` names the
 * missing variable). A failed read refuses: a booking must not go through on
 * an account whose role could not be read.
 */
export async function bookerRefusal(databases, databaseId, usersCollection, userId) {
  if (!usersCollection || !userId) return null;
  let userType = null;
  try {
    const row = await databases.getDocument(databaseId, usersCollection, userId);
    userType = row?.userType ?? null;
  } catch (e) {
    if (e?.code === 404) return null;
    return { status: 500, body: { error: 'Could not verify the account', fnCode: 'generic.fallback' } };
  }
  const gate = roleGate(userType, 'client');
  if (gate.allowed) return null;
  return { status: 403, body: { error: gate.error, fnCode: gate.fnCode } };
}
