import { ID, Query, type Databases, type Models } from 'node-appwrite'

import { APPWRITE } from '@/lib/constants'

/**
 * Client credits at booking, web port of
 * `pickltmobile/functions/savedraftmove/src/client-credits.js` (plan
 * `pickltmobile/.agent/plans/referrals/5.client-discount.md` T3). Same rules,
 * same order of writes; read that file's header for the model. The web books
 * through its own routes (`/api/moves/create-instant`, `create-scheduled`), so
 * it holds the credit itself; settle and release happen in the
 * `processreferrals` function on the move's own events, for every client.
 *
 * Server only (admin key). Keep the two files in step by hand:
 * `client-credits-server.test.ts` runs the same cases as the function's test.
 */

type Doc = Models.Document & Record<string, unknown>
export interface CreditIds {
  databaseId: string
  moves: string
  credits: string
  uses: string
}
export interface HeldCredit {
  creditId: string
  cents: number
  source: string
}
type Log = (message: string) => void

/** A friend's sign-up credit is for the first move only (master §6). */
export const FIRST_MOVE_ONLY_SOURCE = 'referral_friend'

export function creditIds(): CreditIds {
  return {
    databaseId: APPWRITE.DATABASE_ID,
    moves: APPWRITE.COLLECTIONS.MOVES,
    // Slug ids created by the schema script; the variables only override.
    credits: process.env.APPWRITE_COLLECTION_CLIENT_CREDITS || 'client_credits',
    uses: process.env.APPWRITE_COLLECTION_CLIENT_CREDIT_USES || 'client_credit_uses',
  }
}

const wholeCents = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0)
const currencyOf = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z]{3}$/.test(v.trim()) ? v.trim().toUpperCase() : 'EUR')
const errOf = (e: unknown) => (e ?? {}) as { code?: number; message?: string }
const isDuplicate = (e: unknown) => errOf(e).code === 409 || /unique|already exists/i.test(errOf(e).message ?? '')

/** `moves.discountSource` for a credit. */
export function discountSourceOf(creditId: string): string {
  return `client_credit:${creditId}`
}

/** The cents a move row already holds from a credit (0 when none). */
export function heldCents(row: { discountCents?: unknown } | null | undefined): number {
  return wholeCents(row?.discountCents)
}

/** True for a status that ends a move without completing it. */
export function isReleasingStatus(status: unknown): boolean {
  return typeof status === 'string' && (/^cancelled/.test(status) || status === 'expired')
}

/** True when the client already has a completed move. */
export async function hasCompletedMove(databases: Databases, ids: CreditIds, userId: string): Promise<boolean> {
  const res = await databases.listDocuments(ids.databaseId, ids.moves, [
    Query.equal('clientId', userId),
    Query.equal('status', 'completed'),
    Query.limit(1),
  ])
  return res.documents.length > 0
}

/** May this credit pay for a move in `currency` now? Pure. */
export function creditUsable(
  credit: Record<string, unknown> | null | undefined,
  { currency, isFirstMove, nowMs }: { currency: unknown; isFirstMove: boolean; nowMs: number },
): boolean {
  if (!credit || credit.status !== 'available') return false
  if (wholeCents(credit.remainingCents) <= 0) return false
  if (currencyOf(credit.currency) !== currencyOf(currency)) return false
  if (credit.source === FIRST_MOVE_ONLY_SOURCE && !isFirstMove) return false
  const expires = typeof credit.expiresAt === 'string' && credit.expiresAt ? Date.parse(credit.expiresAt) : NaN
  if (Number.isFinite(expires) && expires <= nowMs) return false
  return true
}

/**
 * The oldest credit the client can use on a move in `currency`, or null.
 * Reads only. `isFirstMove` is looked up when the caller does not know it.
 */
export async function pickCredit(
  databases: Databases,
  ids: CreditIds,
  { userId, currency, isFirstMove, nowMs = Date.now() }: { userId: string; currency: unknown; isFirstMove?: boolean; nowMs?: number },
): Promise<Doc | null> {
  if (!userId) return null
  const res = await databases.listDocuments<Doc>(ids.databaseId, ids.credits, [
    Query.equal('userId', userId),
    Query.equal('status', 'available'),
    Query.orderAsc('$createdAt'),
    Query.limit(25),
  ])
  let first: boolean | undefined = isFirstMove
  for (const credit of res.documents) {
    if (credit.source === FIRST_MOVE_ONLY_SOURCE && first === undefined) {
      first = !(await hasCompletedMove(databases, ids, userId))
    }
    if (creditUsable(credit, { currency, isFirstMove: first === true, nowMs })) return credit
  }
  return null
}

/** What `pickCredit` would give a quote, in cents; 0 on any failure (a preview never fails on credits). */
export async function peekCreditCents(
  databases: Databases,
  ids: CreditIds,
  args: { userId: string; currency: unknown },
  error?: Log,
): Promise<number> {
  try {
    return wholeCents((await pickCredit(databases, ids, args))?.remainingCents)
  } catch (e) {
    if (error) error(`client-credits: peek failed: ${errOf(e).message}`)
    return 0
  }
}

function heldOf(use: Doc): HeldCredit {
  const creditId = String(use.creditId)
  return { creditId, cents: wholeCents(use.amountCents), source: discountSourceOf(creditId) }
}

async function usesOfMove(databases: Databases, ids: CreditIds, moveId: string): Promise<Doc[]> {
  const res = await databases.listDocuments<Doc>(ids.databaseId, ids.uses, [Query.equal('moveId', moveId), Query.limit(25)])
  return res.documents
}

