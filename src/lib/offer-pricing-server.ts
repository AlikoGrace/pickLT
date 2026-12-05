/**
 * The price of an instant move for one particular mover, and the offer that
 * waits for the client (plan pickltmobile `.agent/plans/pricing/8.approach-distance.md`,
 * option B).
 *
 * The move is priced once; each offer then carries the mover's own drive to
 * the pickup address, so a mover sees earnings for their distance and the
 * client is never charged for someone else's. When a mover accepts an offer
 * that costs the client more than the price the client agreed to, the move is
 * not assigned: the client is asked first.
 *
 * Web port of `functions/acceptmove/src/offer-pricing.js` and of the server
 * half of `pending-offer.js`, on top of the web engine. The reader half is
 * `./pending-offer` (shared with the apps). Server-only.
 */
import { Query, type Databases, type Models } from 'node-appwrite'

import { APPWRITE, PLATFORM_TZ } from '@/lib/constants'
import { unknownAttributeOf, writeDroppingUnknownAttributes } from '@/lib/appwrite-write'
import { acceptedServiceDateFor } from '@/lib/mover-vetting'
import { relId, writeNotification } from '@/lib/notify'
import { AWAITING_CLIENT, CLIENT_CONFIRM_SECONDS, CLIENT_NO_ANSWER, parsePendingOffer, readPriceRiseReason, type PendingOffer, type PriceRiseReason } from '@/lib/pending-offer'
import { rate, type PricingConfig } from '@/lib/pricing'
import {
  crewMeetsMinimum,
  parseBreakdown,
  repriceApproach,
  repriceForCrew,
  repriceShortCrew,
  serializeBreakdown,
  shortCrewFloor,
  type QuoteBreakdown,
} from '@/lib/pricingEngine'
import { scheduledStartAt } from '@/lib/schedule-timing'
import { loadPricingConfig } from '@/lib/pricing-server'

export { AWAITING_CLIENT, CLIENT_CONFIRM_SECONDS, parsePendingOffer } from '@/lib/pending-offer'

type Row = Record<string, unknown>

// ── offer-pricing.js ───────────────────────────────────────────────────────

const EARTH_RADIUS_KM = 6371

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(lat2 - lat1)
  const dLon = rad(lon2 - lon1)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

