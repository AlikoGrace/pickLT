import { getTranslations } from '@/lib/i18n-server'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE, PLATFORM_TZ } from '@/lib/constants'
import { getSessionUserId } from '@/lib/auth-session'
import { bookerRefusal } from '@/lib/booker-gate'
import { asText, asTextArray } from '@/lib/move-normalizers'
import { movePermissions, moveRequestPermissions } from '@/lib/doc-permissions'
import { directAssignmentBlock } from '@/lib/mover-gates'
import { dailyCapCheck, loadVettingConfig } from '@/lib/mover-vetting'
import { relId } from '@/lib/notify'
import { PricingReconcileError, crewMeetsMinimum, shortCrewFloor } from '@/lib/pricingEngine'
import { creditIds, peekCreditCents, releaseForMove, reserveCredit, type HeldCredit } from '@/lib/client-credits-server'
import { BasketCapError, priceMoveFields, quoteColumns, type PricedMove } from '@/lib/pricing-server'
import { offerColumns, priceForMoverCrew, priceOfferForMover, priceShortCrewForMover, type MoverOffer } from '@/lib/offer-pricing-server'
import { profileCrewSize } from '@/app/api/crew/crew-size'
import { resolveMoveCountryWithLock, scopeLockStatus } from '@/lib/moveCountry'
import { loadLiveCountries } from '@/lib/live-countries-server'
import { writeDroppingUnknownAttributes } from '@/lib/appwrite-write'
import { confirmedTotalOf, priceChangedBody, priceRose, PRICE_CHANGED_STATUS } from '@/lib/price-guard'
import { ID } from 'node-appwrite'

/**
 * POST /api/moves/create-instant
 *
 * Creates an instant-move document and sends a move_request to the selected mover.
 * Called when the client confirms a mover on the select-mover page.
 *
 * Body:
 *   moverProfileId — the chosen mover's profile ID
 *   pickup / dropoff location strings + coordinates
 *   moveType, inventoryItems, customItems, extraHelpers?
 *   coverPhotoId?, galleryPhotoIds?, routeDistanceMeters?, routeDurationSeconds?
 *
 * The server is the price authority (pricing master D5): a client-sent
 * `estimatedPrice` is ignored. The quote is recomputed here from the request
 * with the chosen mover's vehicle class, and the row carries `estimatedPrice`,
 * `priceBreakdown`, `pricingVersion`, `pricedAt`, `currency`, plus the charged
 * `vehicleType` / `crewSize`. The breakdown is returned for the tracking page.
 *
 * Basket + tier (inventory parity plan; crew master D5): the basket is
 * normalised and capped (400 `inventory.quantityTooHigh`), the server computes
 * the totals (a client `totalItemCount` is ignored) and prices + stores
 * `moveType` = max(client tier, classified tier) with `systemMoveType` the
 * classified one. `extraHelpers` (crew master D2) is clamped and billed;
 * `crewSize` is the whole crew (charged crew + extra helpers).
 *
 * The move's country is the PICKUP country (plan wave-2026-10/4 C2): reverse
 * geocoded server-side, with the client's `pickupCountryCode` hint and the
 * client's own country as fallbacks. It selects the pricing config (VAT,
 * tariff) and is stored on the row and inside the breakdown.
 *
 * Confirmed total (plan device-pass/4): `confirmedTotal` is the price the
 * select-mover page showed for this mover. When the price for the mover as
 * they are now (crew, vehicle, distance) is higher by more than a cent,
 * nothing is written and the answer is 409 `priceChanged` with the new total
 * and breakdown; no `confirmedTotal` (an older page) books as before.
 */
