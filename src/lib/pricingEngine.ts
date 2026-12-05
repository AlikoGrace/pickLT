/**
 * The pricing engine — v3, tiered. Web port.
 *
 *   FINAL PRICE = Base + Distance + Vehicle + Crew labour + Items + Packing
 *               + Handling/Access + Services + Storage
 *               → × mode multiplier (instant) → + platform fee
 *               → floor at the minimum charge → − discount (never more than
 *                 the platform fee; the mover's pay is untouched) → + VAT
 *
 * One engine quotes both booking modes from the same inputs; the three service
 * tiers are configuration profiles of it, not separate calculators (Executive
 * Framework §4; MoveDNA §2–§5). Every rate is read through `rate()` so an admin
 * can change it without a deploy, and every rate a quote reads is echoed back in
 * `breakdown.rates` so the quote records the exact rules used (Framework §7.2).
 *
 * MONEY IS INTEGER CENTS inside this file (master D4). Each component is rounded
 * to cents before summing, and the result is reconciled line by line — a quote
 * whose lines do not add up to its total throws rather than ships.
 *
 * Pure: no I/O, no clock, no React, no Appwrite. This is the port of
 * `pickltmobile/lib/pricing-engine.ts` with this repo's import names and
 * catalog shape (`InventoryItemDef.id` / `.meta.*` instead of `itemId` /
 * top-level dimensions). The arithmetic is identical and is pinned by the
 * shared golden fixture (`__tests__/pricing-parity.test.ts`). Normative
 * arithmetic: `pickltmobile/.agent/plans/pricing/0.master.md` §6.3.
 */

import type { InventoryItemDef } from './classifyMove'
import type { MoveType } from './types'
import { computeMoveVolume, type CustomItemSize } from './moveVolume'
import { isCurrencyCode, normalizeCurrency, type CurrencyCode } from './currency'
import { rate, rateOrNull, type PricingConfig, type PricingKey } from './pricing'

// ── Vocabulary ─────────────────────────────────────────────────────────────

/** Wire values. Displayed as Normal / Medium / Premium (master D1). */
export type ServiceTier = MoveType
export type BookingMode = 'instant' | 'scheduled'
export type VehicleClass = 'small_van' | 'medium_truck' | 'large_truck'
export type PackingLevel = 'none' | 'partial' | 'full' | 'unpacking'

export const SERVICE_TIERS: readonly ServiceTier[] = ['light', 'regular', 'premium']
export const VEHICLE_BY_RANK: readonly VehicleClass[] = ['small_van', 'medium_truck', 'large_truck']
export const VEHICLE_RANK: Record<VehicleClass, number> = {
  small_van: 0,
  medium_truck: 1,
  large_truck: 2,
}
/** i18n key of the short customer-facing tier name ("Normal", "Medium", "Premium"). */
export const TIER_DISPLAY_KEY: Record<ServiceTier, string> = {
  light: 'booking:moveType.light.short',
  regular: 'booking:moveType.regular.short',
  premium: 'booking:moveType.premium.short',
}

export function isVehicleClass(v: unknown): v is VehicleClass {
  return v === 'small_van' || v === 'medium_truck' || v === 'large_truck'
}

export function isServiceTier(v: unknown): v is ServiceTier {
  return v === 'light' || v === 'regular' || v === 'premium'
}

// ── Input / output shapes (master §6.1) ────────────────────────────────────

/**
 * A user-described item, as the engine needs it. The mobile client's
 * `CustomItem` is this plus `id`/`name`; the web booking context stores the
 * size band and weight as free text and normalises them through
 * `lib/pricingInputs.ts` before quoting.
 */
export interface PricingCustomItem {
  quantity: number
  approxSize?: CustomItemSize | string | null
  approxWeight?: number | null
}

export interface PricingBasket {
  /** `{ itemId: quantity }` — the shape persisted on `moves.inventoryItems`. */
  counts: Record<string, number>
  customItems: PricingCustomItem[]
}

export interface QuoteInput {
  tier: ServiceTier
  mode: BookingMode
  /** Route distance in km. Non-finite or negative reads as 0. */
  distanceKm: number
  /** Route duration in seconds. Non-finite or negative reads as 0. */
  durationSeconds: number
  basket: PricingBasket
  catalog: InventoryItemDef[]
  /** The selected mover's vehicle class when a mover is known (master D8). */
  vehicleType?: string | null
  /** Pickup floors without a lift + drop-off floors without a lift. */
  floorsNoLift?: number
  /** Number of addresses needing a no-parking (Halteverbot) arrangement, 0–2. */
  haltverbotCount?: number
  packingLevel?: PackingLevel | string | null
  /** Additional service ids (`furniture_disassembly`, …). */
  services?: readonly string[] | null
  storageWeeks?: number
  /** Euros. No UI yet; reserved for promotions (master §10). */
  discountEur?: number
  /**
   * Helpers the client adds on top of the charged crew (crew master D2).
   * Floored to an integer and clamped to 0…`crew.maxExtraHelpers`; each is
   * billed at the tier labour rate for the billable hours, which they do not
   * shorten.
   */
  extraHelpers?: number
  /**
   * Straight-line distance, in km, from the mover to the pickup address (plan
   * pricing/8). Priced for instant moves only; absent or 0 means no charge.
   */
  approachKm?: number
  /**
   * ISO-3166-1 alpha-2 of the PICKUP country (plan `wave-2026-10/4` C2) — the
   * market whose VAT and tariff this quote was priced with. The caller resolves
   * the matching config (`toPricingConfig(rows, countryCode)`); the engine only
   * records it on the breakdown so a stored quote names its market.
   */
  countryCode?: string | null  /**
   * The market's currency (plan currency/0). The caller resolves it with the
   * config; the engine does no conversion and only records it on the quote.
   * Absent or unknown reads as euro.
   */
  currency?: string | null
}

export interface QuoteLine {
  key: string
  amountEur: number
  qty?: number
  unitEur?: number
}

