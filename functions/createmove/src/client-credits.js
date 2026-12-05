import { ID, Query } from 'node-appwrite';

/**
 * Client credits at booking (plan `.agent/plans/referrals/5.client-discount.md`
 * T3; rules F1, F2 in `0.master.md`).
 *
 * A credit (`client_credits`) is money the platform gives a client off a move.
 * It is paid out of the platform fee only: the engine caps the discount at the
 * fee (`quoteMove`), so the helper never needs to know the price.
 *
 *   book      `reserveCredit`   the whole of what is left on the oldest usable
 *                               credit is held for the move: a `client_credit_uses`
 *                               row (`reserved`) and `remainingCents` goes down.
 *                               The move row carries `discountCents` (what is
 *                               held) and `discountSource`.
 *   re-price  nothing           every quote reads `moves.discountCents` and takes
 *                               `min(held, platform fee)`.
 *   cancel    `releaseForMove`  the use becomes `released`, the cents go back.
 *   complete  `settleForMove`   the use becomes `used` for what the final quote
 *                               took; the rest goes back to the credit (F2).
 *
 * One credit is held by one move at a time, and a move holds one credit.
 * `remainingCents` moves through Appwrite's atomic increment / decrement, so
 * two bookings at once cannot both take the same cents.
 *
 * Byte-identical in every function that carries it
 * (`scripts/check-function-mirrors.sh`); the web has a TS port,
 * `pickLT/src/lib/client-credits-server.ts`.
 */

/** A friend's sign-up credit is for the first move only (master §6). */
export const FIRST_MOVE_ONLY_SOURCE = 'referral_friend';

export function creditIdsFromEnv(env = process.env) {
  return {
    databaseId: env.APPWRITE_DATABASE_ID,
    moves: env.APPWRITE_COLLECTION_MOVES,
    // Slug ids created by the schema script; the variables only override.
    credits: env.APPWRITE_COLLECTION_CLIENT_CREDITS || 'client_credits',
    uses: env.APPWRITE_COLLECTION_CLIENT_CREDIT_USES || 'client_credit_uses',
  };
}

const wholeCents = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const currencyOf = (v) => (typeof v === 'string' && /^[A-Za-z]{3}$/.test(v.trim()) ? v.trim().toUpperCase() : 'EUR');
const isDuplicate = (e) => e?.code === 409 || /unique|already exists/i.test(e?.message ?? '');

/** `moves.discountSource` for a credit. */
export function discountSourceOf(creditId) {
  return `client_credit:${creditId}`;
}

/** The cents a move row already holds from a credit (0 when none). */
export function heldCents(row) {
  return wholeCents(row?.discountCents);
}

/** True for a status that ends a move without completing it. */
export function isReleasingStatus(status) {
  return typeof status === 'string' && (/^cancelled/.test(status) || status === 'expired');
}

/** True when the client already has a completed move. */
export async function hasCompletedMove(databases, ids, userId) {
  const res = await databases.listDocuments(ids.databaseId, ids.moves, [
    Query.equal('clientId', userId),
    Query.equal('status', 'completed'),
    Query.limit(1),
  ]);
  return res.documents.length > 0;
}

/** May this credit pay for a move in `currency` now? Pure. */
export function creditUsable(credit, { currency, isFirstMove, nowMs }) {
  if (!credit || credit.status !== 'available') return false;
  if (wholeCents(credit.remainingCents) <= 0) return false;
  if (currencyOf(credit.currency) !== currencyOf(currency)) return false;
  if (credit.source === FIRST_MOVE_ONLY_SOURCE && !isFirstMove) return false;
  const expires = credit.expiresAt ? Date.parse(credit.expiresAt) : NaN;
  if (Number.isFinite(expires) && expires <= nowMs) return false;
  return true;
}

/**
 * The oldest credit the client can use on a move in `currency`, or null.
 * Reads only. `isFirstMove` is looked up when the caller does not know it.
 */
export async function pickCredit(databases, ids, { userId, currency, isFirstMove, nowMs = Date.now() }) {
  if (!userId) return null;
  const res = await databases.listDocuments(ids.databaseId, ids.credits, [
    Query.equal('userId', userId),
    Query.equal('status', 'available'),
    Query.orderAsc('$createdAt'),
    Query.limit(25),
  ]);
  let first = isFirstMove;
  for (const credit of res.documents) {
    if (credit.source === FIRST_MOVE_ONLY_SOURCE && first === undefined) {
      first = !(await hasCompletedMove(databases, ids, userId));
    }
    if (creditUsable(credit, { currency, isFirstMove: first === true, nowMs })) return credit;
  }
  return null;
}

/** What `pickCredit` would give a quote, in cents; 0 on any failure (a preview never fails on credits). */
export async function peekCreditCents(databases, ids, args, error) {
  try {
    return wholeCents((await pickCredit(databases, ids, args))?.remainingCents);
  } catch (e) {
    if (error) error(`client-credits: peek failed: ${e.message}`);
    return 0;
  }
}

async function usesOfMove(databases, ids, moveId) {
  const res = await databases.listDocuments(ids.databaseId, ids.uses, [Query.equal('moveId', moveId), Query.limit(25)]);
  return res.documents;
}