function coord(v: unknown): number | null {
  // `null` and '' are "no position", not the equator.
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Straight-line metres from the mover's stored position to the pickup, or `null` when either is unknown. */
export function approachMetres(move: Row | null | undefined, mover: Row | null | undefined): number | null {
  const pLat = coord(move?.pickupLatitude)
  const pLng = coord(move?.pickupLongitude)
  const mLat = coord(mover?.currentLatitude)
  const mLng = coord(mover?.currentLongitude)
  if (pLat === null || pLng === null || mLat === null || mLng === null) return null
  if (mLat === 0 && mLng === 0) return null
  return Math.round(haversineKm(pLat, pLng, mLat, mLng) * 1000)
}

/** A move's price for one mover. */
export interface MoverOffer {
  breakdown: QuoteBreakdown
  /** Straight-line metres from the mover to the pickup address; `null` when unknown (crew-only price). */
  approachM: number | null
  /** What the client pays with this mover, VAT included. */
  total: number
  /** What the mover earns: the total less VAT and less the platform fee. */
  payout: number
  /** Present only on a short-crew price (plan crew/3). */
  shortCrew?: { minimumCrew: number; crew: number; premium: number }
}

/**
 * The offer for this mover: the move's stored quote with the approach line for
 * the mover's distance, the vehicle line for the mover's class and the extra
 * helpers billed for the mover's crew (BACKLOG 27, plan crew/2). `null` when
 * the move has no v3 quote, is not an instant move, or a position is missing;
 * the caller then falls back to `priceForMoverCrew`.
 */
export function priceOfferForMover(args: {
  move: Row | null | undefined
  mover?: Row | null
  config?: PricingConfig | null
  /** A distance already measured (the one the offer row carries); otherwise it is measured here. */
  approachM?: number | null
}): MoverOffer | null {
  const { move, mover, config, approachM } = args
  if (!move || move.moveCategory !== 'instant') return null
  const stored = parseBreakdown(move.priceBreakdown)
  if (!stored || stored.mode !== 'instant') return null
  const metres =
    typeof approachM === 'number' && Number.isFinite(approachM)
      ? Math.max(0, Math.round(approachM))
      : approachMetres(move, mover)
  if (metres === null) return null
  // The mover's own vehicle class too: a rebroadcast can reach a mover with
  // another vehicle than the move was priced for (P6 pass 2026-11-29).
  const breakdown = repriceApproach(stored, metres / 1000, config, mover?.vehicleType, crewSizeOf(mover))
  return {
    breakdown,
    approachM: metres,
    total: breakdown.total,
    payout: Math.round((breakdown.net + (breakdown.discount || 0) - breakdown.platformFee) * 100) / 100,
  }
}

/** The mover's crew size (driver included), or `null` when unknown. */
export function crewSizeOf(mover: Row | null | undefined): number | null {
  const n = mover?.crewSize
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/**
 * The move's stored price billed for this mover's crew only (BACKLOG 27, plan
 * crew/2): the extra helpers the mover brings beyond the minimum crew, up to
 * the number asked for. Any move category. `null` when the move has no v3
 * quote or the price does not change for this crew (it never rises above the
 * asked-for quote). `approachM` is the move's stored one.
 */
export function priceForMoverCrew(args: {
  move: Row | null | undefined
  mover?: Row | null
  config?: PricingConfig | null
}): MoverOffer | null {
  const { move, mover, config } = args
  const stored = parseBreakdown(move?.priceBreakdown)
  if (!stored || !move) return null
  const crewSize = crewSizeOf(mover)
  if (crewSize === null) return null
  const breakdown = repriceForCrew(stored, crewSize, config)
  if (breakdown.total === stored.total && breakdown.profile.extraHelpers === stored.profile.extraHelpers) return null
  return {
    breakdown,
    approachM: typeof move.approachM === 'number' && Number.isFinite(move.approachM) ? move.approachM : null,
    total: breakdown.total,
    payout: Math.round((breakdown.net + (breakdown.discount || 0) - breakdown.platformFee) * 100) / 100,
  }
}

/**
 * The minimum crew of a move (driver included): the stored quote's charged
 * crew, max(tier crew, what the items need). `null` without a v3 quote.
 */
export function minimumCrewOfMove(move: Row | null | undefined): number | null {
  const crew = parseBreakdown(move?.priceBreakdown)?.profile?.crew
  return typeof crew === 'number' && Number.isFinite(crew) && crew >= 1 ? crew : null
}

/** The hard crew gate (BACKLOG 27): an unknown crew or minimum passes. */
export function moverMeetsMinimumCrew(move: Row | null | undefined, mover: Row | null | undefined): boolean {
  return crewMeetsMinimum(crewSizeOf(mover), minimumCrewOfMove(move))
}

// ── Short-crew fallback (plan crew/3; port of offer-pricing.js) ──────────────

/** The safety floor of a move (driver included); `null` without a v3 quote. */
export function floorCrewOfMove(move: Row | null | undefined): number | null {
  const stored = parseBreakdown(move?.priceBreakdown)
  return stored ? shortCrewFloor(stored) : null
}

/** The client's consent to a smaller crew: on unless they switched it off. */
export function smallerCrewAllowed(move: Row | null | undefined): boolean {
  return move?.allowSmallerCrew !== false
}

/**
 * Whether crews below the minimum crew may take this move now. Never when the
 * client switched it off. Instant: once `moves.shortCrewActiveAt` is set.
 * Scheduled: from `crew.shortCrewScheduledLeadHours` before the start.
 */
export function shortCrewFallbackActive(
  move: Row | null | undefined,
  opts: { nowMs?: number; config?: PricingConfig | null } = {},
): boolean {
  if (!move || !smallerCrewAllowed(move)) return false
  if (move.moveCategory === 'instant') return typeof move.shortCrewActiveAt === 'string' && move.shortCrewActiveAt !== ''
  if (move.moveCategory !== 'scheduled') return false
  const start = scheduledStartAt(
    {
      moveDate: typeof move.moveDate === 'string' ? move.moveDate : null,
      arrivalWindow: typeof move.arrivalWindow === 'string' ? move.arrivalWindow : null,
    },
    PLATFORM_TZ,
  )
  if (start === null) return false
  const leadHours = Math.max(0, rate(opts.config, 'crew.shortCrewScheduledLeadHours'))
  return (opts.nowMs ?? Date.now()) >= start - leadHours * 3600 * 1000
}

export type CrewFit = 'full' | 'short' | null

/** `'full'` (meets the minimum, or unknown), `'short'` (fallback active, at or above the floor) or `null`. */
export function crewFitOf(move: Row | null | undefined, mover: Row | null | undefined, fallbackActive: boolean): CrewFit {
  if (moverMeetsMinimumCrew(move, mover)) return 'full'
  const crew = crewSizeOf(mover)
  const floor = floorCrewOfMove(move)
  if (fallbackActive && crew !== null && floor !== null && crew >= floor) return 'short'
  return null
}

/** The short-crew price for this mover's crew (with their approach for an instant move); `null` when not short. */
export function priceShortCrewForMover(args: {
  move: Row | null | undefined
  mover?: Row | null
  config?: PricingConfig | null
  approachM?: number | null
}): MoverOffer | null {
  const { move, mover, config, approachM } = args
  const stored = parseBreakdown(move?.priceBreakdown)
  const crew = crewSizeOf(mover)
  if (!move || !stored || crew === null || crew >= stored.profile.crew) return null
  let base = stored
  let metres: number | null = typeof move.approachM === 'number' && Number.isFinite(move.approachM) ? move.approachM : null
  if (move.moveCategory === 'instant' && stored.mode === 'instant') {
    const m =
      typeof approachM === 'number' && Number.isFinite(approachM) ? Math.max(0, Math.round(approachM)) : approachMetres(move, mover)
    if (m !== null) {
      base = repriceApproach(stored, m / 1000, config, mover?.vehicleType, crew)
      metres = m
    }
  }
  const short = repriceShortCrew(base, crew, config)
  if (!short) return null
  return {
    breakdown: short.quote,
    approachM: metres,
    total: short.quote.total,
    payout: Math.round((short.quote.net + (short.quote.discount || 0) - short.quote.platformFee) * 100) / 100,
    shortCrew: { minimumCrew: short.minimumCrew, crew: short.crew, premium: short.premium },
  }
}

/** The price for this mover whichever way their crew fits (short-crew price, else the crew/2 offer). */
export function priceForMover(args: {
  move: Row | null | undefined
  mover?: Row | null
  config?: PricingConfig | null
  approachM?: number | null
  fit: CrewFit
}): MoverOffer | null {
  if (args.fit === 'short') return priceShortCrewForMover(args)
  return priceOfferForMover(args) ?? priceForMoverCrew(args)
}

/**
 * The move's price for this mover coming with a crew of `crew` people (plan
 * crew/3, crew negotiation; port of `priceForCrewSize` in offer-pricing.js).
 * Below the minimum crew the short-crew price, else the crew/2 price; `null`
 * below the floor or without a v3 quote.
 */
export function priceForCrewSize(args: {
  move: Row | null | undefined
  mover?: Row | null
  crew: number
  config?: PricingConfig | null
  approachM?: number | null
}): MoverOffer | null {
  const { move, mover, crew, config, approachM } = args
  const stored = parseBreakdown(move?.priceBreakdown)
  if (!move || !stored || typeof crew !== 'number' || !Number.isFinite(crew)) return null
  const size = Math.floor(crew)
  if (size < shortCrewFloor(stored)) return null
  const asCrew = { ...(mover || {}), crewSize: size }
  if (size < stored.profile.crew) return priceShortCrewForMover({ move, mover: asCrew, config, approachM })
  const offer = priceOfferForMover({ move, mover: asCrew, config, approachM })
  if (offer) return offer
  const breakdown = repriceForCrew(stored, size, config)
  return {
    breakdown,
    approachM: typeof move.approachM === 'number' && Number.isFinite(move.approachM) ? move.approachM : null,
    total: breakdown.total,
    payout: Math.round((breakdown.net + (breakdown.discount || 0) - breakdown.platformFee) * 100) / 100,
  }
}

/** Columns of a `move_requests` row that carry its price. */
export function offerColumns(offer: MoverOffer | null | undefined): Row {
  if (!offer) return {}
  return {
    offerTotalCents: Math.round(offer.total * 100),
    offerPayoutCents: Math.round(offer.payout * 100),
    ...(typeof offer.approachM === 'number' ? { offerApproachM: offer.approachM } : {}),
  }
}

/** Columns of a `moves` row when this offer becomes the price of the move. */
export function movePriceColumns(offer: MoverOffer): {
  estimatedPrice: number
  priceBreakdown: string
  approachM?: number
  vehicleType?: string
  crewSize?: string
} {
  const vehicleType = offer.breakdown?.profile?.vehicleType
  const totalCrew = offer.breakdown?.profile?.totalCrew
  return {
    estimatedPrice: offer.total,
    priceBreakdown: serializeBreakdown(offer.breakdown),
    ...(typeof offer.approachM === 'number' ? { approachM: offer.approachM } : {}),
    // The class the move is now priced with: the assigned mover's.
    ...(typeof vehicleType === 'string' && vehicleType ? { vehicleType } : {}),
    // The crew the move is now billed for (text column, driver included).
    ...(typeof totalCrew === 'number' && totalCrew >= 1 ? { crewSize: String(totalCrew) } : {}),
  }
}

/**
 * The market's rates, GLOBAL with the country's rows laid over. Never throws:
 * the compiled defaults apply. The web's one config loader, under the name the
 * functions use.
 */
export function loadPricingOverrides(databases: Databases, countryCode?: unknown): Promise<PricingConfig> {
  return loadPricingConfig(databases, typeof countryCode === 'string' ? countryCode : null)
}

// ── pending-offer.js (server half) ─────────────────────────────────────────

function cents(eur: unknown): number {
  const n = Number(eur)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

/**
 * Whether the client must confirm before this offer can be accepted: only when
 * it costs more than what they agreed to. The same price or a lower one goes
 * through, and the client pays the lower amount.
 */
export function offerNeedsClientConfirmation(agreedTotal: unknown, offerTotal: unknown): boolean {
  return cents(offerTotal) > cents(agreedTotal)
}

function quoteOf(raw: unknown): { lines: Row; profile?: Row } | null {
  let v: unknown = raw
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    } catch {
      return null
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const q = v as { lines?: unknown; profile?: unknown }
  if (!q.lines || typeof q.lines !== 'object') return null
  return { lines: q.lines as Row, profile: q.profile && typeof q.profile === 'object' ? (q.profile as Row) : undefined }
}

function billedCrew(quote: { profile?: Row }): number {
  const p = quote.profile ?? {}
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
  return num(p.totalCrew) ?? (num(p.crew) ?? 0) + (num(p.extraHelpers) ?? 0)
}

const CREW_LINES = ['labor', 'extraHelpers', 'workloadPremium'] as const

/**
 * Why this mover's offer costs the client more than the price they agreed to
 * (port of `priceRiseReason` in pending-offer.js): `approach` when the approach
 * line rose, `crew` when the crew lines rose or more people are billed, `both`;
 * anything it cannot attribute reads as `approach`.
 */
export function priceRiseReason(agreedQuote: unknown, offerQuote: unknown): PriceRiseReason {
  const agreed = quoteOf(agreedQuote)
  const offer = quoteOf(offerQuote)
  if (!agreed || !offer) return 'approach'
  const approach = cents(offer.lines.approach ?? 0) > cents(agreed.lines.approach ?? 0)
  const crewDelta = CREW_LINES.reduce((sum, k) => sum + cents(offer.lines[k] ?? 0) - cents(agreed.lines[k] ?? 0), 0)
  const crew = crewDelta > 0 || billedCrew(offer) > billedCrew(agreed)
  if (approach && crew) return 'both'
  return crew ? 'crew' : 'approach'
}

/**
 * The JSON kept in `moves.pendingOffer` while the client is being asked.
 * `reason` is `priceRiseReason`; `chosenMover` is true when this is the mover
 * the client picked (the move's first offer went to them).
 */
export function buildPendingOffer(args: {
  requestId: string
  moverProfileId: string
  moverName?: unknown
  total: unknown
  previousTotal: unknown
  approachM: unknown
  nowMs: number
  /** Extra helpers this mover brings (billed) and, when fewer, the number asked for (BACKLOG 27). */
  extraHelpers?: unknown
  extraHelpersRequested?: unknown
  reason?: unknown
  chosenMover?: unknown
}): string {
  return JSON.stringify({
    requestId: args.requestId,
    moverProfileId: args.moverProfileId,
    moverName: typeof args.moverName === 'string' ? args.moverName.slice(0, 80) : '',
    total: cents(args.total) / 100,
    previousTotal: cents(args.previousTotal) / 100,
    approachM: Math.max(0, Math.round(Number(args.approachM) || 0)),
    expiresAt: new Date(args.nowMs + CLIENT_CONFIRM_SECONDS * 1000).toISOString(),
    ...helperFields(args.extraHelpers, args.extraHelpersRequested),
    reason: readPriceRiseReason(args.reason),
    chosenMover: args.chosenMover === true,
  })
}

/**
 * Whether `moverProfileId` is the mover the client picked for this move: the
 * move's first offer went to them (port of acceptmove's `isChosenMover`).
 * `false` when it cannot be read.
 */
export async function isChosenMover(databases: Databases, moveId: string, moverProfileId: string): Promise<boolean> {
  try {
    const first = await databases.listDocuments(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, [
      Query.equal('moveId', moveId),
      Query.orderAsc('$createdAt'),
      Query.limit(1),
    ])
    const row = first.documents?.[0] as Row | undefined
    return !!row && relId(row.moverProfileId) === moverProfileId
  } catch (e) {
    console.error(`[offer-pricing] first offer of move ${moveId} unreadable:`, e)
    return false
  }
}

function helperFields(billed: unknown, requested: unknown): { extraHelpers?: number; extraHelpersRequested?: number } {
  const b = typeof billed === 'number' && Number.isFinite(billed) ? Math.max(0, Math.floor(billed)) : null
  const r = typeof requested === 'number' && Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : null
  if (b === null) return {}
  return r !== null && r > b ? { extraHelpers: b, extraHelpersRequested: r } : { extraHelpers: b }
}

export function pendingOfferExpired(offer: PendingOffer | null | undefined, nowMs: number): boolean {
  return !offer || Date.parse(offer.expiresAt) <= nowMs
}

/**
 * Whether a write failed only because a column of this feature does not exist
 * yet (the schema script has not been applied). Callers retry without the new
 * columns, so code deployed ahead of the schema keeps working as before.
 */
export function isUnknownAttributeError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e ?? '')
  return unknownAttributeOf(e) !== null || /unknown attribute|invalid document structure|attribute not found|unknown column/i.test(msg)
}

// ── What the two web routes share ──────────────────────────────────────────

/**
 * A move is assignable when it sits in a pre-assignment status.
 * Mirrors functions/acceptmove/src/main.js and pickltmover/lib/move-requests.ts.
 */
export const ASSIGNABLE_STATUSES: ReadonlySet<unknown> = new Set([
  'draft',
  'pending_payment',
  'paid',
  'booked',
  'mover_assigned',
])

/**
 * Assign the mover and advance the move, as `/api/mover/accept-move` always
 * did, plus the price for this mover and the end of any price prompt. The
 * columns of this feature are dropped one by one when the schema does not have
 * them yet, which leaves exactly the write the route made before.
 */
export async function assignMoveToMover(args: {
  databases: Databases
  moveId: string
  moverProfile: Row & { $id: string }
  /** `movePriceColumns(offer)`, or nothing when the move keeps its stored price. */
  priceColumns?: Row | null
  nowMs?: number
  tag?: string
}): Promise<Models.Document & Row> {
  const { databases, moveId, moverProfile, priceColumns } = args
  return writeDroppingUnknownAttributes<Models.Document & Row>(
    {
      moverProfileId: moverProfile.$id,
      status: 'mover_accepted',
      // Snapshot of the vehicle doing the job (master D13); the client's
      // requested class in `moves.vehicleType` is left alone.
      vehicleId: moverProfile.currentVehicleId ?? null,
      // The service day of the acceptance: what the daily cap counts on.
      acceptedServiceDate: acceptedServiceDateFor(args.nowMs ?? Date.now(), PLATFORM_TZ),
      ...(priceColumns ?? {}),
      pendingOffer: null,
    },
    async (data) =>
      (await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId, data)) as Models.Document & Row,
    args.tag ?? 'assign-move',
  )
}

