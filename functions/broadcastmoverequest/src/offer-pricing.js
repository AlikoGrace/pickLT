/**
 * The price of an instant move for one particular mover (plan
 * `.agent/plans/pricing/8.approach-distance.md`).
 *
 * The move is priced once without a mover. Each offer then adds the mover's
 * own drive to the pickup address, so a mover sees earnings for their distance
 * and the client is never charged for someone else's.
 *
 * Byte-identical in every function that carries it (`SHARED_FILES`); needs
 * `pricing-engine.js` beside it.
 */

import { GLOBAL_PRICING_SCOPE, crewMeetsMinimum, parseBreakdown, rate, repriceApproach, repriceForCrew, repriceShortCrew, serializeBreakdown, shortCrewFloor, toPricingConfig } from './pricing-engine.js';

const EARTH_RADIUS_KM = 6371;

export function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function coord(v) {
  // `null` and '' are "no position", not the equator.
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Straight-line metres from the mover's stored position to the pickup, or `null` when either is unknown. */
export function approachMetres(move, mover) {
  const a = [coord(move?.pickupLatitude), coord(move?.pickupLongitude), coord(mover?.currentLatitude), coord(mover?.currentLongitude)];
  if (a.some((v) => v === null)) return null;
  if (a[2] === 0 && a[3] === 0) return null;
  return Math.round(haversineKm(a[0], a[1], a[2], a[3]) * 1000);
}

/**
 * The offer for this mover: the move's stored quote with the approach line for
 * the mover's distance, the vehicle line for the mover's own class (a
 * rebroadcast can reach a mover with another vehicle than the one the move was
 * priced for; P6 pass 2026-11-29) and the extra helpers billed for the mover's
 * crew (BACKLOG 27, plan crew/2). `null` when the move has no v3 quote, is
 * not an instant move, or a position is missing; the caller then falls back to
 * `priceForMoverCrew`.
 */
export function priceOfferForMover({ move, mover, config, approachM }) {
  if (!move || move.moveCategory !== 'instant') return null;
  const stored = parseBreakdown(move.priceBreakdown);
  if (!stored || stored.mode !== 'instant') return null;
  const metres = typeof approachM === 'number' && Number.isFinite(approachM) ? Math.max(0, Math.round(approachM)) : approachMetres(move, mover);
  if (metres === null) return null;
  const breakdown = repriceApproach(stored, metres / 1000, config, mover?.vehicleType, crewSizeOf(mover));
  return {
    breakdown,
    approachM: metres,
    total: breakdown.total,
    // What the mover earns: the total less VAT and less the platform fee.
    payout: Math.round((breakdown.net + (breakdown.discount || 0) - breakdown.platformFee) * 100) / 100,
  };
}

/** The mover's crew size (driver included), or `null` when unknown. */
function crewSizeOf(mover) {
  const n = mover?.crewSize;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/**
 * The move's stored price billed for this mover's crew only (BACKLOG 27, plan
 * crew/2): the extra helpers the mover brings beyond the minimum crew, up to
 * the number asked for. Any move category. `null` when the move has no v3
 * quote or the price does not change for this crew (it never rises above the
 * asked-for quote). Same shape as `priceOfferForMover`; `approachM` is the
 * move's stored one.
 */
export function priceForMoverCrew({ move, mover, config }) {
  const stored = parseBreakdown(move?.priceBreakdown);
  if (!stored) return null;
  const crewSize = crewSizeOf(mover);
  if (crewSize === null) return null;
  const breakdown = repriceForCrew(stored, crewSize, config);
  if (breakdown.total === stored.total && breakdown.profile.extraHelpers === stored.profile.extraHelpers) return null;
  return {
    breakdown,
    approachM: typeof move.approachM === 'number' && Number.isFinite(move.approachM) ? move.approachM : null,
    total: breakdown.total,
    payout: Math.round((breakdown.net + (breakdown.discount || 0) - breakdown.platformFee) * 100) / 100,
  };
}

/**
 * The minimum crew of a move (driver included): the stored quote's charged
 * crew, max(tier crew, what the items need). `null` when the move has no v3
 * quote; the caller then gates on what it can compute, or not at all.
 */
export function minimumCrewOfMove(move) {
  const stored = parseBreakdown(move?.priceBreakdown);
  const crew = stored?.profile?.crew;
  return typeof crew === 'number' && Number.isFinite(crew) && crew >= 1 ? crew : null;
}

/** The hard crew gate (BACKLOG 27): an unknown crew or minimum passes. */
export function moverMeetsMinimumCrew(move, mover) {
  return crewMeetsMinimum(crewSizeOf(mover), minimumCrewOfMove(move));
}

// ── Short-crew fallback (plan crew/3) ───────────────────────────────────────

/**
 * The safety floor of a move (driver included): what the items and the load
 * need, never below one. `null` without a v3 quote.
 */
export function floorCrewOfMove(move) {
  const stored = parseBreakdown(move?.priceBreakdown);
  return stored ? shortCrewFloor(stored) : null;
}

/** The client's consent to a smaller crew: on unless they switched it off (`allowSmallerCrew`, default true). */
export function smallerCrewAllowed(move) {
  return move?.allowSmallerCrew !== false;
}

/**
 * Wall-clock start of a scheduled move in the platform zone, or `null`
 * (mirror of the `scheduledStartMs` the conflict checks use).
 */
export function scheduledStartMsOf(move, tz) {
  if (!move?.moveDate) return null;
  const base = new Date(move.moveDate);
  if (isNaN(base.getTime())) return null;
  const m = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*$/i.exec(move.arrivalWindow || '');
  if (!m) return base.getTime();
  let h = parseInt(m[1], 10);
  const mins = parseInt(m[2], 10);
  if (mins > 59) return base.getTime();
  const period = (m[3] || '').toUpperCase();
  if (period) {
    if (h < 1 || h > 12) return base.getTime();
    if (period === 'PM' && h !== 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
  } else if (h > 23) return base.getTime();
  const isMidnight = base.getUTCHours() === 0 && base.getUTCMinutes() === 0 && base.getUTCSeconds() === 0;
  if (!isMidnight) return base.getTime();
  const zone = tz || 'Europe/Berlin';
  const wallAsUtc = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), 0, h * 60 + mins);
  const offset = (t) => {
    // 'en-US' is a fixed parsing anchor for `formatToParts`, never shown.
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = {};
    for (const p of dtf.formatToParts(new Date(t))) if (p.type !== 'literal') parts[p.type] = +p.value;
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second) - t;
  };
  const guess = wallAsUtc - offset(wallAsUtc);
  return wallAsUtc - offset(guess);
}