export interface QuoteProfile {
  itemCount: number
  loadedVolumeM3: number
  rawVolumeM3: number
  weightKg: number
  requiredCrew: number
  /** Charged base crew incl. the driver: max(tier crew, required crew). */
  crew: number
  /** Client-added helpers after the clamp (crew master D2). */
  extraHelpers: number
  /** `crew + extraHelpers` — the crew that turns up and is stored on the move. */
  totalCrew: number
  /**
   * The extra helpers the client asked for, present only when this quote bills
   * fewer because the mover it is priced for brings fewer (BACKLOG 27, plan
   * crew/2). `extraHelpers` is then the billed count.
   */
  extraHelpersRequested?: number
  /** Driving distance to the pickup the approach line was priced on; 0 when none. */
  approachKm: number
  vehicleType: VehicleClass
  billableHours: number
  distanceKm: number
  durationHours: number
}

export interface QuoteLines {
  base: number
  distance: number
  vehicle: number
  labor: number
  extraHelpers: number
  items: number
  packing: number
  handling: number
  /** The mover's drive to the pickup address (instant moves). */
  approach: number
  services: number
  storage: number
  /**
   * Present only on a short-crew quote (plan crew/3): the workload premium the
   * smaller crew earns for the missing helpers. `labor` is then the labour of
   * the crew that comes.
   */
  workloadPremium?: number
}

/** What a short-crew quote records (plan crew/3); absent on every other quote. */
export interface ShortCrewInfo {
  /** The move's minimum crew (`profile.crew`). */
  minimumCrew: number
  /** The crew that comes, driver included. */
  crew: number
  /** The workload premium, in the quote's currency (= `lines.workloadPremium`). */
  premium: number
}

export interface QuoteBreakdown {
  version: 'v3'
  /** The currency every amount of this quote is in: the market's (plan currency/0). */
  currency: CurrencyCode
  /** Pickup country the quote was priced for (ISO2); absent on quotes from before the country wave. */
  countryCode?: string | null
  tier: ServiceTier
  mode: BookingMode
  profile: QuoteProfile
  /** Every value in euros, two decimals, already rounded. */
  lines: QuoteLines
  operationalSubtotal: number
  modeMultiplier: number
  /** `adjustedSubtotal − operationalSubtotal`; 0 for scheduled. */
  modeAdjustment: number
  adjustedSubtotal: number
  /** The full fee, before any discount. The mover's pay is `net + discount − platformFee`. */
  platformFee: number
  /** A client credit, taken out of the platform fee: never more than `platformFee`. The platform keeps `platformFee − discount`. */
  discount: number
  /** Present only when the fee capped the discount: the credit that was offered. A re-price uses it. */
  discountRequested?: number
  minimumApplied: boolean
  /** Before VAT, after the floor and the discount. */
  net: number
  vatRate: number
  vat: number
  /** What the customer pays. */
  total: number
  serviceLines: QuoteLine[]
  itemLines: QuoteLine[]
  /** Every registry key this quote read, with the value actually used. */
  rates: Record<string, number>
  assumptions: {
    unpricedItemIds: string[]
    unknownItemIds: string[]
    estimated: true
  }
  flags: {
    /** No vehicle class holds the loaded volume; priced as a large truck. */
    exceedsLargestVehicle: boolean
    /** The item/volume requirement exceeded `crew.max` and was capped. */
    crewCapped: boolean
  }
  /** Present only when a crew below the minimum crew is priced (plan crew/3). */
  shortCrew?: ShortCrewInfo
}

export class PricingReconcileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PricingReconcileError'
  }
}

// ── Money helpers (integer cents) ──────────────────────────────────────────

/** Half-up rounding to the nearest integer, stable for the negative-zero case. */
function roundHalfUp(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n)) || 0
}

/** Euros → integer cents. Non-finite reads as 0. */
function cents(eur: number): number {
  return Number.isFinite(eur) ? roundHalfUp(eur * 100) : 0
}

function eur(c: number): number {
  return c / 100
}

function nonNegative(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n)
  return Number.isFinite(v) && v > 0 ? v : 0
}

function round2(n: number): number {
  return roundHalfUp(n * 100) / 100
}

function round3(n: number): number {
  return roundHalfUp(n * 1000) / 1000
}

// ── Rate reading with a trace ──────────────────────────────────────────────

/**
 * A `rate()` that remembers every key it answered, so the quote can store the
 * exact rules used (Framework §7.2 "calculation trace").
 */
class RateTrace {
  readonly used: Record<string, number> = {}
  constructor(private readonly config: PricingConfig | null | undefined) {}

  get(key: PricingKey): number {
    const v = rate(this.config, key)
    this.used[key] = v
    return v
  }

  /** Runtime-assembled key; `null` when the registry does not know it. */
  maybe(key: string): number | null {
    const v = rateOrNull(this.config, key)
    if (v !== null) this.used[key] = v
    return v
  }
}

function tierKey(tier: ServiceTier, field: string): PricingKey {
  return `tier.${tier}.${field}` as PricingKey
}

// ── Item profile ───────────────────────────────────────────────────────────

interface BasketProfile {
  itemCount: number
  weightKg: number
  maxItemCrew: number
  itemLines: QuoteLine[]
  itemsCents: number
  unpricedItemIds: string[]
  unknownItemIds: string[]
}

const CUSTOM_PRICE_KEY: Record<CustomItemSize, PricingKey> = {
  small: 'items.custom.small',
  medium: 'items.custom.medium',
  large: 'items.custom.large',
  extra_large: 'items.custom.extraLarge',
}

const CUSTOM_VOLUME_KEY: Record<CustomItemSize, PricingKey> = {
  small: 'volume.custom.small',
  medium: 'volume.custom.medium',
  large: 'volume.custom.large',
  extra_large: 'volume.custom.extraLarge',
}

