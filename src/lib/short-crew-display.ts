/**
 * Short-crew fallback, display decisions (plan crew/3, phase 2 web UI). Pure
 * helpers for the select-mover "Smaller crew" list, the client's crew line on a
 * booked move, and the mover's "Smaller crew job" line and pay. Every price
 * comes from the engine (`repriceShortCrew` / `repriceForCrew`).
 *
 * i18n-keys: booking:pricing.shortCrew.crewLine, booking:pricing.shortCrew.moverJob
 */
import type { TFunction } from 'i18next'

import { formatMoney } from '@/lib/format'
import { moverPayoutEur } from '@/lib/moverPayout'
import type { PricingConfig } from '@/lib/pricing'
import { parseBreakdown, repriceForCrew, repriceShortCrew, type QuoteBreakdown } from '@/lib/pricingEngine'
import { shortCrewSaving } from '@/lib/short-crew'

type Translate = TFunction | ((key: string, options?: Record<string, unknown>) => string)

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

// ── Client: select-mover ───────────────────────────────────────────────────

/** A mover's short-crew price on the select-mover list. */
export interface ShortCrewChoice {
  /** The quote billed for this mover's crew, with the workload premium. */
  quote: QuoteBreakdown
  crew: number
  minimumCrew: number
  premium: number
  /** Full-minimum-crew price minus this price, in the quote's currency. */
  saving: number
}

/**
 * The short-crew price for a mover whose crew is below the minimum, or `null`
 * when the crew is unknown, at or above the minimum, or below the floor the
 * items need. `quote` is the mover's full quote (`quoteForMover(...).quote`,
 * vehicle and approach included), so the price matches `create-instant`.
 */
export function shortCrewChoice(
  quote: QuoteBreakdown | null | undefined,
  crewSize: unknown,
  config?: PricingConfig | null,
): ShortCrewChoice | null {
  if (!quote) return null
  const short = repriceShortCrew(quote, crewSize, config)
  if (!short || short.missing <= 0) return null
  const full = repriceForCrew(short.quote, short.minimumCrew, config)
  return {
    quote: short.quote,
    crew: short.crew,
    minimumCrew: short.minimumCrew,
    premium: short.premium,
    saving: round2(full.total - short.quote.total),
  }
}

/** Smaller-crew movers in display order: bigger crews first, then cheaper (plan crew/3). */
export function sortShortCrewMovers<T extends { crewSize: number; price: number }>(movers: readonly T[]): T[] {
  return [...movers].sort((a, b) => b.crewSize - a.crewSize || a.price - b.price)
}

/**
 * Which movers the list shows: the full crews when there are any; otherwise,
 * when the client allows it, the smaller crews under the "Smaller crew" heading.
 */
export function moverListToShow<T>(
  full: readonly T[],
  short: readonly T[],
  allowSmallerCrew: boolean,
): { movers: T[]; shortCrew: boolean } {
  if (full.length > 0) return { movers: [...full], shortCrew: false }
  if (allowSmallerCrew && short.length > 0) return { movers: [...short], shortCrew: true }
  return { movers: [], shortCrew: false }
}

// ── Client: booked move ────────────────────────────────────────────────────

/** "Crew of N (smaller crew, you save X)" for a booked short-crew move; `null` otherwise. */
export function clientShortCrewLine(
  t: Translate,
  priceBreakdown: unknown,
  currency?: string | null,
  config?: PricingConfig | null,
): string | null {
  const s = shortCrewSaving(priceBreakdown, config)
  if (!s) return null
  const tr = t as (key: string, options?: Record<string, unknown>) => string
  return tr('booking:pricing.shortCrew.crewLine', {
    count: s.crew,
    amount: formatMoney(Math.max(0, s.saving), { currency: currency ?? undefined }),
  })
}

// ── Mover: offers and job details ──────────────────────────────────────────

/** `shortCrewOffer` as `/api/mover/available-moves` and `/nearby-moves` return it. */
export interface ShortCrewOfferWire {
  minimumCrew: number
  crew: number
  premium: number
  total?: number
  payout?: number
}

/** A smaller-crew job as the mover sees it. */
export interface ShortCrewJob {
  crew: number
  minimumCrew: number
  premium: number
  /** What the mover earns for it (net after VAT and the platform fee); `null` when unknown. */
  payout: number | null
}

interface ShortCrewSource {
  shortCrewOffer?: unknown
  priceBreakdown?: unknown
  allowSmallerCrew?: unknown
}

function wireOffer(raw: unknown): ShortCrewOfferWire | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!finite(o.minimumCrew) || !finite(o.crew) || !finite(o.premium)) return null
  if (!(o.crew < o.minimumCrew)) return null
  return {
    minimumCrew: o.minimumCrew,
    crew: o.crew,
    premium: o.premium,
    ...(finite(o.total) ? { total: o.total } : {}),
    ...(finite(o.payout) ? { payout: o.payout } : {}),
  }
}

/**
 * Whether a move is a smaller-crew job for this mover, and on what terms:
 * 1. the server's `shortCrewOffer` (available and nearby moves);
 * 2. a stored short-crew quote (`priceBreakdown.shortCrew`, a booked move);
 * 3. an offer to a mover whose crew is below the stored quote's minimum but
 *    not below the floor (request popup, open job details), priced with the
 *    engine for that crew. Never when the client switched smaller crews off.
 * `null` for a full-crew job.
 */
export function shortCrewJob(
  move: ShortCrewSource | null | undefined,
  myCrew?: number | null,
  config?: PricingConfig | null,
): ShortCrewJob | null {
  if (!move) return null
  const offer = wireOffer(move.shortCrewOffer)
  if (offer) {
    return { crew: offer.crew, minimumCrew: offer.minimumCrew, premium: offer.premium, payout: offer.payout ?? null }
  }
  const breakdown = parseBreakdown(move.priceBreakdown)
  if (!breakdown) return null
  if (breakdown.shortCrew) {
    const { crew, minimumCrew, premium } = breakdown.shortCrew
    // A bigger crew looking at a move once booked short is not on a short job.
    if (finite(myCrew) && myCrew >= minimumCrew) return null
    return {
      crew,
      minimumCrew,
      premium,
      payout: moverPayoutEur({ estimatedPrice: breakdown.total, priceBreakdown: breakdown }, config),
    }
  }
  if (move.allowSmallerCrew === false || !finite(myCrew)) return null
  const short = repriceShortCrew(breakdown, myCrew, config)
  if (!short || short.missing <= 0) return null
  return {
    crew: short.crew,
    minimumCrew: short.minimumCrew,
    premium: short.premium,
    payout: moverPayoutEur({ estimatedPrice: short.quote.total, priceBreakdown: short.quote }, config),
  }
}

/** "Smaller crew job: N people instead of M, workload premium X included". */
export function shortCrewJobLine(t: Translate, job: ShortCrewJob, currency?: string | null): string {
  const tr = t as (key: string, options?: Record<string, unknown>) => string
  return tr('booking:pricing.shortCrew.moverJob', {
    count: job.crew,
    minimum: job.minimumCrew,
    premium: formatMoney(job.premium, { currency: currency ?? undefined }),
  })
}