/**
 * Close a price prompt without assigning, and tell the mover at once. Never
 * throws: the caller has already decided the outcome.
 */
export async function closePendingOffer(args: {
  databases: Databases
  move: Row
  moveId: string
  pending: PendingOffer
  /** `unconfirmed` (no answer in time) falls back to `expired` before the schema has it. */
  requestStatus: 'cancelled' | 'expired' | typeof CLIENT_NO_ANSWER
  i18nKey: 'offer.clientDeclined' | 'offer.clientNoAnswer'
  /** English fallback; the recipient reads `i18nKey` in their own language. */
  title: string
  body: string
}): Promise<void> {
  const { databases, move, moveId, pending } = args
  const respondedAt = new Date().toISOString()
  const update = (status: string) =>
    databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, pending.requestId, {
      status,
      respondedAt,
    })
  await update(args.requestStatus)
    .catch((e) => {
      // Before scripts/widen-request-status.ts the enum has no `unconfirmed`.
      if (args.requestStatus === CLIENT_NO_ANSWER) return update('expired')
      throw e
    })
    .catch((e) => console.warn(`[offer] closing request ${pending.requestId} failed:`, e))
  await databases
    .updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId, { pendingOffer: null })
    .catch((e) => console.warn(`[offer] clearing the price prompt on ${moveId} failed:`, e))
  let moverAuthId: string | null = null
  try {
    const mover = await databases.getDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVER_PROFILES,
      pending.moverProfileId,
    )
    moverAuthId = relId(mover.userId)
  } catch (e) {
    console.warn(`[offer] mover ${pending.moverProfileId} not readable for the notice:`, e)
  }
  if (!moverAuthId) return
  const handle = typeof move.handle === 'string' ? move.handle : ''
  await writeNotification({
    userId: moverAuthId,
    type: 'system',
    title: args.title,
    body: args.body,
    data: { moveId, handle: move.handle ?? null, requestId: pending.requestId },
    i18n: { key: args.i18nKey, params: { handle } },
  })
}

