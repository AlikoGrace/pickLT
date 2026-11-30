import type { TFunction } from 'i18next'

import { moverPayoutEur } from '@/lib/moverPayout'
import { parseBreakdown, repriceForCrew } from '@/lib/pricingEngine'

/**
 * "Crew: driver only" / "Crew: driver + N helpers" for a move, as shown to the
 * driver deciding whether to take it (crew master §5 Movers). Port of
 * `pickltmover/lib/crew-display.ts` — keep the two in step.
 *
 * `moves.crewSize` is the TOTAL crew the client was charged for (driver +
 * helpers, client-requested extras included), so helpers = crewSize − 1 — no
 * `+1` anywhere. Without a usable `crewSize` the stored quote's
 * `profile.totalCrew` is used; with neither, nothing is shown.
 */

interface CrewSource {
  crewSize?: unknown
  extraHelpers?: unknown
  priceBreakdown?: unknown
}

export interface MoveCrew {
  total: number
  helpers: number
  extraHelpers: number
}

function toInt(value: unknown, min: number): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const r = Math.round(n)
  return r >= min ? r : null
}

export function moveCrew(move: CrewSource): MoveCrew | null {
  const breakdown = parseBreakdown(move.priceBreakdown)
  const total = toInt(move.crewSize, 1) ?? toInt(breakdown?.profile.totalCrew, 1)
  if (total == null) return null
  const helpers = total - 1
  const extra = toInt(move.extraHelpers, 0) ?? toInt(breakdown?.profile.extraHelpers, 0) ?? 0
  return { total, helpers, extraHelpers: Math.min(extra, helpers) }
}

type Translate = TFunction | ((key: string, options?: Record<string, unknown>) => string)

export function crewLabel(t: Translate, move: CrewSource): string | null {
  const crew = moveCrew(move)
  if (!crew) return null
  const tr = t as (key: string, options?: Record<string, unknown>) => string
  const base =
    crew.helpers === 0
      ? tr('booking:pricing.assumptions.crewDriverOnly.label')
      : tr('booking:pricing.assumptions.crewHelpers.label', { count: crew.helpers })
  if (crew.extraHelpers === 0) return base
  return `${base} ${tr('web:mover.crew.requestedByClient.label', { count: crew.extraHelpers })}`
}

// ── Offers: what the mover must bring, and what they earn with their crew ──
// (BACKLOG 27, plan crew/2). The minimum crew (tier crew or what the items
// need, the quote's `profile.crew`) is required; the client's extra helpers are
// optional and billed only for the ones the mover brings.

export interface OfferCrew {
  /** People the mover must bring at least, driver included. */
  required: number
  /** Extra helpers the client asked for. */
  extrasAsked: number
}

export function offerCrew(move: CrewSource): OfferCrew | null {
  const breakdown = parseBreakdown(move.priceBreakdown)
  if (!breakdown) return null
  const required = toInt(breakdown.profile.crew, 1)
  if (required == null) return null
  const asked = toInt(breakdown.profile.extraHelpersRequested, 0) ?? toInt(breakdown.profile.extraHelpers, 0) ?? 0
  return { required, extrasAsked: asked }
}

/** "Bring at least N people, driver included" and, when asked, the extra-helper note. */
export function offerCrewLines(t: Translate, move: CrewSource): string[] {
  const crew = offerCrew(move)
  if (!crew) return []
  const tr = t as (key: string, options?: Record<string, unknown>) => string
  const lines = [tr('booking:pricing.moverCrew.required', { count: crew.required })]
  if (crew.extrasAsked > 0) lines.push(tr('booking:pricing.moverCrew.extrasAsked', { count: crew.extrasAsked }))
  return lines
}

/**
 * What the mover earns with their own crew (driver included): the stored
 * quote billed for that crew, less VAT and the platform fee. Null without a
 * quote or a known crew size.
 */
export function netAtCrew(move: CrewSource, crewSize: number | null | undefined): number | null {
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize) || crewSize < 1) return null
  const breakdown = parseBreakdown(move.priceBreakdown)
  if (!breakdown) return null
  const billed = repriceForCrew(breakdown, crewSize)
  return moverPayoutEur({ estimatedPrice: billed.total, priceBreakdown: billed })
}
