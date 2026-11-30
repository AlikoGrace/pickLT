import { Client, Databases, ID, Permission, Query, Role } from 'node-appwrite';

import { countryMatches, countryToIso2, moverCountryCode } from './country-code.js';
import { compareCandidates, filterUnderDailyCap, isCertified, loadVettingConfig, residenceAllowsWork } from './vetting.js';
import {
  GLOBAL_PRICING_SCOPE,
  crewMeetsMinimum,
  isServiceTier,
  loadedVolumeM3,
  moverCapacityM3,
  parseCustomItems,
  parseInventory,
  rate,
  requiredCrewFor,
  toPricingConfig,
} from './pricing-engine.js';
import { crewFitOf, minimumCrewOfMove, offerColumns, priceForMover, priceForMoverCrew, priceOfferForMover, shortCrewFallbackActive, smallerCrewAllowed } from './offer-pricing.js';
import { AWAITING_CLIENT, CLIENT_NO_ANSWER, isUnknownAttributeError } from './pending-offer.js';

const DATABASE_ID = process.env.APPWRITE_DATABASE_ID;
const MOVES_COLLECTION = process.env.APPWRITE_COLLECTION_MOVES;
const PLATFORM_CONFIG_COLLECTION = process.env.APPWRITE_COLLECTION_PLATFORM_CONFIG || 'platform_config';
const MOVER_PROFILES_COLLECTION = process.env.APPWRITE_COLLECTION_MOVER_PROFILES;
const MOVE_REQUESTS_COLLECTION = process.env.APPWRITE_COLLECTION_MOVE_REQUESTS;
const INVENTORY_CATALOG_COLLECTION = process.env.APPWRITE_COLLECTION_INVENTORY_CATALOG;
const PRICING_CONFIG_COLLECTION = process.env.APPWRITE_COLLECTION_PRICING_CONFIG || 'pricing_config';

const MAX_MOVERS = 10;
// The two rings of an instant search (`lib/search-radius.ts`). A request is
// offered to movers in the near ring; only when there is nobody there is it
// offered in the extended ring, which is where a client who widened the search
// found their mover.
export const NEAR_RADIUS_KM = 20;
export const EXTENDED_RADIUS_KM = 50;

/** Movers in the near ring, or, when it is empty, those in the extended ring. */
export function withinSearchRings(movers) {
  const near = movers.filter((m) => m.distanceKm <= NEAR_RADIUS_KM);
  if (near.length > 0) return near;
  return movers.filter((m) => m.distanceKm <= EXTENDED_RADIUS_KM);
}
// Rebroadcast offers last 5 min, after the chosen mover's 10 min priority
// window (createpriorityrequest) — time to read the job before deciding.
const REQUEST_TIMEOUT_SECONDS = 300;
const OFFER_EXPIRY_GRACE_MS = 5000;
// Service day for the vehicle-readiness gate (master plan §5). Optional:
// defaults to the platform's home zone.
const PLATFORM_TZ = process.env.PLATFORM_TZ || 'Europe/Berlin';

// --- vehicle-service (mirror) ---
/**
 * Mirror of pickltmobile/lib/vehicle-service.ts (master plan §5 + wave-2026-10/1 §5).
 * Do not edit here; edit the TS module and re-copy. The client parity test compares them.
 */