function basketProfile(
  basket: PricingBasket,
  catalog: InventoryItemDef[],
  trace: RateTrace,
): BasketProfile {
  const byId = new Map(catalog.map((i) => [i.id, i]))
  const out: BasketProfile = {
    itemCount: 0,
    weightKg: 0,
    maxItemCrew: 1,
    itemLines: [],
    itemsCents: 0,
    unpricedItemIds: [],
    unknownItemIds: [],
  }

  // Deterministic order: catalog ids sorted, then custom items in input order.
  const ids = Object.keys(basket.counts ?? {}).sort()
  for (const itemId of ids) {
    // Same tolerance as `computeMoveVolume`: only a finite positive NUMBER
    // counts, so items, weight, crew and volume always agree on the basket.
    const rawQty = basket.counts[itemId]
    const qty = typeof rawQty === 'number' && Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0
    if (qty <= 0) continue
    const def = byId.get(itemId)
    if (!def) {
      out.unknownItemIds.push(itemId)
      continue
    }
    out.itemCount += qty
    out.weightKg += nonNegative(def.meta?.weightKg) * qty
    const crew = Number(def.requiredCrew)
    if (Number.isFinite(crew) && crew > out.maxItemCrew) out.maxItemCrew = Math.floor(crew)

    const unit = def.unitPriceEur
    const unitEur = typeof unit === 'number' && Number.isFinite(unit) && unit >= 0 ? unit : null
    if (unitEur === null) out.unpricedItemIds.push(itemId)
    const lineCents = unitEur === null ? 0 : roundHalfUp(qty * unitEur * 100)
    out.itemsCents += lineCents
    out.itemLines.push({ key: itemId, qty, unitEur: unitEur ?? 0, amountEur: eur(lineCents) })
  }

  for (const ci of basket.customItems ?? []) {
    const qty = typeof ci.quantity === 'number' && Number.isFinite(ci.quantity) && ci.quantity > 0 ? ci.quantity : 0
    if (qty <= 0) continue
    out.itemCount += qty
    out.weightKg += nonNegative(ci.approxWeight) * qty
    // Unknown band → medium, the same call `customItemVolumeM3` makes.
    const key = CUSTOM_PRICE_KEY[ci.approxSize as CustomItemSize] ?? 'items.custom.medium'
    // `computeMoveVolume` read the matching volume band; record it in the trace.
    trace.get(CUSTOM_VOLUME_KEY[ci.approxSize as CustomItemSize] ?? 'volume.custom.medium')
    const unitEur = trace.get(key)
    const lineCents = roundHalfUp(qty * unitEur * 100)
    out.itemsCents += lineCents
    out.itemLines.push({ key: `custom:${ci.approxSize}`, qty, unitEur, amountEur: eur(lineCents) })
  }

  return out
}

// ── Public helpers (master §6.2) ───────────────────────────────────────────

/**
 * Movers the job needs (MoveDNA §6.3): the highest of the volume rule
 * (`crew.m3PerMover` per mover), the heaviest single item's `requiredCrew`, and
 * one. Capped at `crew.max`.
 */
export function requiredCrewFor(
  basket: PricingBasket,
  catalog: InventoryItemDef[],
  loadedVolumeM3: number,
  config?: PricingConfig | null,
): number {
  const trace = new RateTrace(config)
  return requiredCrewWith(basketProfile(basket, catalog, trace), loadedVolumeM3, trace).crew
}

function requiredCrewWith(
  profile: BasketProfile,
  loadedVolumeM3: number,
  trace: RateTrace,
): { crew: number; capped: boolean } {
  const perMover = trace.get('crew.m3PerMover')
  const max = Math.max(1, Math.floor(trace.get('crew.max')))
  const byVolume = perMover > 0 ? Math.ceil(nonNegative(loadedVolumeM3) / perMover) : 1
  const raw = Math.max(1, byVolume, profile.maxItemCrew)
  return { crew: Math.min(max, raw), capped: raw > max }
}

/**
 * The vehicle class a tier is quoted with when no mover is selected (master D8):
 * the smallest class that holds the load, never below the tier's minimum class.
 * `fits` is false when not even the largest class holds it.
 */
export function vehicleClassFor(
  tier: ServiceTier,
  loadedVolumeM3: number,
  config?: PricingConfig | null,
): { vehicleType: VehicleClass; fits: boolean } {
  return vehicleClassWith(tier, loadedVolumeM3, new RateTrace(config))
}

function vehicleClassWith(
  tier: ServiceTier,
  loadedVolumeM3: number,
  trace: RateTrace,
): { vehicleType: VehicleClass; fits: boolean } {
  const minRank = Math.min(2, Math.max(0, Math.floor(trace.get(tierKey(tier, 'minVehicleRank')))))
  const load = nonNegative(loadedVolumeM3)
  for (let rank = minRank; rank < VEHICLE_BY_RANK.length; rank++) {
    const cls = VEHICLE_BY_RANK[rank]
    if (load <= trace.get(`capacityM3.${cls}` as PricingKey)) return { vehicleType: cls, fits: true }
  }
  return { vehicleType: 'large_truck', fits: false }
}

/**
 * Hours the crew is billed for (master D9): handling time for the volume,
 * divided among the crew, plus the drive between the addresses, rounded up to
 * the quarter hour, never below the tier's minimum.
 */
export function billableHoursFor(
  tier: ServiceTier,
  loadedVolumeM3: number,
  crew: number,
  durationSeconds: number,
  config?: PricingConfig | null,
): number {
  return billableHoursWith(tier, loadedVolumeM3, crew, durationSeconds, new RateTrace(config))
}

function billableHoursWith(
  tier: ServiceTier,
  loadedVolumeM3: number,
  crew: number,
  durationSeconds: number,
  trace: RateTrace,
): number {
  const minimum = Math.max(0, trace.get(tierKey(tier, 'minimumHours')))
  const handling = (nonNegative(loadedVolumeM3) * trace.get('handling.hoursPerM3')) / Math.max(1, crew)
  const transit = nonNegative(durationSeconds) / 3600
  // Guard the quarter-hour ceiling against float noise (1.0000000002 → 1.25).
  const quarters = Math.ceil(Math.round((handling + transit) * 4 * 1e6) / 1e6)
  return Math.max(minimum, quarters / 4)
}

