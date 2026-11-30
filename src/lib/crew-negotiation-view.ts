/**
 * What the web screens show for a crew negotiation on a higher price (plan
 * `pickltmobile/.agent/plans/crew/3.short-crew-fallback-and-negotiation.md`,
 * part 2), and the request bodies they send. The client half drives
 * `PendingOfferPrompt`; the mover half drives `CrewRequestPanel`. The routes
 * are `/api/moves/crew-negotiation` and `/api/mover/crew-negotiation`.
 *
 * Pure: no I/O, no React.
 */
import type { CrewNegotiationState } from '@/lib/pending-offer'

// ─── Shared ─────────────────────────────────────────────

/** A crew size the client may ask for (or the mover may counter with), priced by the engine. */
export interface CrewOption {
  crew: number
  total: number
}

export interface CounterOption extends CrewOption {
  /** What the mover earns at this size. */
  payout: number
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null)

/** Tolerant reader for a negotiation as the routes return it (`negotiationSummary`). */
export function readNegotiation(raw: unknown): CrewNegotiationState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id || typeof r.status !== 'string') return null
  const n: CrewNegotiationState = {
    id: r.id,
    status: r.status,
    round: num(r.round) ?? 1,
    requestedCrew: num(r.requestedCrew),
    requestedTotal: num(r.requestedTotal),
    expiresAt: typeof r.expiresAt === 'string' ? r.expiresAt : null,
  }
  const counterCrew = num(r.counterCrew)
  const counterTotal = num(r.counterTotal)
  if (counterCrew !== null) n.counterCrew = counterCrew
  if (counterTotal !== null) n.counterTotal = counterTotal
  return n
}

/** True while the step's deadline is still ahead (a missing deadline counts as passed). */
export function stepOpen(negotiation: { expiresAt: string | null } | null | undefined, nowMs: number): boolean {
  const t = Date.parse(String(negotiation?.expiresAt ?? ''))
  return Number.isFinite(t) && t > nowMs
}

/** The later of two ISO times; an unreadable one is ignored. `null` when both are. */
export function laterDeadline(a: string | null | undefined, b: string | null | undefined): string | null {
  const ta = Date.parse(String(a ?? ''))
  const tb = Date.parse(String(b ?? ''))
  if (!Number.isFinite(ta) && !Number.isFinite(tb)) return null
  if (!Number.isFinite(tb)) return new Date(ta).toISOString()
  if (!Number.isFinite(ta)) return new Date(tb).toISOString()
  return new Date(Math.max(ta, tb)).toISOString()
}

// ─── Client (the price prompt) ──────────────────────────

export type ClientDecision = 'accept' | 'original' | 'search'

export const crewOptionsPayload = (moveId: string) => ({ moveId, action: 'options' as const })
export const crewAskPayload = (moveId: string, crew: number) => ({ moveId, action: 'ask' as const, crew })
export const crewRespondPayload = (moveId: string, decision: ClientDecision) => ({
  moveId,
  action: 'respond' as const,
  decision,
})

/** The sizes the client may ask for, from the `options` reply; anything unusable is dropped. */
export function readCrewOptions(data: unknown): CrewOption[] {
  const list = (data as { options?: unknown } | null)?.options
  if (!Array.isArray(list)) return []
  const out: CrewOption[] = []
  for (const o of list) {
    const crew = num((o as Record<string, unknown>)?.crew)
    const total = num((o as Record<string, unknown>)?.total)
    if (crew !== null && total !== null && Number.isInteger(crew) && crew > 0) out.push({ crew, total })
  }
  return out.sort((a, b) => a.crew - b.crew)
}

/**
 * The negotiation the prompt goes by: the one on the move row when there is
 * one (realtime keeps it current), else the one this page just created and the
 * row has not caught up with yet.
 */
export function effectiveNegotiation(
  fromRow: CrewNegotiationState | null | undefined,
  local: CrewNegotiationState | null | undefined,
): CrewNegotiationState | null {
  return fromRow ?? local ?? null
}

/**
 * The prompt's deadline: the offer's, or the open negotiation step's when that
 * is later (an ask moves the deadline; the row may lag behind this page).
 */
export function promptDeadline(offerExpiresAt: string, negotiation: CrewNegotiationState | null): string {
  const open = negotiation && (negotiation.status === 'pending' || negotiation.status === 'countered')
  return (open ? laterDeadline(offerExpiresAt, negotiation.expiresAt) : null) ?? offerExpiresAt
}

/**
 * - `price`: the higher-price prompt (Confirm / Decline, and the ask link when sizes exist);
 * - `picker`: the client picks a smaller crew;
 * - `waiting`: the mover is answering the ask;
 * - `counter`: the mover suggested another size; the client answers.
 */
export type ClientCrewView = 'price' | 'picker' | 'waiting' | 'counter'

export function clientCrewView(args: {
  negotiation: CrewNegotiationState | null
  picking: boolean
  nowMs: number
}): ClientCrewView {
  const { negotiation, picking, nowMs } = args
  if (!negotiation) return picking ? 'picker' : 'price'
  if (negotiation.status === 'pending' && stepOpen(negotiation, nowMs)) return 'waiting'
  if (
    negotiation.status === 'countered' &&
    stepOpen(negotiation, nowMs) &&
    typeof negotiation.counterCrew === 'number' &&
    typeof negotiation.counterTotal === 'number'
  ) {
    return 'counter'
  }
  return 'price'
}

