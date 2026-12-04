/**
 * Crew negotiation on a higher price (plan
 * `pickltmobile/.agent/plans/crew/3.short-crew-fallback-and-negotiation.md`, part 2).
 * Web port of `functions/acceptmove/src/crew-negotiation.js`: the pure rules.
 * Pure: no I/O.
 */

/** How long each step (the client's ask, the mover's counter) stays open. */
export const NEGOTIATION_STEP_SECONDS = 300

export const NEGOTIATION_STATUS = {
  pending: 'pending',
  countered: 'countered',
  accepted: 'accepted',
  declined: 'declined',
  expired: 'expired',
} as const

export const OPEN_NEGOTIATION_STATUSES: string[] = [NEGOTIATION_STATUS.pending, NEGOTIATION_STATUS.countered]

export const CREW_NOTIFICATION_TYPES = {
  request: 'crew_request',
  counter: 'crew_counter',
  answer: 'crew_answer',
} as const

export type NegotiationRow = Record<string, unknown> & {
  $id: string
  status: string
  round?: number
  requestedCrew?: number
  requestedTotalCents?: number
  counterCrew?: number | null
  counterTotalCents?: number | null
  expiresAt?: string
}

export type CrewNegotiationError =
  | 'crewNegotiation.outOfRange'
  | 'crewNegotiation.notOpen'
  | 'crewNegotiation.oneCounter'
  | 'generic.badRequest'

/**
 * The smallest crew a client may ask for (owner 2026-12-04): never fewer than
 * two people, even when the items alone need one.
 */
export const MIN_ASK_CREW = 2

/** The crew sizes the client may ask for: the floor (at least `MIN_ASK_CREW`) up to one below the mover's crew. */
export function askableCrews(floorCrew: unknown, moverCrew: unknown): number[] {
  const floor = Math.max(MIN_ASK_CREW, Math.floor(Number(floorCrew) || 1))
  const top = Math.floor(Number(moverCrew))
  if (!Number.isFinite(top)) return []
  const out: number[] = []
  for (let c = floor; c < top; c += 1) out.push(c)
  return out
}

/** The crew sizes the mover may counter with: strictly between the ask and their own crew. */
export function counterCrews(requestedCrew: unknown, moverCrew: unknown): number[] {
  const low = Math.floor(Number(requestedCrew))
  const top = Math.floor(Number(moverCrew))
  if (!Number.isFinite(low) || !Number.isFinite(top)) return []
  const out: number[] = []
  for (let c = low + 1; c < top; c += 1) out.push(c)
  return out
}

export function stepExpired(row: { expiresAt?: unknown } | null | undefined, nowMs: number): boolean {
  const t = Date.parse(String(row?.expiresAt ?? ''))
  return !Number.isFinite(t) || t <= nowMs
}

export function stepDeadline(nowMs: number): string {
  return new Date(nowMs + NEGOTIATION_STEP_SECONDS * 1000).toISOString()
}

export function checkAnswer(args: {
  row: NegotiationRow | null
  moverCrew: number | null
  decision: unknown
  crew?: unknown
  nowMs: number
}): CrewNegotiationError | null {
  const { row, moverCrew, decision, crew, nowMs } = args
  if (!row || row.status !== NEGOTIATION_STATUS.pending) return 'crewNegotiation.notOpen'
  if (stepExpired(row, nowMs)) return 'crewNegotiation.notOpen'
  if (decision === 'accept' || decision === 'decline') return null
  if (decision !== 'counter') return 'generic.badRequest'
  if ((Number(row.round) || 1) >= 2) return 'crewNegotiation.oneCounter'
  if (typeof crew !== 'number' || !Number.isInteger(crew)) return 'crewNegotiation.outOfRange'
  return counterCrews(row.requestedCrew, moverCrew).includes(crew) ? null : 'crewNegotiation.outOfRange'
}

export function checkRespond(args: { row: NegotiationRow | null; decision: unknown; nowMs: number }): CrewNegotiationError | null {
  const { row, decision, nowMs } = args
  if (decision !== 'accept' && decision !== 'original' && decision !== 'search') return 'generic.badRequest'
  if (decision !== 'accept') return null
  if (!row || row.status !== NEGOTIATION_STATUS.countered || stepExpired(row, nowMs)) return 'crewNegotiation.notOpen'
  return null
}

export interface NegotiationSummary {
  id: string
  status: string
  round: number
  requestedCrew: number | null
  requestedTotal: number
  expiresAt: string | null
  counterCrew?: number
  counterTotal?: number
}

export function negotiationSummary(row: NegotiationRow | null | undefined): NegotiationSummary | null {
  if (!row) return null
  const out: NegotiationSummary = {
    id: row.$id,
    status: row.status,
    round: Number(row.round) || 1,
    requestedCrew: typeof row.requestedCrew === 'number' ? row.requestedCrew : null,
    requestedTotal: (Number(row.requestedTotalCents) || 0) / 100,
    expiresAt: typeof row.expiresAt === 'string' ? row.expiresAt : null,
  }
  if (typeof row.counterCrew === 'number') {
    out.counterCrew = row.counterCrew
    out.counterTotal = (Number(row.counterTotalCents) || 0) / 100
  }
  return out
}