/**
 * Extra helpers actually billed (crew master D2): the requested count floored
 * to an integer and clamped to 0…`crew.maxExtraHelpers`. The cap is read (and
 * so recorded in `rates`) only when helpers were requested, so a quote without
 * extras carries the same trace it always did.
 */
function extraHelpersFor(requested: unknown, trace: RateTrace): number {
  const wanted = Math.floor(nonNegative(requested))
  if (wanted <= 0) return 0
  const max = Math.max(0, Math.floor(trace.get('crew.maxExtraHelpers')))
  return Math.min(wanted, max)
}

/**
 * The admin "Suggest price" helper (master D6): weight × €/kg + bounding-box
 * volume × €/m³, rounded to the cent. The admin's typed figure is authoritative;
 * this only proposes one.
 */
export function suggestedUnitPriceEur(
  item: { weightKg?: number | null; widthCm?: number | null; heightCm?: number | null; depthCm?: number | null },
  config?: PricingConfig | null,
): number {
  const w = nonNegative(item.widthCm)
  const h = nonNegative(item.heightCm)
  const d = nonNegative(item.depthCm)
  const volumeM3 = (w * h * d) / 1_000_000
  const value =
    nonNegative(item.weightKg) * rate(config, 'items.suggest.perKg') +
    volumeM3 * rate(config, 'items.suggest.perM3')
  return round2(value)
}

// ── Travel to pickup (plan pricing/8) ──────────────────────────────────────

/**
 * The charge for the mover's drive to the pickup address, in cents, and the
 * driving distance it was priced on. Instant moves only. `straightKm` is a
 * straight line; the road factor turns it into a driving distance, the first
 * kilometres are free and the charge is capped. Nothing is read (so nothing
 * enters the rates trace) unless a distance was given.
 */
function approachCharge(
  mode: BookingMode,
  tier: ServiceTier,
  straightKm: unknown,
  trace: RateTrace,
): { approachKm: number; approach: number } {
  const straight = mode === 'instant' ? nonNegative(straightKm) : 0
  if (!(straight > 0)) return { approachKm: 0, approach: 0 }
  const approachKm = straight * Math.max(1, trace.get('approach.roadFactor'))
  const billableKm = Math.max(0, approachKm - Math.max(0, trace.get('approach.freeKm')))
  const ownRate = trace.get('approach.ratePerKm')
  const perKm = ownRate > 0 ? ownRate : trace.get(tierKey(tier, 'distanceRatePerKm'))
  const approach = Math.min(
    roundHalfUp(billableKm * perKm * 100),
    cents(Math.max(0, trace.get('approach.maxCharge'))),
  )
  return { approachKm, approach }
}

/**
 * The same quote for a mover at another distance from the pickup: only the
 * approach line changes, and every total is recomputed from it. Used when an
 * instant request is offered to a mover other than the one it was priced for
 * (plan pricing/8, option B), so each offer carries the price for that mover.
 *
 * The fee rate, VAT rate and minimum charge are the ones the quote was priced
 * with (`breakdown.rates`); the approach rates come from `config`. The result
 * equals `quoteMove` run again with the new `approachKm`.
 *
 * `vehicleType` (the offered mover's class) reprices the vehicle line too when
 * it differs from the quoted class (master D8): a rebroadcast reaching a mover
 * with another vehicle charges that mover's class, not the first mover's (P6
 * pass 2026-11-29). The result then equals `quoteMove` with that class.
 *
 * `crewSize` (the offered mover's crew, driver included) bills the extra
 * helpers that mover brings, like `repriceForCrew` (BACKLOG 27). Omitted, the
 * helpers stay as quoted.
 */
export function repriceApproach(
  breakdown: QuoteBreakdown,
  straightKm: unknown,
  config?: PricingConfig | null,
  vehicleType?: unknown,
  crewSize?: unknown,
): QuoteBreakdown {
  const trace = new RateTrace(config)
  const { approachKm, approach } = approachCharge(breakdown.mode, breakdown.tier, straightKm, trace)
  const used: Record<string, number> = { ...(breakdown.rates ?? {}) }
  const rateOf = (key: PricingKey): number =>
    typeof used[key] === 'number' && Number.isFinite(used[key]) ? used[key] : rate(config, key)

  // A crew size reprices the crew from the full minimum crew, so a short-crew
  // quote (plan crew/3) gets its full labour back first.
  const base = crewSize !== undefined ? withoutShortCrew(breakdown, rateOf) : breakdown
  const lines = { ...base.lines, approach: eur(approach) }
  let profile = { ...base.profile, approachKm: round3(approachKm) }
  const quotedClass = base.profile.vehicleType
  if (isVehicleClass(vehicleType) && vehicleType !== quotedClass) {
    const vehicle = cents(
      trace.maybe(`vehicle.charge.${vehicleType}`) ?? trace.get('vehicle.charge.small_van'),
    )
    lines.vehicle = eur(vehicle)
    profile = { ...profile, vehicleType }
    // The quoted class's charge no longer prices anything.
    delete used[`vehicle.charge.${quotedClass}`]
  }
  if (crewSize !== undefined) {
    profile = crewAdjusted(base, profile, lines, crewSize, rateOf)
  }
  return retotal(base, profile, lines, used, trace, rateOf)
}

/**
 * The same quote billed for a mover's crew (BACKLOG 27, plan crew/2): the extra
 * helpers billed are the ones this mover brings beyond the minimum crew, up to
 * the number the client asked for. Only `lines.extraHelpers` changes; totals are
 * recomputed with the quote's own fee, VAT and minimum, like `repriceApproach`.
 * An unknown crew size bills the helpers as asked. Repricing a quote that was
 * already billed for a smaller crew restores the asked-for helpers for a bigger
 * one (never more than asked).
 */