/** The line above Confirm / Decline once a negotiation ended without agreement. */
export function clientCrewNotice(negotiation: CrewNegotiationState | null, nowMs: number): 'declined' | 'expired' | null {
  if (!negotiation) return null
  if (negotiation.status === 'declined') return 'declined'
  if (negotiation.status === 'expired') return 'expired'
  if ((negotiation.status === 'pending' || negotiation.status === 'countered') && !stepOpen(negotiation, nowMs)) return 'expired'
  return null
}

/** The ask is offered once, before any negotiation, and only when a smaller crew costs less. */
export function canAskSmallerCrew(options: CrewOption[], negotiation: CrewNegotiationState | null): boolean {
  return !negotiation && options.length > 0
}

/** How the page hears about a respond that went through. */
export function respondOutcome(decision: ClientDecision): 'accepted' | 'declined' {
  return decision === 'search' ? 'declined' : 'accepted'
}

// ─── Mover (the crew request panel) ─────────────────────

export type MoverDecision = 'accept' | 'counter' | 'decline'

export const crewStatusPayload = (negotiationId: string) => ({ negotiationId, action: 'status' as const })
export function crewAnswerPayload(negotiationId: string, decision: MoverDecision, crew?: number) {
  return decision === 'counter' && typeof crew === 'number'
    ? { negotiationId, action: 'answer' as const, decision, crew }
    : { negotiationId, action: 'answer' as const, decision }
}

export interface MoverCrewStatus {
  moveId: string
  handle: string | null
  currency: string
  negotiation: CrewNegotiationState | null
  requestedPayout: number | null
  moverCrew: number | null
  counterOptions: CounterOption[]
}

/** Tolerant reader for the `status` reply; `null` when it is not one. */
export function readMoverCrewStatus(data: unknown): MoverCrewStatus | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (d.ok !== true || typeof d.moveId !== 'string') return null
  const counterOptions: CounterOption[] = []
  if (Array.isArray(d.counterOptions)) {
    for (const o of d.counterOptions) {
      const r = (o ?? {}) as Record<string, unknown>
      const crew = num(r.crew)
      const total = num(r.total)
      const payout = num(r.payout)
      if (crew !== null && total !== null && payout !== null) counterOptions.push({ crew, total, payout })
    }
  }
  return {
    moveId: d.moveId,
    handle: typeof d.handle === 'string' && d.handle ? d.handle : null,
    currency: typeof d.currency === 'string' && d.currency ? d.currency : 'EUR',
    negotiation: readNegotiation(d.negotiation),
    requestedPayout: num(d.requestedPayout),
    moverCrew: num(d.moverCrew),
    counterOptions: counterOptions.sort((a, b) => a.crew - b.crew),
  }
}

/** The mover can still answer: the ask is pending and its step is open. */
export function moverCanAnswer(status: MoverCrewStatus | null, nowMs: number): boolean {
  return !!status?.negotiation && status.negotiation.status === 'pending' && stepOpen(status.negotiation, nowMs)
}

/**
 * When the client's answer is next due after the mover's step, so the
 * "waiting for the client" screen does not give up early: a counter opens a
 * new step, a decline hands the client a fresh price window.
 */
export function clientDeadlineAfterAnswer(args: {
  decision: MoverDecision
  negotiation: CrewNegotiationState | null
  nowMs: number
  clientConfirmSeconds: number
}): string | null {
  const { decision, negotiation, nowMs, clientConfirmSeconds } = args
  if (decision === 'counter') return negotiation?.expiresAt ?? null
  if (decision === 'decline') return new Date(nowMs + clientConfirmSeconds * 1000).toISOString()
  return null
}

// ─── Mover: finding the request ─────────────────────────

/** How far back the panel looks for a request (a step is open about 5 min). */
export const CREW_REQUEST_LOOKBACK_MS = 10 * 60 * 1000

interface NotificationLike {
  $id: string
  $createdAt: string
  type?: string | null
  data?: unknown
}

function dataOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * The negotiation a notification asks the mover about, or `null`. The type is
 * `crew_request`, or `system` while the type enum is not widened; the
 * `i18nKey` tells them apart.
 */
export function crewRequestIdOf(n: { type?: string | null; data?: unknown }): string | null {
  const data = dataOf(n.data)
  const isRequest = n.type === 'crew_request' || data.i18nKey === 'crewNegotiation.request'
  if (!isRequest) return null
  return typeof data.negotiationId === 'string' && data.negotiationId ? data.negotiationId : null
}

/** Requests from the lookback window not yet looked at in this tab, oldest first. */
export function newCrewRequestIds(docs: NotificationLike[], seen: Set<string>, nowMs: number): string[] {
  const out: { id: string; at: number }[] = []
  for (const d of docs) {
    const id = crewRequestIdOf(d)
    if (!id || seen.has(id) || out.some((o) => o.id === id)) continue
    const at = Date.parse(d.$createdAt)
    if (!Number.isFinite(at) || nowMs - at > CREW_REQUEST_LOOKBACK_MS) continue
    out.push({ id, at })
  }
  return out.sort((a, b) => a.at - b.at).map((o) => o.id)
}

/** `GET /api/notifications` for the lookback window. */
export function crewRequestsUrl(nowMs: number): string {
  const since = new Date(nowMs - CREW_REQUEST_LOOKBACK_MS).toISOString()
  return `/api/notifications?limit=20&since=${encodeURIComponent(since)}`
}