/**
 * Whether crews below the minimum crew may take this move now (plan crew/3).
 * Never when the client switched it off. Instant: once the full-crew search
 * has ended (`moves.shortCrewActiveAt`, written by broadcastmoverequest or by
 * the client pinning a smaller crew). Scheduled: from
 * `crew.shortCrewScheduledLeadHours` before the start.
 */
export function shortCrewFallbackActive(move, { nowMs = Date.now(), config, tz } = {}) {
  if (!move || !smallerCrewAllowed(move)) return false;
  if (move.moveCategory === 'instant') return typeof move.shortCrewActiveAt === 'string' && move.shortCrewActiveAt !== '';
  if (move.moveCategory !== 'scheduled') return false;
  const start = scheduledStartMsOf(move, tz);
  if (start === null) return false;
  const leadHours = Math.max(0, rate(config, 'crew.shortCrewScheduledLeadHours'));
  return nowMs >= start - leadHours * 3600 * 1000;
}

/**
 * How a mover's crew fits a move: `'full'` (at least the minimum crew, or the
 * crew or the minimum is unknown), `'short'` (below the minimum, at or above
 * the floor, and the fallback is active) or `null` (cannot take it).
 */
export function crewFitOf(move, mover, fallbackActive) {
  if (moverMeetsMinimumCrew(move, mover)) return 'full';
  const crew = crewSizeOf(mover);
  const floor = floorCrewOfMove(move);
  if (fallbackActive && crew !== null && floor !== null && crew >= floor) return 'short';
  return null;
}

/**
 * The short-crew price of the move for this mover (plan crew/3): the stored
 * quote (with this mover's approach and vehicle for an instant move) billed
 * for the mover's crew with the workload premium. Same shape as
 * `priceOfferForMover`; `null` when the crew is unknown, at or above the
 * minimum, or below the floor.
 */
