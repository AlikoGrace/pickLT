import { isLocationFresh } from '@/lib/mover-gates'

/**
 * What the client's chat header says about the mover (BACKLOG 19, port of the
 * apps' `lib/chat-presence.ts`). Online while the mover's profile says so, or
 * while their position is still being stamped (on a job, sharing while
 * offline). A stale stamp beside `isOnline: true` is a ghost (app killed),
 * the same 3-minute rule as discovery (`LOCATION_FRESHNESS_MS`). `unknown`
 * (profile not loaded) shows nothing.
 *
 * The mover side shows nothing: nobody can know whether the client is online.
 */
export type ChatPresence = 'online' | 'offline' | 'unknown'

export function chatPresence(
  mover: Record<string, unknown> | null | undefined,
  nowMs: number = Date.now(),
): ChatPresence {
  if (!mover) return 'unknown'
  if (typeof mover.locationUpdatedAt === 'string' && mover.locationUpdatedAt) {
    return isLocationFresh(mover, nowMs) ? 'online' : 'offline'
  }
  return mover.isOnline === true ? 'online' : 'offline'
}

/** A value read back from the API; anything else is `unknown`. */
export function asChatPresence(value: unknown): ChatPresence {
  return value === 'online' || value === 'offline' ? value : 'unknown'
}

/** How often the open chat refreshes the mover's state. */
export const CHAT_PRESENCE_POLL_MS = 60_000
