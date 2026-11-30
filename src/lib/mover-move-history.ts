/**
 * The mover's move history (`/my-moves`, BACKLOG 14): every move the mover has
 * held, newest first, with a filter. Web twin of the mover app's
 * `app/my-moves.tsx` and its `mapDbStatus` (`pickltmover/lib/move-status.ts`):
 * the same four groups over the same statuses.
 */

export type MoverHistoryCategory = 'all' | 'pending' | 'in_progress' | 'completed' | 'cancelled'

export const MOVER_HISTORY_CATEGORIES: readonly MoverHistoryCategory[] = [
  'all',
  'pending',
  'in_progress',
  'completed',
  'cancelled',
] as const

const PENDING = new Set(['draft', 'booked', 'pending_payment', 'paid', 'mover_assigned'])
const IN_PROGRESS = new Set([
  'mover_accepted',
  'mover_en_route',
  'mover_arrived',
  'loading',
  'in_transit',
  'arrived_destination',
  'unloading',
  'awaiting_payment',
])

/** A stored `moves.status` → its group. Anything unknown counts as cancelled, as in the app. */
export function historyGroup(status: string | null | undefined): Exclude<MoverHistoryCategory, 'all'> {
  const s = status ?? ''
  if (PENDING.has(s)) return 'pending'
  if (IN_PROGRESS.has(s)) return 'in_progress'
  if (s === 'completed') return 'completed'
  return 'cancelled'
}

export function toHistoryCategory(input: string | null | undefined): MoverHistoryCategory {
  return (MOVER_HISTORY_CATEGORIES as readonly string[]).includes(input ?? '') ? (input as MoverHistoryCategory) : 'all'
}

export interface HistoryMove {
  $id: string
  status: string
  /** The move date for a scheduled move; else when it was booked. */
  moveDate?: string | null
  $createdAt: string
}

/** The moves in `category`, newest first (by move date, else booking time). */
export function filterHistory<M extends HistoryMove>(moves: readonly M[], category: MoverHistoryCategory): M[] {
  const when = (m: M) => Date.parse(m.moveDate || m.$createdAt) || 0
  return moves
    .filter((m) => category === 'all' || historyGroup(m.status) === category)
    .sort((a, b) => when(b) - when(a))
}

/** How many moves each chip would show. */
export function historyCounts(moves: readonly HistoryMove[]): Record<MoverHistoryCategory, number> {
  const counts: Record<MoverHistoryCategory, number> = { all: moves.length, pending: 0, in_progress: 0, completed: 0, cancelled: 0 }
  for (const m of moves) counts[historyGroup(m.status)] += 1
  return counts
}