export function priceShortCrewForMover({ move, mover, config, approachM }) {
  const stored = parseBreakdown(move?.priceBreakdown);
  const crew = crewSizeOf(mover);
  if (!stored || crew === null || crew >= stored.profile.crew) return null;
  let base = stored;
  let metres = typeof move.approachM === 'number' && Number.isFinite(move.approachM) ? move.approachM : null;
  if (move.moveCategory === 'instant' && stored.mode === 'instant') {
    const m = typeof approachM === 'number' && Number.isFinite(approachM) ? Math.max(0, Math.round(approachM)) : approachMetres(move, mover);
    if (m !== null) {
      base = repriceApproach(stored, m / 1000, config, mover?.vehicleType, crew);
      metres = m;
    }
  }
  const short = repriceShortCrew(base, crew, config);
  if (!short) return null;
  return {
    breakdown: short.quote,
    approachM: metres,
    total: short.quote.total,
    payout: Math.round((short.quote.net + (short.quote.discount || 0) - short.quote.platformFee) * 100) / 100,
    shortCrew: { minimumCrew: short.minimumCrew, crew: short.crew, premium: short.premium },
  };
}

/**
 * The price of the move for this mover, whichever way their crew fits:
 * `priceShortCrewForMover` for a short crew, else the crew/2 offer (approach
 * when known, else the crew alone). `null` when nothing changes or no quote.
 */
export function priceForMover({ move, mover, config, approachM, fit }) {
  if (fit === 'short') return priceShortCrewForMover({ move, mover, config, approachM });
  return priceOfferForMover({ move, mover, config, approachM }) ?? priceForMoverCrew({ move, mover, config });
}

/**
 * The move's price for this mover coming with a crew of `crew` people (plan
 * crew/3, crew negotiation): the mover's offer as if their crew were `crew`.
 * At or above the minimum crew it is the crew/2 price (extra helpers billed as
 * far as that crew brings them), below it the short-crew price; never below the
 * floor (`null`). Always returns an offer when the move has a v3 quote.
 */
export function priceForCrewSize({ move, mover, crew, config, approachM }) {
  const stored = parseBreakdown(move?.priceBreakdown);
  if (!stored || typeof crew !== 'number' || !Number.isFinite(crew)) return null;
  const size = Math.floor(crew);
  if (size < shortCrewFloor(stored)) return null;
  const asCrew = { ...(mover || {}), crewSize: size };
  if (size < stored.profile.crew) return priceShortCrewForMover({ move, mover: asCrew, config, approachM });
  const offer = priceOfferForMover({ move, mover: asCrew, config, approachM });
  if (offer) return offer;
  const breakdown = repriceForCrew(stored, size, config);
  return {
    breakdown,
    approachM: typeof move.approachM === 'number' && Number.isFinite(move.approachM) ? move.approachM : null,
    total: breakdown.total,
    payout: Math.round((breakdown.net + (breakdown.discount || 0) - breakdown.platformFee) * 100) / 100,
  };
}

/** Columns of a `move_requests` row that carry its price. */
export function offerColumns(offer) {
  if (!offer) return {};
  return {
    offerTotalCents: Math.round(offer.total * 100),
    offerPayoutCents: Math.round(offer.payout * 100),
    ...(typeof offer.approachM === 'number' ? { offerApproachM: offer.approachM } : {}),
  };
}

/** Columns of a `moves` row when this offer becomes the price of the move. */
export function movePriceColumns(offer) {
  const vehicleType = offer.breakdown?.profile?.vehicleType;
  const totalCrew = offer.breakdown?.profile?.totalCrew;
  return {
    estimatedPrice: offer.total,
    priceBreakdown: serializeBreakdown(offer.breakdown),
    ...(typeof offer.approachM === 'number' ? { approachM: offer.approachM } : {}),
    // The class the move is now priced with: the assigned mover's.
    ...(typeof vehicleType === 'string' && vehicleType ? { vehicleType } : {}),
    // The crew the move is now billed for (text column, driver included).
    ...(typeof totalCrew === 'number' && totalCrew >= 1 ? { crewSize: String(totalCrew) } : {}),
  };
}

/** The market's rates, GLOBAL with the country's rows laid over. Never throws: defaults apply. */
export async function loadPricingOverrides({ databases, Query, databaseId, collectionId, countryCode, error }) {
  const cc = typeof countryCode === 'string' && countryCode.trim() ? countryCode.trim().toUpperCase() : null;
  try {
    const res = await databases.listDocuments(databaseId, collectionId || 'pricing_config', [
      Query.equal('country', cc ? [GLOBAL_PRICING_SCOPE, cc] : [GLOBAL_PRICING_SCOPE]),
      Query.limit(400),
    ]);
    return toPricingConfig(res.documents, cc);
  } catch (e) {
    try {
      const res = await databases.listDocuments(databaseId, collectionId || 'pricing_config', [Query.limit(400)]);
      return toPricingConfig(res.documents, cc);
    } catch (e2) {
      if (typeof error === 'function') error(`pricing config unavailable for offers (defaults apply): ${e2.message}`);
      return {};
    }
  }
}