function serviceDate(nowMs, tz) {
  var zone = tz || 'Europe/Berlin';
  var parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(nowMs));
  } catch (e) {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
  var get = function (type) {
    for (var i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
    return '';
  };
  var y = get('year');
  var m = get('month');
  var d = get('day');
  if (y.length !== 4 || m.length !== 2 || d.length !== 2) {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
  return y + '-' + m + '-' + d;
}

function vehicleServiceParseMs(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  var ms = Date.parse(value);
  return isFinite(ms) ? ms : null;
}

// Rentals longer than this keep the daily SAME/CHANGE tap inside their window.
var VEHICLE_DAILY_CONFIRM_MIN_HOURS = 24;

function vehicleServiceReady(profile, nowMs, tz) {
  if (!profile) return false;
  if (profile.verificationStatus !== 'verified') return false;
  if (profile.vehicleStatus !== 'verified') return false;
  if (!profile.currentVehicleId) return false;
  if (profile.vehicleOwnership === 'rented') {
    if (profile.vehicleReconfirmRequired === true) return false;
    var endMs = vehicleServiceParseMs(profile.vehicleRentalEndAt);
    if (endMs != null) {
      if (nowMs >= endMs) return false;
      var hours = null;
      if (typeof profile.vehicleRentalHours === 'number' && isFinite(profile.vehicleRentalHours)) {
        hours = profile.vehicleRentalHours;
      } else {
        var startMs = vehicleServiceParseMs(profile.vehicleRentalStartAt);
        if (startMs != null && endMs > startMs) hours = (endMs - startMs) / 3600000;
      }
      var daily = hours == null ? true : hours > VEHICLE_DAILY_CONFIRM_MIN_HOURS;
      if (daily && profile.vehicleConfirmedServiceDate !== serviceDate(nowMs, tz)) return false;
      return true;
    }
    if (profile.vehicleConfirmedServiceDate !== serviceDate(nowMs, tz)) return false;
  }
  return true;
}
// --- end vehicle-service ---

// --- fee-standing (mirror) ---
/**
 * Mirror of pickltmobile/lib/fee-ledger.ts feeStandingAllowsWork (fees master plan §5, D2).
 * Do not edit here; edit the TS module and re-copy. The parity test compares them.
 * A driver whose unpaid platform fees reached `restricted` gets no broadcasts,
 * cannot go online and cannot accept; legacy profiles without the field work.
 */
function feeStandingAllowsWork(profile) {
  return (profile ? profile.feeStanding : undefined) !== 'restricted';
}
// --- end fee-standing (mirror) ---

// ─── Load volume, vehicle capacity, crew requirement ────────────────────────
//
// All three come from `./pricing-engine.js`, the byte-identical mirror of the
// apps' `lib/pricing-engine.ts` + `lib/move-volume.ts` (functions cannot import
// app code). Volume is recomputed here from the catalog rather than read off
// `moves.totalVolumeCm3`: that column is written by createmove but is null on
// real production rows, and a client-supplied classification is not something
// to trust for a gating decision (audit N7).
//
// The `pricing_config` overrides (capacity bands, `crew.m3PerMover`) are read
// fail-open: an unreadable config gates on the compiled defaults.

/**
 * Read admin rate overrides for the move's country: the GLOBAL layer plus the
 * country's own rows (plan wave-2026-10/4 C4/C5). Never throws and never
 * blocks a broadcast.
 *
 * Before the schema step adds `pricing_config.country` the filtered query is
 * rejected (unknown attribute); that falls back to the unscoped legacy load.
 */
let warnedLegacyConfig = false;
async function loadOverrides(databases, error, countryCode) {
  const scopes = countryCode ? [GLOBAL_PRICING_SCOPE, countryCode] : [GLOBAL_PRICING_SCOPE];
  try {
    const res = await databases.listDocuments(DATABASE_ID, PRICING_CONFIG_COLLECTION, [
      Query.equal('country', scopes),
      Query.limit(400),
    ]);
    return toPricingConfig(res.documents, countryCode);
  } catch (e) {
    if (!warnedLegacyConfig) {
      warnedLegacyConfig = true;
      error(`broadcast: country-scoped pricing config query failed (${e.message}); loading unscoped`);
    }
    try {
      const res = await databases.listDocuments(DATABASE_ID, PRICING_CONFIG_COLLECTION, [Query.limit(200)]);
      return toPricingConfig(res.documents, countryCode);
    } catch (e2) {
      error(`broadcast: pricing config unavailable, gating on defaults: ${e2.message}`);
      return {};
    }
  }
}

/**
 * The crew gate's eligibility rule — the same one `quoteForMover` applies in
 * the client's instant list: a mover whose declared crew is smaller than the
 * job's minimum crew is not offered it (BACKLOG 27, a hard gate). An unknown
 * crew size passes, so a profile written before the column existed is not
 * silently excluded.
 */
export function crewEligible(mover, minimumCrew) {
  return crewMeetsMinimum(mover?.crewSize, minimumCrew);
}

/**
 * The minimum crew of a move (driver included, BACKLOG 27): the largest of the
 * stored quote's charged crew, the tier's crew and what the items need. Tier
 * helpers are minimums (owner 2026-10-05); extra helpers never count here.
 */
export function minimumCrewFor(move, requiredCrew, config) {
  const stored = minimumCrewOfMove(move) ?? 1;
  const tierCrew = isServiceTier(move?.moveType) ? Math.max(1, Math.floor(rate(config, `tier.${move.moveType}.crew`))) : 1;
  return Math.max(stored, tierCrew, requiredCrew);
}

// ── Short-crew fallback (plan crew/3) ─────────────────────────────────────
//
// The full-crew search is over when nobody with the minimum crew is left to
// ask, or when this many rounds (the chosen mover's priority window and the
// rebroadcasts, each a distinct `sentAt` on the move's requests) ran out with
// no acceptance. Then, if the client allows it, smaller crews are asked too.
export const FULL_CREW_ROUNDS = 2;

/** Whether the full-crew search has ended without an acceptance. */
export function fullCrewSearchEnded({ fullCandidates, priorRounds }) {
  return fullCandidates === 0 || priorRounds >= FULL_CREW_ROUNDS;
}

/** Distinct broadcast rounds already made for a move (one `sentAt` per round). */
export function countRounds(requests) {
  return new Set((requests || []).map((r) => r.sentAt).filter(Boolean)).size;
}

/**
 * The smaller crews to ask (plan crew/3): crews below the minimum crew, never
 * below the floor, bigger crews first (proximity order kept among equals).
 */
export function shortCrewCandidates(pool, move, minimumCrew) {
  return pool
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => typeof m.crewSize === 'number' && m.crewSize < minimumCrew && crewFitOf(move, m, true) === 'short')
    .sort((a, b) => b.m.crewSize - a.m.crewSize || a.i - b.i)
    .map(({ m }) => m);
}

// Haversine distance in km
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default async ({ req, res, log, error }) => {
  // Startup assertion. A missing id used to be swallowed by a guarded
  // `if (VAR)` and the function would silently do nothing; name it instead.
  // CONFLICT_BUFFER_MS is optional: the code supplies a numeric default.
  // APPWRITE_COLLECTION_PRICING_CONFIG is optional: defaults to `pricing_config`.
  const missingEnv = [
    'APPWRITE_COLLECTION_INVENTORY_CATALOG',
    'APPWRITE_COLLECTION_MOVER_PROFILES',
    'APPWRITE_COLLECTION_MOVES',
    'APPWRITE_COLLECTION_MOVE_REQUESTS',
    'APPWRITE_DATABASE_ID',
  ].filter((k) => !process.env[k]);
  if (missingEnv.length) {
    error(`[broadcastmoverequest] missing env: ${missingEnv.join(', ')}`);
    return res.json({ error: 'misconfigured', fnCode: 'generic.misconfigured' }, 500);
  }

  const client = new Client()
    .setEndpoint(process.env.APPWRITE_FUNCTION_API_ENDPOINT)
    .setProject(process.env.APPWRITE_FUNCTION_PROJECT_ID)
    .setKey(req.headers['x-appwrite-key'] ?? '');
  const databases = new Databases(client);

  if (req.method !== 'POST') {
    return res.json({ error: 'Method not allowed', fnCode: 'generic.methodNotAllowed' }, 405);
  }

  try {
    let body;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    } catch {
      return res.json({ error: 'Invalid JSON body', fnCode: 'generic.badRequest' }, 400);
    }
    const { moveId } = body;

    if (!moveId) {
      return res.json({ error: 'moveId is required', fnCode: 'generic.badRequest' }, 400);
    }

    // Get move details
    const move = await databases.getDocument(DATABASE_ID, MOVES_COLLECTION, moveId);

    if (!move.pickupLatitude || !move.pickupLongitude) {
      return res.json({ error: 'Move has no pickup coordinates', fnCode: 'move.noPickupCoords' }, 400);
    }

    // Idempotency gate. The caller is the client's track screen, whose view of
    // "has a mover accepted yet" comes from a realtime socket that can silently
    // die — so it will happily ask us to broadcast a move that was accepted
    // seconds ago. Re-broadcasting then offers an assigned job to other movers,
    // and a second mover can accept a move that already has one.
    // The move row is the only trustworthy source here, so gate on it.
    const relId = (v) => (!v ? null : typeof v === 'string' ? v : v.$id ?? null);
    const NON_BROADCASTABLE = new Set([
      'mover_accepted', 'mover_en_route', 'mover_arrived', 'loading', 'in_transit',
      'arrived_destination', 'unloading', 'awaiting_payment', 'paid', 'completed',
      'cancelled_by_client', 'cancelled_by_mover', 'disputed',
    ]);
    if (relId(move.moverProfileId) || NON_BROADCASTABLE.has(move.status)) {
      log(`[broadcast] skipped ${moveId}: already assigned/closed (status=${move.status})`);
      return res.json({ ok: true, skipped: 'already_assigned', broadcast: 0 });
    }

    // A still-pending priority request means the exclusive window has not run
    // out; broadcasting now would undercut it.
    const openAccepted = await databases.listDocuments(
      DATABASE_ID,
      MOVE_REQUESTS_COLLECTION,
      [Query.equal('moveId', moveId), Query.equal('status', 'accepted'), Query.limit(1)]
    );
    if (openAccepted.total > 0) {
      log(`[broadcast] skipped ${moveId}: an accepted request already exists`);
      return res.json({ ok: true, skipped: 'already_accepted', broadcast: 0 });
    }

    // Two callers race to rebroadcast once an offer runs out: the client's
    // track screen (at expiry) and the expirepriorityrequests sweeper (a
    // minute later at most). An offer still running means one of them already
    // did it — or the priority window is still open — so skip. Offers that have
    // run out are closed here so the sweeper doesn't broadcast them again.
    // OFFER_EXPIRY_GRACE_MS absorbs a client clock running a little fast.
    const pendingOffers = await databases.listDocuments(
      DATABASE_ID,
      MOVE_REQUESTS_COLLECTION,
      [Query.equal('moveId', moveId), Query.equal('status', 'pending'), Query.limit(100)]
    );
    const openUntil = Date.now() + OFFER_EXPIRY_GRACE_MS;
    const offers = pendingOffers.documents || [];
    // A mover has accepted at a higher price and the client is being asked
    // (plan pricing/8): the move is spoken for until the client answers.
    const awaitingClient = await databases
      .listDocuments(DATABASE_ID, MOVE_REQUESTS_COLLECTION, [
        Query.equal('moveId', moveId),
        Query.equal('status', AWAITING_CLIENT),
        Query.limit(1),
      ])
      .then((r) => (r.documents || []).length > 0)
      .catch(() => false);
    if (awaitingClient) {
      log(`[broadcast] skipped ${moveId}: waiting for the client to confirm a price`);
      return res.json({ ok: true, skipped: 'awaiting_client', broadcast: 0 });
    }
    if (offers.some((r) => Date.parse(r.expiresAt) > openUntil)) {
      log(`[broadcast] skipped ${moveId}: an offer is still open`);
      return res.json({ ok: true, skipped: 'offer_open', broadcast: 0 });
    }
    for (const r of offers) {
      await databases.updateDocument(DATABASE_ID, MOVE_REQUESTS_COLLECTION, r.$id, { status: 'expired' });
    }

    // Fetch online, verified movers
    const movers = await databases.listDocuments(
      DATABASE_ID,
      MOVER_PROFILES_COLLECTION,
      [
        Query.equal('verificationStatus', 'verified'),
        Query.equal('isOnline', true),
        Query.limit(100),
      ]
    );

    // Staleness gate: a mover whose position hasn't been stamped in the
    // last 3 min is a ghost (app killed with isOnline stuck true, or a long
    // offline gap). The mover app pings every 15 s from the foreground AND
    // the background, so real movers stay far inside the window — three
    // minutes is twelve missed pings. Mirrors listnearbymovers,
    // createpriorityrequest and the client's lib/movers.ts.
    const LOCATION_STALE_MS = 3 * 60 * 1000;
    const isFresh = (iso) => {
      const t = iso ? Date.parse(iso) : NaN;
      return Number.isFinite(t) && Date.now() - t <= LOCATION_STALE_MS;
    };
    // typeof, not truthiness: latitude 0 / longitude 0 are real coordinates.
    const located = movers.documents.filter(
      m => typeof m.currentLatitude === 'number' && typeof m.currentLongitude === 'number'
    );
    const fresh = located.filter(m => isFresh(m.locationUpdatedAt));
    if (fresh.length < located.length) {
      log(`staleness gate: ${located.length - fresh.length}/${located.length} online movers dropped (no ping in 3 min)`);
    }

    // Vehicle-readiness gate (master plan §5, D4): a verified driver whose
    // current vehicle is not verified — or, for a rental driver, not confirmed
    // for today's service day — is not offered new moves. Same predicate as
    // listnearbymovers / createpriorityrequest / setmoveronline / acceptmove.
    const ready = fresh.filter(m => vehicleServiceReady(m, Date.now(), PLATFORM_TZ));
    const vehicleGated = fresh.length - ready.length;
    if (vehicleGated > 0) {
      log(`vehicle gate: ${vehicleGated}/${fresh.length} fresh movers dropped (vehicle not service-ready)`);
    }

    // Fee gate (fees master plan §5, D2): a driver whose unpaid platform fees
    // put them in `restricted` is not offered new moves until they pay.
    const workable = ready.filter(m => feeStandingAllowsWork(m));
    const feeGated = ready.length - workable.length;
    if (feeGated > 0) {
      log(`fee gate: ${feeGated}/${ready.length} ready movers dropped (platform fees restricted)`);
    }

    // Residence gate (plan legal/7, V1): no verified residence document, no new
    // work once the gate date has passed.
    const vettingConfig = await loadVettingConfig({
      databases,
      Query,
      databaseId: DATABASE_ID,
      collectionId: PLATFORM_CONFIG_COLLECTION,
      error,
    });
    const vettingNow = Date.now();
    const vetted = workable.filter(m => residenceAllowsWork(m, vettingNow, vettingConfig.residenceGateFromMs));
    if (vetted.length < workable.length) {
      log(`residence gate: ${workable.length - vetted.length}/${workable.length} movers dropped (residence document not verified)`);
    }

    // Country gate (plan wave-2026-10/4 C6): a move is offered only to movers
    // working in its pickup country — the client's segregation ask, and it keeps
    // a mover from ending up under another country's VAT. A null on EITHER side
    // (rows from before the country columns) keeps today's radius-only matching.
    const moveCountry = countryToIso2(move.countryCode);
    const inCountry = vetted.filter(m => countryMatches(moverCountryCode(m), moveCountry));
    const countryGated = vetted.length - inCountry.length;
    if (!moveCountry) {
      log(`country gate: move ${moveId} has no countryCode — radius-only matching (legacy row)`);
    } else if (countryGated > 0) {
      log(`country gate: ${countryGated}/${vetted.length} ready movers dropped (not in ${moveCountry})`);
    }

    // A mover who turned this move down is not asked again (P6 pass
    // 2026-11-29): `declined` (said no to the offer; expirepriorityrequests
    // rebroadcasts after a decline), `cancelled` (dropped the job after
    // accepting, via cancelmove, or the client refused their price) and
    // `unconfirmed` (the client did not confirm their price in time). When
    // another mover accepts, sibling offers become `expired`, so those movers
    // stay eligible. Without this, a dropped job went straight back to the
    // mover who dropped it.
    // `unconfirmed`: the client let this mover's higher price run out.
    const turnedDown = (statuses) => databases.listDocuments(DATABASE_ID, MOVE_REQUESTS_COLLECTION, [
      Query.equal('moveId', moveId),
      Query.equal('status', statuses),
      Query.limit(100),
    ]);
    // Before scripts/widen-request-status.ts the enum may refuse the new value.
    const declinedRes = await turnedDown(['declined', 'cancelled', CLIENT_NO_ANSWER])
      .catch(() => turnedDown(['declined', 'cancelled']));
    const declinedBy = new Set((declinedRes.documents || []).map(r => relId(r.moverProfileId)).filter(Boolean));
    const notDeclined = declinedBy.size > 0 ? inCountry.filter(m => !declinedBy.has(m.$id)) : inCountry;
    if (notDeclined.length < inCountry.length) {
      log(`decline gate: ${inCountry.length - notDeclined.length} mover(s) dropped (declined or dropped this move)`);
    }

    // Calculate distances; certified movers first among equally near ones,
    // then proximity (plan legal/7, V2).
    const withinRadius = withinSearchRings(
      notDeclined.map(m => ({
        ...m,
        certified: isCertified(m),
        distanceKm: haversineKm(
          move.pickupLatitude, move.pickupLongitude,
          m.currentLatitude, m.currentLongitude
        ),
      })),
    ).sort(compareCandidates);

    // Daily cap (plan legal/7, V2): a mover without a verified certificate who
    // has used today's allowance is not offered the move.
    const inRange = await filterUnderDailyCap({
      databases,
      Query,
      databaseId: DATABASE_ID,
      movesCollectionId: MOVES_COLLECTION,
      movers: withinRadius,
      config: vettingConfig,
      nowMs: vettingNow,
      tz: PLATFORM_TZ,
      error,
    });
    if (inRange.length < withinRadius.length) {
      log(`daily cap: ${withinRadius.length - inRange.length}/${withinRadius.length} movers dropped (uncertified, cap reached)`);
    }

    // ── Double-booking gate ────────────────────────────────────────────────
    //
    // Found on device: a mover holding a scheduled move due to start in minutes
    // was still offered an instant job. Availability was only ever "verified,
    // online, recently seen, near enough, big enough truck" — never "actually
    // free at that time".
    //
    // The test is OVERLAP, not proximity: a two-hour job offered seventy
    // minutes before a scheduled start still collides. Each commitment becomes
    // a time window; a mover whose window intersects this job is dropped.
    // Mirrors pickltmobile/lib/scheduling-conflict.ts — keep in sync.
    const available = await dropConflictedMovers(databases, inRange, move);
    if (available.length < inRange.length) {
      log(`conflict gate: ${inRange.length - available.length}/${inRange.length} movers dropped (already committed)`);
    }

    // ── Capacity gate ──────────────────────────────────────────────────────
    //
    // Offering a job to a mover whose vehicle cannot hold it wastes their time
    // and, worse, ends with them arriving at the customer's door unable to do
    // the work. Filtering here is the point of computing volume at all.
    //
    // The load figure is an ESTIMATE (bounding boxes × a packing factor), so it
    // must never be able to make a move unbookable. Three safeguards:
    //   · a catalog that fails to load leaves volume 0 → everyone passes;
    //   · a load of 0 (nothing measurable) → everyone passes;
    //   · if the gate empties an otherwise non-empty pool, fall back to the
    //     largest-capacity movers and log it loudly, rather than sending zero
    //     requests and stranding the customer.
    let catalog = [];
    if (INVENTORY_CATALOG_COLLECTION) {
      try {
        const res = await databases.listDocuments(DATABASE_ID, INVENTORY_CATALOG_COLLECTION, [
          Query.limit(500),
        ]);
        catalog = res.documents;
      } catch (e) {
        error(`broadcast: catalog unavailable, capacity gate disabled: ${e.message}`);
      }
    }
    const overrides = await loadOverrides(databases, error, moveCountry);

    const loadM3 = catalog.length > 0 ? loadedVolumeM3(move.inventoryItems, move.customItems, catalog, overrides) : 0;

    let candidates = available;
    let capacityGated = false;
    if (loadM3 > 0) {
      const fitting = available.filter(m => moverCapacityM3(m, overrides) >= loadM3);
      if (fitting.length > 0) {
        candidates = fitting;
        capacityGated = true;
      } else if (available.length > 0) {
        // Nobody nearby can carry it. Send to the biggest vehicles anyway so a
        // human can judge — a wrong estimate must not silently kill the move.
        candidates = [...available].sort(
          (a, b) => moverCapacityM3(b, overrides) - moverCapacityM3(a, overrides)
        );
        error(
          `broadcast: no mover within range fits ${loadM3} m³ for move ${moveId}; ` +
          `falling back to the ${Math.min(candidates.length, MAX_MOVERS)} largest vehicles`
        );
      }
    }

    // ── Crew gate (pricing master plan D7; hard since BACKLOG 27) ───────────
    //
    // The minimum crew is the tier's crew or what the load and the heaviest
    // item need (`requiredCrewFor`, the function the engine prices with),
    // whichever is larger: tier helpers are minimums (owner 2026-10-05). A
    // mover below it is not offered the move, exactly as `quoteForMover` hides
    // them in the client's list. Unlike the capacity gate there is no fallback:
    // the owner made the minimum crew a hard gate (plan crew/2). Extra helpers
    // stay advisory and are billed per mover (see `priceOfferForMover`).
    const requiredCrew = catalog.length > 0
      ? requiredCrewFor(
          { counts: parseInventory(move.inventoryItems), customItems: parseCustomItems(move.customItems) },
          catalog,
          loadM3,
          overrides,
        )
      : 1;
    const minimumCrew = minimumCrewFor(move, requiredCrew, overrides);

    const crewPool = candidates;
    let crewGated = false;
    if (minimumCrew > 1 && candidates.length > 0) {
      const crewed = candidates.filter(m => crewEligible(m, minimumCrew));
      if (crewed.length < candidates.length) {
        log(`crew gate: ${candidates.length - crewed.length}/${candidates.length} movers dropped (crew < ${minimumCrew})`);
        crewGated = true;
      }
      if (crewed.length === 0) {
        log(`broadcast: no candidate mover has the ${minimumCrew} people move ${moveId} needs`);
      }
      candidates = crewed;
    }

    // ── Short-crew fallback (plan crew/3) ───────────────────────────────────
    // When the full-crew search has ended with no acceptance and the client
    // allows a smaller crew, crews below the minimum (never below the floor)
    // are asked too, bigger crews first, each offer priced for their crew with
    // the workload premium. The moment is recorded on the move
    // (`shortCrewActiveAt`): acceptmove only lets a smaller crew in after it.
    let shortCrewRound = false;
    let fallbackActive = shortCrewFallbackActive(move, { config: overrides });
    const shortPool = minimumCrew > 1 && smallerCrewAllowed(move) ? shortCrewCandidates(crewPool, move, minimumCrew) : [];
    if (!fallbackActive && shortPool.length > 0 && move.moveCategory === 'instant') {
      const history = await databases
        .listDocuments(DATABASE_ID, MOVE_REQUESTS_COLLECTION, [Query.equal('moveId', moveId), Query.limit(100)])
        .then((r) => r.documents || [])
        .catch(() => []);
      if (fullCrewSearchEnded({ fullCandidates: candidates.length, priorRounds: countRounds(history) })) {
        try {
          const shortCrewActiveAt = new Date().toISOString();
          await databases.updateDocument(DATABASE_ID, MOVES_COLLECTION, moveId, { shortCrewActiveAt });
          move.shortCrewActiveAt = shortCrewActiveAt;
          fallbackActive = true;
          log(`broadcast: full-crew search for move ${moveId} ended; smaller crews are asked too`);
        } catch (e) {
          // Before the schema script: no fallback, exactly as before.
          if (!isUnknownAttributeError(e)) error(`broadcast: short-crew fallback not recorded for ${moveId}: ${e.message}`);
        }
      }
    }
    if (fallbackActive && shortPool.length > 0) {
      const asked = new Set(candidates.map((m) => m.$id));
      candidates = [...candidates, ...shortPool.filter((m) => !asked.has(m.$id))];
      shortCrewRound = true;
    }

    const nearbyMovers = candidates.slice(0, MAX_MOVERS);

    if (nearbyMovers.length === 0) {
      log(`No nearby movers found for move ${moveId}`);
      return res.json({ success: true, requestsSent: 0, vehicleGated, feeGated, countryGated, requiredCrew, minimumCrew, crewGated, shortCrewRound, message: 'No nearby movers available' });
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + REQUEST_TIMEOUT_SECONDS * 1000).toISOString();

    // Create move requests for each nearby mover
    const requests = [];
    // moves.clientId IS the client's auth account id and can be used directly.
    // mover_profiles.$id is NOT an auth id — the mover's account id has to be
    // read off the profile's userId relationship (string or hydrated object).
    const moveClientAuthId = relId(move.clientId);
    for (const mover of nearbyMovers) {
      const moverAuthId = relId(mover.userId);
      const requestPermissions = [];
      if (moverAuthId) requestPermissions.push(Permission.read(Role.user(moverAuthId)));
      if (moveClientAuthId) requestPermissions.push(Permission.read(Role.user(moveClientAuthId)));
      const requestRow = {
        moveId,
        moverProfileId: mover.$id,
        status: 'pending',
        sentAt: now.toISOString(),
        respondedAt: null,
        expiresAt,
      };
      // Each offer carries the price for THIS mover: the move's quote with the
      // approach line for their distance (plan pricing/8). Skipped silently for
      // a move without a v3 quote, and when the schema is not applied yet.
      let offer = null;
      try {
        // The approach and the crew for this mover; without a position, the
        // crew alone (BACKLOG 27: extra helpers billed as far as they bring them).
        // A smaller crew (plan crew/3) is offered the short-crew price for their crew.
        const fit = crewFitOf(move, mover, fallbackActive);
        offer = (fit === 'short' ? priceForMover({ move, mover, config: overrides, fit }) : null)
          ?? priceOfferForMover({ move, mover, config: overrides })
          ?? priceForMoverCrew({ move, mover, config: overrides });
      } catch (e) {
        error(`broadcast: offer price skipped for mover ${mover.$id}: ${e.message}`);
      }
      // The target mover needs their inbox; the client's tracking screen
      // lists who was pinged.
      let request;
      try {
        request = await databases.createDocument(
          DATABASE_ID, MOVE_REQUESTS_COLLECTION, ID.unique(), { ...requestRow, ...offerColumns(offer) }, requestPermissions
        );
      } catch (e) {
        if (!offer || !isUnknownAttributeError(e)) throw e;
        request = await databases.createDocument(DATABASE_ID, MOVE_REQUESTS_COLLECTION, ID.unique(), requestRow, requestPermissions);
      }
      requests.push(request);
    }

    log(
      `Broadcast ${requests.length} move requests for move ${moveId} ` +
      `(load ${loadM3} m³, capacity gate ${capacityGated ? 'applied' : 'not applied'}, ` +
      `crew ${minimumCrew}, crew gate ${crewGated ? 'applied' : 'not applied'})`
    );

    return res.json({
      success: true,
      requestsSent: requests.length,
      loadVolumeM3: loadM3,
      capacityGated,
      vehicleGated,
      feeGated,
      countryGated,
      requiredCrew,
      minimumCrew,
      crewGated,
      shortCrewRound,
      moversNotified: nearbyMovers.map(m => ({ id: m.$id, distanceKm: Math.round(m.distanceKm * 10) / 10 })),
    });
  } catch (err) {
    error(`Broadcast move request failed: ${err.message}`);
    return res.json({ error: 'Something went wrong. Please try again.', fnCode: 'generic.unexpected' }, 500);
  }
};