/** Take `cents` off a credit. False when it no longer has that much. */
async function takeFromCredit(databases, ids, credit, cents) {
  if (typeof databases.decrementDocumentAttribute === 'function') {
    try {
      await databases.decrementDocumentAttribute(ids.databaseId, ids.credits, credit.$id, 'remainingCents', cents, 0);
      return true;
    } catch (e) {
      // Below the minimum: somebody else took it first.
      if (e?.code === 400 || /min|range|limit/i.test(e?.message ?? '')) return false;
      throw e;
    }
  }
  const fresh = await databases.getDocument(ids.databaseId, ids.credits, credit.$id);
  if (wholeCents(fresh.remainingCents) < cents) return false;
  await databases.updateDocument(ids.databaseId, ids.credits, credit.$id, { remainingCents: wholeCents(fresh.remainingCents) - cents });
  return true;
}

/** Give `cents` back to a credit, never above what it was created with. */
async function giveBackToCredit(databases, ids, creditId, cents) {
  if (cents <= 0) return;
  if (typeof databases.incrementDocumentAttribute === 'function') {
    await databases.incrementDocumentAttribute(ids.databaseId, ids.credits, creditId, 'remainingCents', cents);
    return;
  }
  const fresh = await databases.getDocument(ids.databaseId, ids.credits, creditId);
  const next = Math.min(wholeCents(fresh.amountCents), wholeCents(fresh.remainingCents) + cents);
  await databases.updateDocument(ids.databaseId, ids.credits, creditId, { remainingCents: next });
}

/**
 * Hold a credit for a move. Idempotent: a move that already holds one gets the
 * same answer and nothing is written. Returns
 * `{ creditId, cents, source }` (the columns for the move row are
 * `discountCents: cents`, `discountSource: source`) or null when the client
 * has nothing to use.
 */
export async function reserveCredit(databases, ids, { userId, moveId, currency, nowMs = Date.now(), log }) {
  if (!userId || !moveId) return null;
  const uses = await usesOfMove(databases, ids, moveId);
  const held = uses.find((u) => u.status === 'reserved');
  if (held) return { creditId: held.creditId, cents: wholeCents(held.amountCents), source: discountSourceOf(held.creditId) };
  // A move that was completed with a credit never takes a second one.
  if (uses.some((u) => u.status === 'used')) return null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const credit = await pickCredit(databases, ids, { userId, currency, nowMs });
    if (!credit) return null;
    const cents = wholeCents(credit.remainingCents);
    if (!(await takeFromCredit(databases, ids, credit, cents))) continue;
    try {
      // The pair (credit, move) is unique: a use that was released earlier is taken up again.
      const earlier = uses.find((u) => u.creditId === credit.$id);
      if (earlier) {
        await databases.updateDocument(ids.databaseId, ids.uses, earlier.$id, { status: 'reserved', amountCents: cents });
      } else {
        await databases.createDocument(ids.databaseId, ids.uses, ID.unique(), { creditId: credit.$id, moveId, amountCents: cents, status: 'reserved' }, []);
      }
    } catch (e) {
      await giveBackToCredit(databases, ids, credit.$id, cents);
      if (!isDuplicate(e)) throw e;
      // Another call reserved for this move in the same moment: use its row.
      const again = (await usesOfMove(databases, ids, moveId)).find((u) => u.status === 'reserved');
      return again ? { creditId: again.creditId, cents: wholeCents(again.amountCents), source: discountSourceOf(again.creditId) } : null;
    }
    if (log) log(`client-credits: ${cents}c of credit ${credit.$id} held for move ${moveId}`);
    return { creditId: credit.$id, cents, source: discountSourceOf(credit.$id) };
  }
  return null;
}

/**
 * The move will not happen: every held use is released and its cents go back.
 * The use is marked first, so a replay can never give the cents back twice.
 * Returns the cents released.
 */
export async function releaseForMove(databases, ids, moveId, log) {
  let released = 0;
  for (const use of await usesOfMove(databases, ids, moveId)) {
    if (use.status !== 'reserved') continue;
    const cents = wholeCents(use.amountCents);
    await databases.updateDocument(ids.databaseId, ids.uses, use.$id, { status: 'released' });
    await giveBackToCredit(databases, ids, use.creditId, cents);
    released += cents;
    if (log) log(`client-credits: ${cents}c back to credit ${use.creditId} (move ${moveId})`);
  }
  return released;
}

/**
 * The move is completed: the held use becomes `used` for `usedCents` (the
 * discount on the final quote) and the rest goes back to the credit. A credit
 * with nothing left is closed; a first-move credit is closed whatever is left.
 * Returns the cents used.
 */
export async function settleForMove(databases, ids, moveId, usedCents, log) {
  let left = wholeCents(usedCents);
  let total = 0;
  for (const use of await usesOfMove(databases, ids, moveId)) {
    if (use.status !== 'reserved') continue;
    const held = wholeCents(use.amountCents);
    const used = Math.min(held, left);
    left -= used;
    total += used;
    await databases.updateDocument(ids.databaseId, ids.uses, use.$id, { status: 'used', amountCents: used });
    await giveBackToCredit(databases, ids, use.creditId, held - used);
    const credit = await databases.getDocument(ids.databaseId, ids.credits, use.creditId);
    const firstMoveOnly = credit.source === FIRST_MOVE_ONLY_SOURCE;
    if (credit.status === 'available' && (firstMoveOnly || wholeCents(credit.remainingCents) === 0)) {
      await databases.updateDocument(ids.databaseId, ids.credits, credit.$id, { status: 'used', remainingCents: 0 });
    }
    if (log) log(`client-credits: ${used}c of credit ${use.creditId} used on move ${moveId}, ${held - used}c back`);
  }
  return total;
}