/** Take `cents` off a credit. False when it no longer has that much. */
async function takeFromCredit(databases: Databases, ids: CreditIds, credit: Doc, cents: number): Promise<boolean> {
  if (typeof databases.decrementDocumentAttribute === 'function') {
    try {
      await databases.decrementDocumentAttribute(ids.databaseId, ids.credits, credit.$id, 'remainingCents', cents, 0)
      return true
    } catch (e) {
      // Below the minimum: somebody else took it first.
      if (errOf(e).code === 400 || /min|range|limit/i.test(errOf(e).message ?? '')) return false
      throw e
    }
  }
  const fresh = await databases.getDocument<Doc>(ids.databaseId, ids.credits, credit.$id)
  if (wholeCents(fresh.remainingCents) < cents) return false
  await databases.updateDocument(ids.databaseId, ids.credits, credit.$id, { remainingCents: wholeCents(fresh.remainingCents) - cents })
  return true
}

/** Give `cents` back to a credit, never above what it was created with. */
async function giveBackToCredit(databases: Databases, ids: CreditIds, creditId: string, cents: number): Promise<void> {
  if (cents <= 0) return
  if (typeof databases.incrementDocumentAttribute === 'function') {
    await databases.incrementDocumentAttribute(ids.databaseId, ids.credits, creditId, 'remainingCents', cents)
    return
  }
  const fresh = await databases.getDocument<Doc>(ids.databaseId, ids.credits, creditId)
  const next = Math.min(wholeCents(fresh.amountCents), wholeCents(fresh.remainingCents) + cents)
  await databases.updateDocument(ids.databaseId, ids.credits, creditId, { remainingCents: next })
}

/**
 * Hold a credit for a move. Idempotent: a move that already holds one gets the
 * same answer and nothing is written. Returns
 * `{ creditId, cents, source }` (the columns for the move row are
 * `discountCents: cents`, `discountSource: source`) or null when the client
 * has nothing to use.
 */
export async function reserveCredit(
  databases: Databases,
  ids: CreditIds,
  { userId, moveId, currency, nowMs = Date.now(), log }: { userId: string; moveId: string; currency: unknown; nowMs?: number; log?: Log },
): Promise<HeldCredit | null> {
  if (!userId || !moveId) return null
  const uses = await usesOfMove(databases, ids, moveId)
  const held = uses.find((u) => u.status === 'reserved')
  if (held) return heldOf(held)
  // A move that was completed with a credit never takes a second one.
  if (uses.some((u) => u.status === 'used')) return null

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const credit = await pickCredit(databases, ids, { userId, currency, nowMs })
    if (!credit) return null
    const cents = wholeCents(credit.remainingCents)
    if (!(await takeFromCredit(databases, ids, credit, cents))) continue
    try {
      // The pair (credit, move) is unique: a use that was released earlier is taken up again.
      const earlier = uses.find((u) => u.creditId === credit.$id)
      if (earlier) {
        await databases.updateDocument(ids.databaseId, ids.uses, earlier.$id, { status: 'reserved', amountCents: cents })
      } else {
        await databases.createDocument(ids.databaseId, ids.uses, ID.unique(), { creditId: credit.$id, moveId, amountCents: cents, status: 'reserved' }, [])
      }
    } catch (e) {
      await giveBackToCredit(databases, ids, credit.$id, cents)
      if (!isDuplicate(e)) throw e
      // Another call reserved for this move in the same moment: use its row.
      const again = (await usesOfMove(databases, ids, moveId)).find((u) => u.status === 'reserved')
      return again ? heldOf(again) : null
    }
    if (log) log(`client-credits: ${cents}c of credit ${credit.$id} held for move ${moveId}`)
    return { creditId: credit.$id, cents, source: discountSourceOf(credit.$id) }
  }
  return null
}

/**
 * The move will not happen: every held use is released and its cents go back.
 * The use is marked first, so a replay can never give the cents back twice.
 * Returns the cents released.
 */
export async function releaseForMove(databases: Databases, ids: CreditIds, moveId: string, log?: Log): Promise<number> {
  let released = 0
  for (const use of await usesOfMove(databases, ids, moveId)) {
    if (use.status !== 'reserved') continue
    const cents = wholeCents(use.amountCents)
    await databases.updateDocument(ids.databaseId, ids.uses, use.$id, { status: 'released' })
    await giveBackToCredit(databases, ids, String(use.creditId), cents)
    released += cents
    if (log) log(`client-credits: ${cents}c back to credit ${use.creditId} (move ${moveId})`)
  }
  return released
}

/**
 * The move is completed: the held use becomes `used` for `usedCents` (the
 * discount on the final quote) and the rest goes back to the credit. A credit
 * with nothing left is closed; a first-move credit is closed whatever is left.
 * Returns the cents used.
 */
export async function settleForMove(databases: Databases, ids: CreditIds, moveId: string, usedCents: number, log?: Log): Promise<number> {
  let left = wholeCents(usedCents)
  let total = 0
  for (const use of await usesOfMove(databases, ids, moveId)) {
    if (use.status !== 'reserved') continue
    const held = wholeCents(use.amountCents)
    const used = Math.min(held, left)
    left -= used
    total += used
    await databases.updateDocument(ids.databaseId, ids.uses, use.$id, { status: 'used', amountCents: used })
    await giveBackToCredit(databases, ids, String(use.creditId), held - used)
    const credit = await databases.getDocument<Doc>(ids.databaseId, ids.credits, String(use.creditId))
    const firstMoveOnly = credit.source === FIRST_MOVE_ONLY_SOURCE
    if (credit.status === 'available' && (firstMoveOnly || wholeCents(credit.remainingCents) === 0)) {
      await databases.updateDocument(ids.databaseId, ids.credits, credit.$id, { status: 'used', remainingCents: 0 })
    }
    if (log) log(`client-credits: ${used}c of credit ${use.creditId} used on move ${moveId}, ${held - used}c back`)
  }
  return total
}