// ── Scheduling-conflict helpers (mirror of lib/scheduling-conflict.ts) ───────
const DEFAULT_MOVE_DURATION_MS = 90 * 60 * 1000;
const CONFLICT_BUFFER_MS = Number(process.env.CONFLICT_BUFFER_MS || 30 * 60 * 1000);
const UNDERWAY_SET = new Set([
  'mover_en_route', 'mover_arrived', 'loading', 'in_transit',
  'arrived_destination', 'unloading',
]);
const HOLDS_TIME = new Set([...UNDERWAY_SET, 'awaiting_payment', 'paid', 'mover_accepted']);

function durationMsOf(move) {
  const secs = move.routeDurationSeconds;
  return typeof secs === 'number' && isFinite(secs) && secs > 0 ? secs * 1000 : DEFAULT_MOVE_DURATION_MS;
}

function scheduledStartMs(move) {
  if (!move.moveDate) return null;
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
  const isMidnight =
    base.getUTCHours() === 0 && base.getUTCMinutes() === 0 && base.getUTCSeconds() === 0;
  if (!isMidnight) return base.getTime();
  const tz = process.env.PLATFORM_TZ || 'Europe/Berlin';
  const wallAsUtc = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), 0, h * 60 + mins);
  const offset = (t) => {
    // NOT a display locale — 'en-US' is a fixed parsing anchor for
    // `formatToParts`; the tag never reaches a screen and localising it would
    // break DST handling.
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = {};
    for (const p of dtf.formatToParts(new Date(t))) if (p.type !== 'literal') parts[p.type] = +p.value;
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second) - t;
  };
  const guess = wallAsUtc - offset(wallAsUtc);
  return wallAsUtc - offset(guess);
}