export async function POST(req: NextRequest) {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) {
      return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    }

    // Only client accounts book (pickltmobile plan auth/6).
    const refusal = await bookerRefusal(createAdminClient().databases, userId)
    if (refusal) {
      return NextResponse.json({ error: t(`errors:${refusal}`), code: refusal }, { status: 403 })
    }

    const body = await req.json()
    const {
      moverProfileId,
      pickupLocation,
      pickupLatitude,
      pickupLongitude,
      dropoffLocation,
      dropoffLatitude,
      dropoffLongitude,
      moveType,
      inventoryItems,
      customItems,
      extraHelpers,
      paymentMethod,
      coverPhotoId,
      galleryPhotoIds,
      routeDistanceMeters,
      routeDurationSeconds,
      pickupCountryCode,
      dropoffCountryCode,
      allowSmallerCrew: allowSmallerCrewRaw,
    } = body
    // The client's consent to a smaller crew (plan crew/3); on unless switched off.
    const allowSmallerCrew = allowSmallerCrewRaw !== false

    if (!moverProfileId) {
      return NextResponse.json({ error: 'moverProfileId is required' }, { status: 400 })
    }

    console.log(
      `[create-instant] coverPhotoId=${coverPhotoId ? `"${coverPhotoId.substring(0, 60)}..."` : 'null'}, galleryPhotoIds=${JSON.stringify((galleryPhotoIds || []).map((u: string) => u?.substring(0, 60)))}`
    )

    const { databases } = createAdminClient()

    // This route pins the move to a mover directly, so it is an assignment
    // gate (master D4) — the web counterpart of `createpriorityrequest`, same
    // checks and `fnCode`s: KYC, online, location freshness, vehicle
    // readiness. The client's list is a snapshot; a rental driver's service
    // day can roll over between the fetch and the tap.
    let mover: Record<string, unknown> | null = null
    try {
      mover = await databases.getDocument(
        APPWRITE.DATABASE_ID,
        APPWRITE.COLLECTIONS.MOVER_PROFILES,
        moverProfileId
      )
    } catch {
      // Unknown profile id — same answer as an unverified one.
    }
    // Driver vetting (plan legal/7): the residence gate, and the daily cap of a
    // driver without a verified certificate. The client's list is a snapshot.
    const vettingConfig = await loadVettingConfig(databases)
    let blocked: string | null = directAssignmentBlock(mover, Date.now(), PLATFORM_TZ, vettingConfig.residenceGateFromMs)
    if (mover && !blocked) {
      const cap = await dailyCapCheck(databases, mover, vettingConfig, Date.now(), PLATFORM_TZ)
      if (!cap.ok) blocked = 'mover.dailyCapReached'
    }
    if (!mover || blocked) {
      // The reader is the client, so the sentence is the client-facing one;
      // `fnCode` carries the function contract's reason.
      return NextResponse.json(
        { error: t('errors:instant.moverUnavailable.error'), fnCode: blocked ?? 'mover.notVerified' },
        { status: 400 }
      )
    }

    // ── Country (plan wave-2026-10/4 C2) ─────────────────────
    let userCountryCode: unknown = null
    try {
      const userDoc = await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.USERS, userId)
      userCountryCode = userDoc.countryCode
    } catch {
      /* no user row → the default market */
    }
    const { countryCode, violation } = await resolveMoveCountryWithLock({
      pickupLatitude,
      pickupLongitude,
      pickupCountryCode,
      dropoffLatitude,
      dropoffLongitude,
      dropoffCountryCode,
      userCountryCode,
      liveCountries: await loadLiveCountries(databases),
    })
    // Scope lock (plan legal/1.scope-lock S2/S3): the pickup's market must be
    // open and the drop-off must be in the same country. Nothing is written.
    // i18n-keys: errors:country.pickupNotLive, errors:country.crossBorder
    if (violation) {
      return NextResponse.json(
        { error: t(`errors:${violation}`), fnCode: violation },
        { status: scopeLockStatus(violation) }
      )
    }

    // ── Price it (master D5) ────────────────────────────────
    // The mover is known, so the vehicle line is their class (master D8). The
    // mover's crew decides the gate and the extra helpers billed (BACKLOG 27,
    // plan crew/2), applied to this quote below.
    let priced: PricedMove
    try {
      priced = await priceMoveFields(
        databases,
        {
          moveType,
          routeDistanceMeters,
          routeDurationSeconds,
          inventoryItems,
          customItems,
          extraHelpers,
          vehicleType: mover.vehicleType,
        },
        'instant',
        countryCode,
        'regular',
        // The client's credit (referrals plan 5): read here, held once the price is accepted.
        (currency) => peekCreditCents(databases, creditIds(), { userId, currency }, (m) => console.warn('[create-instant]', m)),
      )
    } catch (err) {
      if (err instanceof BasketCapError) {
        return NextResponse.json(
          { error: err.message, fnCode: err.fnCode, fnParams: { itemId: err.violation.itemId, max: err.violation.max } },
          { status: 400 }
        )
      }
      if (err instanceof PricingReconcileError) {
        console.error('[create-instant] quote did not reconcile:', err)
        return NextResponse.json(
          { error: t('errors:pricing.reconcile'), fnCode: 'pricing.reconcile' },
          { status: 500 },
        )
      }
      throw err
    }
    const { classification } = priced

    // Crew gate (BACKLOG 27, plan crew/2), server side: the minimum crew
    // (tier crew or what the items need, `profile.crew`) is a hard gate. The
    // list hid movers below it, but the list is a snapshot. The mover's crew is
    // the stored `crewSize` (driver + active helpers, crew master §4); unknown
    // passes, so an unsynced row never refuses every two-person job.
    // A smaller crew (plan crew/3) may be picked when the client allows it, down
    // to the floor the items need: picking one is the client's consent and
    // starts the short-crew fallback for this move.
    const moverCrew = profileCrewSize(mover)
    const shortPick =
      allowSmallerCrew &&
      typeof moverCrew === 'number' &&
      moverCrew < priced.breakdown.profile.crew &&
      moverCrew >= shortCrewFloor(priced.breakdown)
    if (!shortPick && !crewMeetsMinimum(moverCrew, priced.breakdown.profile.crew)) {
      return NextResponse.json(
        { error: t('errors:instant.moverCrewTooSmall'), fnCode: 'instant.moverCrewTooSmall' },
        { status: 400 }
      )
    }
    const pricingMover = { ...mover, crewSize: moverCrew }

    // Travel to pickup (plan pricing/8), as `createpriorityrequest` does it:
    // the quote above is the move without a mover; the client has chosen one,
    // so the price becomes the price for THIS mover: their drive to the pickup
    // and the extra helpers their crew brings (BACKLOG 27). The distance comes
    // from the mover's own stored position, never from the request body.
    // Without a usable position only the crew is applied.
    let offer: MoverOffer | null = null
    try {
      const moveForOffer = {
        moveCategory: 'instant',
        priceBreakdown: priced.columns.priceBreakdown,
        pickupLatitude,
        pickupLongitude,
      }
      offer = shortPick
        ? priceShortCrewForMover({ move: moveForOffer, mover: pricingMover, config: priced.config })
        : priceOfferForMover({ move: moveForOffer, mover: pricingMover, config: priced.config }) ??
          priceForMoverCrew({ move: moveForOffer, mover: pricingMover, config: priced.config })
    } catch (err) {
      // Never refuse a booking over the approach line.
      console.warn('[create-instant] approach pricing skipped:', err)
      offer = null
    }
    // A smaller crew is never booked at the full-crew price.
    if (shortPick && !offer) {
      return NextResponse.json(
        { error: t('errors:instant.moverCrewTooSmall'), fnCode: 'instant.moverCrewTooSmall' },
        { status: 400 }
      )
    }
    const breakdown = offer ? offer.breakdown : priced.breakdown

    // Confirm-price guard (plan device-pass/4): nothing is written, no request is sent.
    const confirmed = confirmedTotalOf(body)
    if (priceRose(breakdown.total, confirmed)) {
      return NextResponse.json(priceChangedBody(breakdown, confirmed as number), { status: PRICE_CHANGED_STATUS })
    }
    // `pricedAt` is unchanged; the crew and extra helpers are the billed ones.
    const priceColumns = offer
      ? {
          ...quoteColumns(breakdown, new Date(priced.columns.pricedAt)),
          ...(typeof offer.approachM === 'number' ? { approachM: offer.approachM } : {}),
        }
      : priced.columns

    // Generate a human-readable handle
    const handle = `IM-${Date.now().toString(36).toUpperCase()}`

    // An instant move names its mover up front, so the row can carry the
    // mover's read grant immediately (the web accept route adds none).
    // `moverProfileId` is a mover_profiles $id, NOT an auth id — resolve it
    // through `mover_profiles.userId` first.
    const moverUserId = relId(mover.userId)

    // ── Create the move document ────────────────────────────
    const moveId = ID.unique()

    // The price is accepted: hold the client's credit for this move (referrals
    // plan 5). The quote above already took `min(credit, platform fee)`. If the
    // credit went elsewhere in the meantime (the same account booking twice at
    // once) the price shown is no longer true: nothing is written.
    let held: HeldCredit | null = null
    if (priced.discountCents > 0) {
      try {
        held = await reserveCredit(databases, creditIds(), { userId, moveId, currency: priced.currency })
      } catch (err) {
        console.error('[create-instant] credit not reserved:', err)
      }
      if (!held || held.cents !== priced.discountCents) {
        if (held) await releaseForMove(databases, creditIds(), moveId).catch(() => undefined)
        return NextResponse.json({ error: t('errors:generic.internal'), fnCode: 'generic.unexpected' }, { status: 409 })
      }
    }
    const creditColumns = held ? { discountCents: held.cents, discountSource: held.source } : {}

    let move
    try {
      move = await writeDroppingUnknownAttributes(
      {
        ...creditColumns,
        handle,
        // Pickup country (C2) — the market this move is priced and matched in.
        countryCode,
        clientId: userId,
        // Unassigned until the mover accepts, exactly like the app's path
        // (createmove + createpriorityrequest): the move_request below names
        // the mover, and the accept (acceptmove or /api/mover/accept-move)
        // writes moverProfileId, the vehicle snapshot and `mover_accepted`.
        // Pre-assigning here hid the offer from the mover app (its popup
        // drops a move that already has a mover), made acceptmove answer
        // alreadyTaken, and left nothing for the expiry sweeper to rebroadcast
        // (P6 pass 2026-11-29).
        status: 'booked',
        moveCategory: 'instant',
        // Enforced tier + server totals (crew master D5).
        ...classification,
        moveDate: new Date().toISOString(),

        pickupLocation: pickupLocation || null,
        pickupLatitude: pickupLatitude ?? null,
        pickupLongitude: pickupLongitude ?? null,
        dropoffLocation: dropoffLocation || null,
        dropoffLatitude: dropoffLatitude ?? null,
        dropoffLongitude: dropoffLongitude ?? null,

        // The normalised basket (contract shapes, zeros stripped).
        inventoryItems: priced.basket.inventoryItems,
        customItems: priced.basket.customItems,

        // Server-computed quote columns (master D13): estimatedPrice,
        // priceBreakdown, pricingVersion, pricedAt, currency, vehicleType,
        // crewSize (whole crew), extraHelpers (billed count); with the chosen
        // mover's approach line and `approachM` when it could be measured.
        ...priceColumns,
        // Settled at completion; card charges run through the app's Stripe flow.
        paymentMethod: paymentMethod === 'card' ? 'card' : 'cash',
        routeDistanceMeters: routeDistanceMeters ?? null,
        routeDurationSeconds: routeDurationSeconds ?? null,

        coverPhotoId: asText(coverPhotoId),
        galleryPhotoIds: asTextArray(galleryPhotoIds),

        termsAccepted: true,
        privacyAccepted: true,
        // Plan crew/3: the client's consent, and the fallback started by
        // picking a smaller crew. Dropped silently before the schema script.
        allowSmallerCrew,
        ...(shortPick ? { shortCrewActiveAt: new Date().toISOString() } : {}),
      },
      (data) =>
        databases.createDocument(
          APPWRITE.DATABASE_ID,
          APPWRITE.COLLECTIONS.MOVES,
          moveId,
          data,
          // `userId` (the session subject) is the client's auth id. `delete` is
          // required by the mobile client's discardDraftMove; no client-session
          // update path exists, so no `update` grant.
          movePermissions(userId, moverUserId),
        ),
      'create-instant',
    )
    } catch (err) {
      // The row was not written: the credit held for it goes back.
      if (held) await releaseForMove(databases, creditIds(), moveId).catch(() => undefined)
      throw err
    }

    // ── Create a move_request targeting the mover ───────────
    const expiresAt = new Date(Date.now() + 600_000).toISOString() // 10 min priority window (createpriorityrequest DEFAULT_WINDOW_SECONDS)
    const moveRequestId = ID.unique()
    // The offer columns are dropped when the schema script has not been applied yet.
    await writeDroppingUnknownAttributes(
      {
        moveId: moveId,
        moverProfileId: moverProfileId,
        status: 'pending',
        sentAt: new Date().toISOString(),
        expiresAt,
        ...offerColumns(offer),
      },
      (data) =>
        databases.createDocument(
          APPWRITE.DATABASE_ID,
          APPWRITE.COLLECTIONS.MOVE_REQUESTS,
          moveRequestId,
          data,
          // The targeted mover's inbox + the client's tracking screen.
          moveRequestPermissions(moverUserId, userId),
        ),
      'create-instant',
    )

    return NextResponse.json({
      success: true,
      moveId: move.$id,
      moveRequestId,
      handle,
      estimatedPrice: breakdown.total,
      breakdown,
      // The price the client is booked at (plan pricing/8); `approachM` is
      // absent when the mover's distance could not be measured.
      total: breakdown.total,
      ...(offer && typeof offer.approachM === 'number' ? { approachM: offer.approachM } : {}),
      moveType: classification.moveType,
      systemMoveType: classification.systemMoveType,
      countryCode,
    })
  } catch (err) {
    console.error('POST /api/moves/create-instant error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : t('errors:generic.internal') },
      { status: 500 }
    )
  }
}