/**
 * After an assignment: the other open offers for this move stop showing. A
 * pending one is declined (as the accept route always did); another mover's
 * price that was still with the client is closed. Best-effort, never throws.
 */
export async function closeOtherOffers(args: {
  databases: Databases
  moveId: string
  acceptedRequestId: string
  /** `moves.pendingOffer` as read before the assignment. */
  pendingOfferRaw?: unknown
}): Promise<void> {
  const { databases, moveId, acceptedRequestId } = args
  const respondedAt = new Date().toISOString()
  try {
    const others = await databases.listDocuments(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, [
      Query.equal('status', ['pending']),
      Query.limit(100),
    ])
    // Filter in application code to avoid Query issues with relationship fields.
    const toDecline = others.documents.filter((r) => r.$id !== acceptedRequestId && relId(r.moveId) === moveId)
    await Promise.all(
      toDecline.map((r) =>
        databases
          .updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, r.$id, { status: 'declined', respondedAt })
          .catch((e) => console.warn('Failed to decline request', r.$id, e)),
      ),
    )
  } catch (e) {
    // Non-fatal: the move was already assigned.
    console.warn('Failed to decline other requests (non-fatal):', e)
  }
  const open = parsePendingOffer(args.pendingOfferRaw)
  if (open && open.requestId !== acceptedRequestId) {
    try {
      const row = await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, open.requestId)
      if (row.status === AWAITING_CLIENT) {
        await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, open.requestId, {
          status: 'expired',
          respondedAt,
        })
      }
    } catch (e) {
      console.warn(`[offer] closing superseded request ${open.requestId} failed:`, e)
    }
  }
}