export function repriceForCrew(
  breakdown: QuoteBreakdown,
  crewSize: unknown,
  config?: PricingConfig | null,
): QuoteBreakdown {
  const trace = new RateTrace(config)
  const used: Record<string, number> = { ...(breakdown.rates ?? {}) }
  const rateOf = (key: PricingKey): number =>
    typeof used[key] === 'number' && Number.isFinite(used[key]) ? used[key] : rate(config, key)
  const full = withoutShortCrew(breakdown, rateOf)
  const lines = { ...full.lines }
  const profile = crewAdjusted(full, { ...full.profile }, lines, crewSize, rateOf)
  return retotal(full, profile, lines, used, trace, rateOf)
}

/**
 * Does a mover's crew meet the minimum crew of a job (the hard gate, BACKLOG 27)?
 * An unknown crew size or minimum passes, like the capacity gate passes an
 * unmeasured load: a profile written before the column existed is not silently
 * excluded.
 */
export function crewMeetsMinimum(crewSize: unknown, minimumCrew: unknown): boolean {
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize)) return true
  if (typeof minimumCrew !== 'number' || !Number.isFinite(minimumCrew)) return true
  return crewSize >= minimumCrew
}

/**
 * Extra helpers billed for a mover (owner's decision on BACKLOG 27): the
 * helpers they bring beyond the minimum crew, up to the number asked for. An
 * unknown crew size bills the helpers as asked.
 */
export function billedExtraHelpers(minimumCrew: unknown, requested: unknown, crewSize: unknown): number {
  const asked = Math.floor(nonNegative(requested))
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize)) return asked
  const spare = Math.floor(crewSize) - Math.floor(nonNegative(minimumCrew))
  return Math.min(asked, Math.max(0, spare))
}

// ── Short-crew fallback (plan crew/3) ─────────────────────────────────────

/** A short-crew price and how it was made (plan crew/3). */
export interface ShortCrewQuote {
  /** The quote billed for `crew`; carries `shortCrew` when `crew` is below the minimum. */
  quote: QuoteBreakdown
  crew: number
  /** The move's minimum crew (`profile.crew`). */
  minimumCrew: number
  /** The safety floor: max(1, what the items need). Nobody goes below it. */
  floorCrew: number
  /** Tier helpers missing: `minimumCrew - crew`, 0 at or above the minimum. */
  missing: number
  /** The workload premium in the quote's currency; 0 at or above the minimum. */
  premium: number
}

/**
 * The safety floor of a job (plan crew/3): what the items and the load need,
 * never below one. A crew below it cannot do the move, whatever the price.
 */
export function shortCrewFloor(breakdown: QuoteBreakdown): number {
  const req = Math.floor(nonNegative(breakdown.profile.requiredCrew))
  return Math.min(Math.max(1, req), Math.max(1, Math.floor(nonNegative(breakdown.profile.crew))))
}

/**
 * The quote billed for a crew of `crewSize` people (driver included), down to
 * the floor (plan crew/3). At or above the minimum crew this is
 * `repriceForCrew`. Below it, the labour line is the labour of the crew that
 * comes (same rate, same billable hours) and a workload premium of
 * `crew.workloadPremiumShare` × one helper's labour × the missing helpers is
 * added for them; extra helpers are not billed (they are not there). Totals are
 * recomputed with the quote's own fee, VAT and minimum. With a share of at
 * most 1 the total never exceeds the full-crew price. `null` below the floor or
 * for an unknown crew size.
 */
export function repriceShortCrew(
  breakdown: QuoteBreakdown,
  crewSize: unknown,
  config?: PricingConfig | null,
): ShortCrewQuote | null {
  if (typeof crewSize !== 'number' || !Number.isFinite(crewSize)) return null
  const crew = Math.floor(crewSize)
  const minimumCrew = breakdown.profile.crew
  const floorCrew = shortCrewFloor(breakdown)
  if (crew < floorCrew) return null
  const full = repriceForCrew(breakdown, crew, config)
  if (crew >= minimumCrew) return { quote: full, crew, minimumCrew, floorCrew, missing: 0, premium: 0 }

  const trace = new RateTrace(config)
  const used: Record<string, number> = { ...(full.rates ?? {}) }
  const rateOf = (key: PricingKey): number =>
    typeof used[key] === 'number' && Number.isFinite(used[key]) ? used[key] : rate(config, key)
  const laborRate = rateOf(tierKey(full.tier, 'laborRatePerHour'))
  const hours = full.profile.billableHours
  const missing = minimumCrew - crew
  const helperLabour = roundHalfUp(laborRate * hours * 100)
  const share = Math.min(1, Math.max(0, trace.get('crew.workloadPremiumShare')))
  const premium = roundHalfUp(share * helperLabour * missing)
  const lines: QuoteLines = {
    ...full.lines,
    labor: eur(roundHalfUp(crew * laborRate * hours * 100)),
    workloadPremium: eur(premium),
  }
  const profile: QuoteProfile = { ...full.profile, totalCrew: crew }
  const quote: QuoteBreakdown = {
    ...retotal(full, profile, lines, used, trace, rateOf),
    shortCrew: { minimumCrew, crew, premium: eur(premium) },
  }
  return { quote, crew, minimumCrew, floorCrew, missing, premium: eur(premium) }
}

/**
 * Quote a job for a crew of `crewSize` people (plan crew/3): `quoteMove`, then
 * `repriceShortCrew`. The input's `approachKm` and `vehicleType` price the
 * mover's travel and vehicle as usual. `null` below the floor.
 */
export function shortCrewQuote(
  input: QuoteInput,
  crewSize: unknown,
  config?: PricingConfig | null,
): ShortCrewQuote | null {
  return repriceShortCrew(quoteMove(input, config), crewSize, config)
}