function windowOf(move, nowMs) {
  if (!HOLDS_TIME.has(move.status)) return null;
  // ONLY SCHEDULED MOVES RESERVE TIME. Queueing instant jobs is deliberate
  // (Problems.docx #2 built the "I'm on another move" notice for exactly that).
  // Reserving time for instant moves made two now-starting windows collide
  // every time, which silently filtered the mover out of discovery and left the
  // queue-notice feature unreachable. Mirrors lib/scheduling-conflict.ts.
  if (move.moveCategory !== 'scheduled') return null;
  const len = durationMsOf(move);
  if (move.status === 'mover_accepted') {
    const start = scheduledStartMs(move);
    if (start === null) return null;
    return { start, end: start + len };
  }
  return { start: nowMs, end: nowMs + len };
}

/**
 * Drop movers whose existing commitments overlap this job. One query for all
 * candidates, filtered in memory — never one round trip per mover.
 * Fail-open: a lookup error must never make a move unbookable.
 */
async function dropConflictedMovers(databases, candidates, candidateMove) {
  if (candidates.length === 0) return candidates;
  const now = Date.now();
  const candLen = durationMsOf(candidateMove);
  const candWindow = { start: now, end: now + candLen };
  try {
    const held = await databases.listDocuments(DATABASE_ID, MOVES_COLLECTION, [
      Query.equal('moverProfileId', candidates.map(m => m.$id)),
      Query.equal('status', [...HOLDS_TIME]),
      Query.limit(200),
    ]);
    const busy = new Set();
    for (const move of held.documents) {
      if (move.$id === candidateMove.$id) continue;
      const w = windowOf(move, now);
      if (!w) continue;
      if (w.start - CONFLICT_BUFFER_MS < candWindow.end && candWindow.start - CONFLICT_BUFFER_MS < w.end) {
        const owner = !move.moverProfileId ? null
          : typeof move.moverProfileId === 'string' ? move.moverProfileId : move.moverProfileId.$id;
        if (owner) busy.add(owner);
      }
    }
    return candidates.filter(m => !busy.has(m.$id));
  } catch (e) {
    error(`[broadcast] conflict gate failed, allowing all: ${e.message}`);
    return candidates;
  }
}
