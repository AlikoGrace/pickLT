/**
 * Short-crew fallback, client side (plan crew/3). Web port of
 * `pickltmobile/lib/short-crew.ts`. Pure helpers for the booking
 * toggle, the "Smaller crew" movers and the crew line on a booked move. Every
 * price comes from the engine (`repriceShortCrew` / `repriceForCrew`).
 *
 * i18n-keys: booking:pricing.shortCrew.toggle.helper, booking:pricing.shortCrew.crewLine,
 *   booking:pricing.shortCrew.moverJob
 */
import type { PricingConfig } from '@/lib/pricing'
import {
  parseBreakdown,
  repriceForCrew,
  repriceShortCrew,
  shortCrewFloor,
  type QuoteBreakdown,
} from '@/lib/pricingEngine'

/** The example the booking toggle shows: a crew one below the minimum and what it saves. */
export interface ShortCrewExample {
  /** The smaller crew, driver included. */
  crew: number
  /** The move's minimum crew. */
  minimumCrew: number
  /** Full-crew price minus the short-crew price, in the quote's currency. */
  saving: number
}

/**
 * The toggle's example for a quote, or `null` when the toggle is not shown:
 * the minimum crew is below 2, or the items need the full crew anyway (the
 * floor equals the minimum, so no smaller crew is possible).
 */
export function shortCrewExample(quote: QuoteBreakdown | null | undefined, config?: PricingConfig | null): ShortCrewExample | null {
  if (!quote) return null
  const minimumCrew = quote.profile.crew
  if (!(minimumCrew >= 2)) return null
  const crew = minimumCrew - 1
  if (crew < shortCrewFloor(quote)) return null
  const short = repriceShortCrew(quote, crew, config)
  if (!short) return null
  const full = repriceForCrew(quote, minimumCrew, config)
  return { crew, minimumCrew, saving: round2(full.total - short.quote.total) }
}

/** What a stored short-crew quote saves against the full minimum crew; `null` on a full-crew quote. */
export function shortCrewSaving(raw: unknown, config?: PricingConfig | null): { crew: number; minimumCrew: number; saving: number; premium: number } | null {
  const b = typeof raw === 'object' && raw !== null && 'version' in (raw as object) ? (raw as QuoteBreakdown) : parseBreakdown(raw)
  if (!b?.shortCrew) return null
  const full = repriceForCrew(b, b.shortCrew.minimumCrew, config)
  return {
    crew: b.shortCrew.crew,
    minimumCrew: b.shortCrew.minimumCrew,
    premium: b.shortCrew.premium,
    saving: round2(full.total - b.total),
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