/** The same quote with the full minimum crew's labour back and no premium. */
function withoutShortCrew(breakdown: QuoteBreakdown, rateOf: (key: PricingKey) => number): QuoteBreakdown {
  if (!breakdown.shortCrew && breakdown.lines.workloadPremium === undefined) return breakdown
  const out: QuoteBreakdown = { ...breakdown }
  delete out.shortCrew
  const lines: QuoteLines = { ...breakdown.lines }
  delete lines.workloadPremium
  const laborRate = rateOf(tierKey(breakdown.tier, 'laborRatePerHour'))
  lines.labor = eur(roundHalfUp(breakdown.profile.crew * laborRate * breakdown.profile.billableHours * 100))
  out.lines = lines
  out.profile = { ...breakdown.profile, totalCrew: breakdown.profile.crew + breakdown.profile.extraHelpers }
  return out
}

function crewAdjusted(
  breakdown: QuoteBreakdown,
  profile: QuoteProfile,
  lines: QuoteLines,
  crewSize: unknown,
  rateOf: (key: PricingKey) => number,
): QuoteProfile {
  const asked =
    typeof breakdown.profile.extraHelpersRequested === 'number'
      ? breakdown.profile.extraHelpersRequested
      : breakdown.profile.extraHelpers
  const billed = billedExtraHelpers(breakdown.profile.crew, asked, crewSize)
  if (billed === breakdown.profile.extraHelpers && asked === breakdown.profile.extraHelpers) return profile
  const laborRate = rateOf(tierKey(breakdown.tier, 'laborRatePerHour'))
  lines.extraHelpers = eur(roundHalfUp(billed * laborRate * breakdown.profile.billableHours * 100))
  const next: QuoteProfile = { ...profile, extraHelpers: billed, totalCrew: breakdown.profile.crew + billed }
  if (billed < asked) next.extraHelpersRequested = asked
  else delete next.extraHelpersRequested
  return next
}

function retotal(
  breakdown: QuoteBreakdown,
  profile: QuoteProfile,
  lines: QuoteLines,
  used: Record<string, number>,
  trace: RateTrace,
  rateOf: (key: PricingKey) => number,
): QuoteBreakdown {
  const operationalSubtotal = Object.values(lines).reduce((sum, v) => sum + cents(v), 0)
  const adjustedSubtotal = roundHalfUp(operationalSubtotal * breakdown.modeMultiplier)
  const platformFee =
    roundHalfUp(adjustedSubtotal * rateOf('platformFee.rate')) + cents(rateOf('platformFee.fixed'))
  // The discount comes out of the platform fee only (referrals master F1): it
  // is capped at the fee and taken after the floor, so `net + discount −
  // platformFee` (what the mover earns) is the same with or without it.
  // What was asked for is kept when the fee capped it, so a re-price that
  // raises the fee gives the rest of the credit back to the client.
  const discountAsked = cents(nonNegative(breakdown.discountRequested ?? breakdown.discount))
  const discount = Math.min(discountAsked, platformFee)
  const netRaw = adjustedSubtotal + platformFee
  const floored = Math.max(cents(rateOf('pricing.minimumCharge')), netRaw)
  const net = floored - discount
  const vat = roundHalfUp(net * breakdown.vatRate)

  const { discountRequested: _asked, ...rest } = breakdown
  return {
    ...rest,
    ...(discountAsked > discount ? { discountRequested: eur(discountAsked) } : {}),
    profile,
    lines,
    operationalSubtotal: eur(operationalSubtotal),
    modeAdjustment: eur(adjustedSubtotal - operationalSubtotal),
    adjustedSubtotal: eur(adjustedSubtotal),
    platformFee: eur(platformFee),
    discount: eur(discount),
    minimumApplied: floored > netRaw,
    net: eur(net),
    vat: eur(vat),
    total: eur(net + vat),
    rates: sortedRecord({ ...used, ...trace.used }),
  }
}

// ── The quote ──────────────────────────────────────────────────────────────

