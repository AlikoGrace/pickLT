/**
 * Confirm-price guard (plan `pickltmobile/.agent/plans/device-pass/4.confirm-price-guard.md`).
 *
 * The booking page sends the total it showed as `confirmedTotal`. The route
 * that sets the price (`create-instant` with the chosen mover's offer,
 * `create-scheduled` with the move's quote) books nothing when its total is
 * higher by more than a cent, and answers 409
 * `{ ok: false, code: 'priceChanged', total, previousTotal, currency, breakdown }`.
 * Same rule as the Appwrite functions (`savedraftmove`, `createpriorityrequest`)
 * and the client app's `lib/price-guard.ts`.
 */

import type { QuoteBreakdown } from '@/lib/pricingEngine'

/** One cent of rounding is not a change of price. */
export const PRICE_CHANGE_TOLERANCE = 0.01

/** The total the client confirmed, or null when it sent none it could mean (older pages). */
export function confirmedTotalOf(body: unknown): number | null {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).confirmedTotal : undefined
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** True when `total` is above `confirmed` by more than the tolerance (whole cents). */
export function priceRose(total: number | null | undefined, confirmed: number | null | undefined): boolean {
  if (typeof confirmed !== 'number' || !Number.isFinite(confirmed)) return false
  if (typeof total !== 'number' || !Number.isFinite(total)) return false
  return Math.round((total - confirmed) * 100) > Math.round(PRICE_CHANGE_TOLERANCE * 100)
}

export interface PriceChange {
  total: number
  previousTotal: number
  currency: string | null
  breakdown: QuoteBreakdown | null
}

/** The route's `priceChanged` answer. */
export function priceChangedBody(breakdown: QuoteBreakdown, confirmed: number) {
  return {
    ok: false as const,
    code: 'priceChanged' as const,
    fnCode: 'booking.priceChanged',
    total: breakdown.total,
    previousTotal: confirmed,
    currency: breakdown.currency ?? null,
    breakdown,
  }
}

/** HTTP status of the `priceChanged` answer. */
export const PRICE_CHANGED_STATUS = 409

/** A `priceChanged` answer read back on the page, or null for any other body. */
export function priceChangeFromBody(body: unknown): PriceChange | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  if (b.code !== 'priceChanged') return null
  if (typeof b.total !== 'number' || !Number.isFinite(b.total)) return null
  if (typeof b.previousTotal !== 'number' || !Number.isFinite(b.previousTotal)) return null
  const breakdown =
    b.breakdown && typeof b.breakdown === 'object' && typeof (b.breakdown as { total?: unknown }).total === 'number'
      ? (b.breakdown as QuoteBreakdown)
      : null
  return {
    total: b.total,
    previousTotal: b.previousTotal,
    currency: typeof b.currency === 'string' && b.currency ? b.currency : breakdown?.currency ?? null,
    breakdown,
  }
}

/**
 * The server's figure kept after a declined change. It replaces the page's
 * own quote only while that quote is the one it was compared with
 * (`baseTotal`): a changed booking is quoted afresh.
 */
export interface ServerPriceOverride {
  baseTotal: number
  total: number
  breakdown: QuoteBreakdown | null
}

export function overrideApplies(localTotal: number | null | undefined, override: ServerPriceOverride | null | undefined): boolean {
  if (!override || typeof localTotal !== 'number' || !Number.isFinite(localTotal)) return false
  return Math.round(override.baseTotal * 100) === Math.round(localTotal * 100)
}

/**
 * Post a booking, asking the client whenever the server answers that the
 * price rose: `ask` resolves true to book at the new total (the request is
 * sent again with it as `confirmedTotal`), false to stop. Returns the last
 * response, or `{ declined }` when the client said no.
 */
export async function postWithPriceGuard(
  send: (confirmedTotal: number | null) => Promise<Response>,
  confirmedTotal: number | null,
  ask: (change: PriceChange) => Promise<boolean>,
): Promise<{ res: Response; declined: null } | { res: null; declined: PriceChange }> {
  let confirmed = confirmedTotal
  // A second rise while the client was deciding is asked about again.
  for (;;) {
    const res = await send(confirmed)
    if (res.status !== PRICE_CHANGED_STATUS) return { res, declined: null }
    const body = await res.clone().json().catch(() => null)
    const change = priceChangeFromBody(body)
    if (!change) return { res, declined: null }
    if (!(await ask(change))) return { res: null, declined: change }
    confirmed = change.total
  }
}
