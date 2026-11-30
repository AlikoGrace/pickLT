import { QUEUE_UNDERWAY } from './mover-release'

/**
 * The queue notice (BACKLOG 16): a mover who accepts a move while already on
 * another one is offered to tell the new client they will come once the
 * current job is done. Port of `pickltmover/lib/queue-ux.ts`
 * (`otherInProgressMove`, `QUEUE_NOTICE_TEXT`); keep the two in step.
 */

/**
 * Chat text the mover sends to the client. Kept identical to the mover app's
 * and deliberately not translated here: it is read by the client, whose
 * language the mover's browser does not know. Rendering it in the client's
 * language belongs in `sendmessage` (server messages, wave 4), for both apps
 * and the web at once.
 */
export const QUEUE_NOTICE_TEXT =
  "Hi! I've accepted your move, but I'm currently finishing another job. " +
  "I'll head your way as soon as it's done. Thanks for your patience!"

/** Is another of the mover's moves underway (not merely accepted) besides `acceptedMoveId`? */
export function otherMoveUnderway(
  moves: readonly { $id: string; status?: string | null }[],
  acceptedMoveId: string,
): boolean {
  return moves.some((m) => m.$id !== acceptedMoveId && QUEUE_UNDERWAY.includes(m.status ?? ''))
}