export function quoteMove(input: QuoteInput, config?: PricingConfig | null): QuoteBreakdown {
  const trace = new RateTrace(config)
  const tier: ServiceTier = isServiceTier(input.tier) ? input.tier : 'light'
  const mode: BookingMode = input.mode === 'instant' ? 'instant' : 'scheduled'
  const distanceKm = nonNegative(input.distanceKm)
  const durationSeconds = nonNegative(input.durationSeconds)
  const basket: PricingBasket = {
    counts: input.basket?.counts ?? {},
    customItems: input.basket?.customItems ?? [],
  }
  const catalog = input.catalog ?? []

  // 1. Item profile.
  const volume = computeMoveVolume(
    basket.counts,
    basket.customItems.map((ci) => ({
      quantity: ci.quantity,
      approxSize: (ci.approxSize ?? null) as CustomItemSize | null,
    })),
    catalog,
    config,
  )
  trace.get('volume.packingFactor') // read by computeMoveVolume; recorded for the trace
  const profile = basketProfile(basket, catalog, trace)
  const req = requiredCrewWith(profile, volume.loadedVolumeM3, trace)
  const tierCrew = Math.max(1, Math.floor(trace.get(tierKey(tier, 'crew'))))
  const crew = Math.max(tierCrew, req.crew)

  // 2. Vehicle class: the selected mover's, else the smallest that fits.
  let vehicleType: VehicleClass
  let exceedsLargestVehicle = false
  if (isVehicleClass(input.vehicleType)) {
    vehicleType = input.vehicleType
  } else {
    const resolved = vehicleClassWith(tier, volume.loadedVolumeM3, trace)
    vehicleType = resolved.vehicleType
    exceedsLargestVehicle = !resolved.fits
  }

  // 3. Hours.
  const hours = billableHoursWith(tier, volume.loadedVolumeM3, crew, durationSeconds, trace)

  // 4. Component lines, in cents.
  const base = cents(trace.get(tierKey(tier, 'basePrice')))
  const distance = roundHalfUp(distanceKm * trace.get(tierKey(tier, 'distanceRatePerKm')) * 100)
  const vehicle = cents(
    trace.maybe(`vehicle.charge.${vehicleType}`) ?? trace.get('vehicle.charge.small_van'),
  )
  const laborRate = trace.get(tierKey(tier, 'laborRatePerHour'))
  const labor = roundHalfUp(crew * laborRate * hours * 100)
  const extraHelpersCount = extraHelpersFor(input.extraHelpers, trace)
  const extraHelpers = roundHalfUp(extraHelpersCount * laborRate * hours * 100)
  const items = profile.itemsCents

  const packingLevel = input.packingLevel ?? 'none'
  const packing =
    cents(trace.get(tierKey(tier, 'packingAllowance'))) +
    cents(trace.maybe(`packing.${packingLevel}`) ?? 0)

  const floorsNoLift = Math.floor(nonNegative(input.floorsNoLift))
  // No Halteverbot fee: arranging a no-parking zone was a service of the
  // platform and is retired like the other additional services (plan
  // pickltmobile device-pass/1 T1). `haltverbotCount` is accepted and ignored.
  const handling =
    cents(trace.get(tierKey(tier, 'handlingAllowance'))) +
    floorsNoLift * cents(trace.get('access.floorSurchargeNoElevator'))

  // Travel to pickup (plan pricing/8): the mover's drive to the pickup address.
  const { approachKm, approach } = approachCharge(mode, tier, input.approachKm, trace)

  const serviceLines: QuoteLine[] = []
  let services = 0
  for (const id of stripRetiredServices(uniqueSorted(input.services))) {
    // An unknown service id costs nothing rather than failing the quote; it is
    // still listed so the breakdown shows what was selected.
    const unitEur = trace.maybe(`service.${id}`) ?? 0
    const c = cents(unitEur)
    services += c
    serviceLines.push({ key: id, amountEur: eur(c) })
  }

  // Storage is retired with the other additional services (plan
  // `legal/6.web-cleanup` W1): it is never priced, whatever the input carries.
  const storage = 0

  // 5. Totals.
  const operationalSubtotal =
    base + distance + vehicle + labor + extraHelpers + items + packing + handling + approach + services + storage
  const modeMultiplier = mode === 'instant' ? trace.get(tierKey(tier, 'instantMultiplier')) : 1
  const adjustedSubtotal = roundHalfUp(operationalSubtotal * modeMultiplier)
  const modeAdjustment = adjustedSubtotal - operationalSubtotal

  const platformFee =
    roundHalfUp(adjustedSubtotal * trace.get('platformFee.rate')) + cents(trace.get('platformFee.fixed'))
  // The discount (a client credit, referrals plan 5) comes out of the platform
  // fee only: capped at the fee and taken after the minimum charge, so the
  // mover's `net + discount − platformFee` never moves because of it. VAT is
  // charged on the discounted net.
  const discountAsked = cents(nonNegative(input.discountEur))
  const discount = Math.min(discountAsked, platformFee)
  const netRaw = adjustedSubtotal + platformFee
  const minimum = cents(trace.get('pricing.minimumCharge'))
  const floored = Math.max(minimum, netRaw)
  const net = floored - discount
  const minimumApplied = floored > netRaw
  const vatRate = trace.get('tax.vatRate')
  const vat = roundHalfUp(net * vatRate)
  const total = net + vat

  // 6. Reconcile (master D4). Integer arithmetic makes these exact; the checks
  // exist so a future edit that breaks the invariant fails loudly.
  const lineSum = base + distance + vehicle + labor + extraHelpers + items + packing + handling + approach + services + storage
  if (lineSum !== operationalSubtotal) throw new PricingReconcileError('lines ≠ operational subtotal')
  if (operationalSubtotal + modeAdjustment !== adjustedSubtotal) throw new PricingReconcileError('mode adjustment')
  if (Math.max(minimum, adjustedSubtotal + platformFee) - discount !== net || discount > platformFee) throw new PricingReconcileError('net')
  if (net + vat !== total) throw new PricingReconcileError('vat')
  if (![base, distance, vehicle, labor, extraHelpers, items, packing, handling, approach, services, storage, total].every(Number.isInteger)) {
    throw new PricingReconcileError('non-integer cents')
  }

  const countryCode =
    typeof input.countryCode === 'string' && /^[A-Za-z]{2}$/.test(input.countryCode.trim())
      ? input.countryCode.trim().toUpperCase()
      : null

  return {
    version: 'v3',
    currency: normalizeCurrency(input.currency),
    ...(countryCode ? { countryCode } : {}),
    tier,
    mode,
    profile: {
      itemCount: profile.itemCount,
      loadedVolumeM3: volume.loadedVolumeM3,
      rawVolumeM3: volume.rawVolumeM3,
      weightKg: round3(profile.weightKg),
      requiredCrew: req.crew,
      crew,
      extraHelpers: extraHelpersCount,
      totalCrew: crew + extraHelpersCount,
      approachKm: round3(approachKm),
      vehicleType,
      billableHours: hours,
      distanceKm: round3(distanceKm),
      durationHours: round3(durationSeconds / 3600),
    },
    lines: {
      base: eur(base),
      distance: eur(distance),
      vehicle: eur(vehicle),
      labor: eur(labor),
      extraHelpers: eur(extraHelpers),
      items: eur(items),
      packing: eur(packing),
      handling: eur(handling),
      approach: eur(approach),
      services: eur(services),
      storage: eur(storage),
    },
    operationalSubtotal: eur(operationalSubtotal),
    modeMultiplier,
    modeAdjustment: eur(modeAdjustment),
    adjustedSubtotal: eur(adjustedSubtotal),
    platformFee: eur(platformFee),
    discount: eur(discount),
    ...(discountAsked > discount ? { discountRequested: eur(discountAsked) } : {}),
    minimumApplied,
    net: eur(net),
    vatRate,
    vat: eur(vat),
    total: eur(total),
    serviceLines,
    itemLines: profile.itemLines,
    rates: sortedRecord(trace.used),
    assumptions: {
      unpricedItemIds: profile.unpricedItemIds,
      unknownItemIds: profile.unknownItemIds,
      estimated: true,
    },
    flags: { exceedsLargestVehicle, crewCapped: req.capped },
  }
}

/**
 * Quote a job for one specific mover (the instant mover list). The mover's
 * vehicle class sets the vehicle line. The mover's crew size decides
 * eligibility (at least the minimum crew) and how many of the asked-for extra
 * helpers are billed (BACKLOG 27); it never raises the price.
 */
