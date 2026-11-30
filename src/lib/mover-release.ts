/**
 * The assigned mover stepping away from a job they accepted (BACKLOG item 5).
 *
 * Two ways out, exactly as in the mover app (`pickltmover/lib/move-requests.ts`):
 *
 *   instant move    "Drop this job"  → `POST /api/mover/drop-move`, the web port
 *                   of the mover path of the `cancelmove` function: unassign,
 *                   back to `booked`, re-broadcast to other movers.
 *   scheduled move  "Withdraw"       → `POST /api/mover/withdraw-scheduled-move`,
 *                   the web port of `withdrawscheduledmove`.
 *
 * The status sets mirror the functions, which are the authority; these only
 * decide what the routes accept and which button the pages offer.
 */

type RelValue = string | { $id?: string } | null | undefined

function relId(v: RelValue | unknown): string | null {
  if (!v) return null
  if (typeof v === 'string') return v
  return ((v as { $id?: string }).$id ?? null) || null
}

/**
 * Statuses from which the assigned mover may drop an INSTANT move. Mirrors
 * `MOVER_CANCELLABLE_STATUSES` in `cancelmove` and `RELEASABLE_STATUSES` in the
 * mover app. The cut-off is arrival: from `mover_arrived` on, the client is
 * standing there with their belongings and stepping away is a support case.
 */
export const RELEASABLE_STATUSES: readonly string[] = ['mover_assigned', 'mover_accepted', 'mover_en_route']

/** Statuses from which the assigned mover may withdraw. Mirrors `withdrawscheduledmove`. */
export const WITHDRAWABLE_STATUSES: readonly string[] = [
  'mover_accepted',
  'mover_assigned',
  'draft',
  'booked',
  'paid',
  'pending_payment',
]

/** Where a dropped or withdrawn move lands: back in the pool, not cancelled. */
export const RELEASED_STATUS = 'booked'

/**
 * Persisted on the status-history row. The mover app always sends this
 * English wire value (`releaseMove` in `lib/move-requests.ts`), so the web
 * sends the same one; it is never shown translated.
 */
export const DROP_REASON = 'Mover dropped the job'

export interface ReleasableMove {
  status?: string | null
  moverProfileId?: unknown
  moveCategory?: string | null
}

/** The given mover may drop this in-flight move (instant only; scheduled withdraws). */
export function canDropMove(move: ReleasableMove, myProfileId: string | null | undefined): boolean {
  if (!myProfileId) return false
  if (move.moveCategory === 'scheduled') return false
  return relId(move.moverProfileId) === myProfileId && RELEASABLE_STATUSES.includes(move.status ?? '')
}

/** The given mover may withdraw from this scheduled move. */
export function canWithdrawMove(move: ReleasableMove, myProfileId: string | null | undefined): boolean {
  if (!myProfileId) return false
  if (move.moveCategory !== 'scheduled') return false
  return relId(move.moverProfileId) === myProfileId && WITHDRAWABLE_STATUSES.includes(move.status ?? '')
}

/**
 * "The mover is physically on this job". Mirrors `QUEUE_UNDERWAY` in
 * `cancelmove` (and `UNDERWAY_STATUSES` in the mover app's `lib/queue-ux.ts`).
 */
export const QUEUE_UNDERWAY: readonly string[] = [
  'mover_en_route',
  'mover_arrived',
  'loading',
  'in_transit',
  'arrived_destination',
  'unloading',
  'awaiting_payment',
  'paid',
]

export interface HeldMove {
  $id: string
  status?: string | null
  moverQueuedBehind?: boolean | null
}

/**
 * After a mover's job ends, which of their other `mover_accepted` moves need
 * `moverQueuedBehind` rewritten, and to what. Same rule as `syncQueuedBehind`
 * in `cancelmove`: a queued move is "behind" while any OTHER held move is
 * underway. The move that just ended is dropped outright, since it can still
 * read back at its old status.
 */
export function queuedBehindUpdates(held: HeldMove[], endedMoveId: string): { id: string; moverQueuedBehind: boolean }[] {
  const rows = held.filter((m) => m.$id !== endedMoveId)
  const anyUnderway = (exceptId: string) => rows.some((m) => m.$id !== exceptId && QUEUE_UNDERWAY.includes(m.status ?? ''))
  return rows
    .filter((m) => m.status === 'mover_accepted')
    .filter((m) => (m.moverQueuedBehind ?? false) !== anyUnderway(m.$id))
    .map((m) => ({ id: m.$id, moverQueuedBehind: anyUnderway(m.$id) }))
}