export function quoteForMover(
  input: Omit<QuoteInput, 'vehicleType'>,
  mover: { vehicleType: string | null | undefined; crewSize: number | null | undefined; distanceKm?: number | null },
  config?: PricingConfig | null,
): { quote: QuoteBreakdown; eligible: boolean; reason: 'ok' | 'crew' } {
  const quote = quoteMove(
    { ...input, vehicleType: mover.vehicleType ?? null, approachKm: mover.distanceKm ?? input.approachKm },
    config,
  )
  // The minimum crew (tier crew or what the items need, `profile.crew`) is a
  // hard gate; extra helpers are billed only as far as this mover brings them
  // (BACKLOG 27, plan crew/2).
  const eligible = crewMeetsMinimum(mover.crewSize, quote.profile.crew)
  const billed =
    eligible && billedExtraHelpers(quote.profile.crew, quote.profile.extraHelpers, mover.crewSize) < quote.profile.extraHelpers
      ? repriceForCrew(quote, mover.crewSize, config)
      : quote
  return { quote: billed, eligible, reason: eligible ? 'ok' : 'crew' }
}

// ── Persistence helpers ────────────────────────────────────────────────────

/** JSON with stable key order, for `moves.priceBreakdown`. */
export function serializeBreakdown(b: QuoteBreakdown): string {
  return JSON.stringify(sortDeep(b))
}

/**
 * Tolerant reader for `moves.priceBreakdown`: a string from the wire or an
 * already-parsed object. Anything that is not a v3 breakdown yields `null`, so
 * a move written before this engine existed renders its plain total instead of
 * crashing a detail screen.
 */
export function parseBreakdown(raw: unknown): QuoteBreakdown | null {
  let value: unknown = raw
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    try {
      value = JSON.parse(trimmed)
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const b = value as Partial<QuoteBreakdown>
  if (b.version !== 'v3' || !isCurrencyCode(b.currency)) return null
  if (!isServiceTier(b.tier) || (b.mode !== 'instant' && b.mode !== 'scheduled')) return null
  if (!b.lines || typeof b.lines !== 'object' || !b.profile || typeof b.profile !== 'object') return null
  if (typeof b.total !== 'number' || !Number.isFinite(b.total)) return null
  // Quotes stored before extra helpers existed (crew master D2) carry none of
  // the three fields; read them as "no extras".
  const lines = b.lines as Partial<QuoteLines>
  const profile = b.profile as Partial<QuoteProfile>
  const extraHelpers = typeof profile.extraHelpers === 'number' ? profile.extraHelpers : 0
  const parsed = {
    ...b,
    lines: {
      ...lines,
      extraHelpers: typeof lines.extraHelpers === 'number' ? lines.extraHelpers : 0,
      approach: typeof lines.approach === 'number' ? lines.approach : 0,
    },
    profile: {
      ...profile,
      extraHelpers,
      approachKm: typeof profile.approachKm === 'number' ? profile.approachKm : 0,
      totalCrew:
        typeof profile.totalCrew === 'number'
          ? profile.totalCrew
          : (typeof profile.crew === 'number' ? profile.crew : 0) + extraHelpers,
      ...(typeof profile.extraHelpersRequested === 'number'
        ? { extraHelpersRequested: profile.extraHelpersRequested }
        : {}),
    },
    serviceLines: Array.isArray(b.serviceLines) ? b.serviceLines : [],
    itemLines: Array.isArray(b.itemLines) ? b.itemLines : [],
    rates: b.rates && typeof b.rates === 'object' ? b.rates : {},
    assumptions: {
      unpricedItemIds: b.assumptions?.unpricedItemIds ?? [],
      unknownItemIds: b.assumptions?.unknownItemIds ?? [],
      estimated: true,
    },
    flags: {
      exceedsLargestVehicle: !!b.flags?.exceedsLargestVehicle,
      crewCapped: !!b.flags?.crewCapped,
    },
  } as QuoteBreakdown
  // A short-crew quote (plan crew/3) keeps its record; anything malformed is dropped.
  const shortCrew = shortCrewOf(b.shortCrew)
  if (shortCrew) parsed.shortCrew = shortCrew
  else delete parsed.shortCrew
  return parsed
}

/** A stored `shortCrew` record when it is well formed, else `null`. */
function shortCrewOf(raw: unknown): ShortCrewInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<ShortCrewInfo>
  if (![r.minimumCrew, r.crew, r.premium].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  return { minimumCrew: r.minimumCrew as number, crew: r.crew as number, premium: r.premium as number }
}

// ── Retired services ───────────────────────────────────────────────────────

/**
 * Services that are no longer offered: waste disposal (plan `legal/1.scope-lock`
 * S1) and every other additional service (plan `legal/6.web-cleanup` W1). The
 * platform arranges transport only. A retired id is dropped from every new quote
 * and every new write; a move booked before the change keeps the line and the
 * price it was booked with.
 */
export const RETIRED_SERVICES: readonly string[] = [
  'disposal_entsorgung',
  'furniture_disassembly',
  'furniture_assembly',
  'tv_mount_remove',
  'appliance_disconnect',
  'appliance_connect',
  'moveout_cleaning',
  'temporary_storage',
]

export function stripRetiredServices(ids: readonly string[] | null | undefined): string[] {
  return (ids ?? []).filter((id) => typeof id === 'string' && !RETIRED_SERVICES.includes(id.trim()))
}

// ── Small utilities ────────────────────────────────────────────────────────

function uniqueSorted(ids: readonly string[] | null | undefined): string[] {
  const out = new Set<string>()
  for (const id of ids ?? []) if (typeof id === 'string' && id.trim()) out.add(id.trim())
  return [...out].sort()
}

function sortedRecord(r: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const k of Object.keys(r).sort()) out[k] = r[k]
  return out
}

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = sortDeep((v as Record<string, unknown>)[k])
    }
    return out
  }
  return v
}
