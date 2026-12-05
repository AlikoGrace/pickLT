import { getTranslations } from '@/lib/i18n-server'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { getSessionUserId } from '@/lib/auth-session'
import { bookerRefusal } from '@/lib/booker-gate'
import { asText, asTextArray } from '@/lib/move-normalizers'
import { movePermissions } from '@/lib/doc-permissions'
import { PricingReconcileError, stripRetiredServices } from '@/lib/pricingEngine'
import { creditIds, peekCreditCents, releaseForMove, reserveCredit, type HeldCredit } from '@/lib/client-credits-server'
import { BasketCapError, priceMoveFields, type PricedMove } from '@/lib/pricing-server'
import { resolveMoveCountryWithLock, scopeLockStatus } from '@/lib/moveCountry'
import { loadLiveCountries } from '@/lib/live-countries-server'
import { writeDroppingUnknownAttributes } from '@/lib/appwrite-write'
import { confirmedTotalOf, priceChangedBody, priceRose, PRICE_CHANGED_STATUS } from '@/lib/price-guard'
import { ID } from 'node-appwrite'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * POST /api/moves/create-scheduled
 *
 * Creates a scheduled-move document in the MOVES collection.
 * Called from the move-preview page when the user clicks "Proceed to payment".
 * Unlike instant moves, scheduled moves don't have a moverProfileId yet —
 * movers will bid or be assigned later.
 *
 * Body: all the move data collected across steps 1–7 and the preview page.
 *
 * The server is the price authority (pricing master D5): client-sent
 * `estimatedPrice` / `finalPrice` are ignored. The quote is recomputed here —
 * no mover yet, so the vehicle class is the smallest that holds the load, never
 * below the tier's minimum (master D8) — and the row carries `estimatedPrice`,
 * `priceBreakdown`, `pricingVersion`, `pricedAt`, `currency`, plus the charged
 * `vehicleType` / `crewSize` (which replace the wizard's guesses).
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
 * Confirmed total (plan device-pass/4): `confirmedTotal` is the total the
 * preview page showed. A quote higher by more than a cent writes nothing and
 * answers 409 `priceChanged` with the new total and breakdown; no
 * `confirmedTotal` (an older page) books as before.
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
      // Locations
      pickupLocation,
      pickupLatitude,
      pickupLongitude,
      pickupStreetAddress,
      pickupApartmentUnit,
      pickupAccessNotes,
      dropoffLocation,
      dropoffLatitude,
      dropoffLongitude,
      dropoffStreetAddress,
      dropoffApartmentUnit,
      // Move details
      moveDate,
      moveType,
      homeType,
      floorLevel,
      elevatorAvailable,
      parkingSituation,
      pickupHaltverbot,
      dropoffFloorLevel,
      dropoffElevatorAvailable,
      dropoffParkingSituation,
      dropoffHaltverbot,
      // Inventory
      inventoryItems,
      customItems,
      // Packing
      packingServiceLevel,
      packingMaterials,
      packingNotes,
      // Timing
      arrivalWindow,
      flexibility,
      // Crew & Vehicle
      crewSize,
      vehicleType,
      extraHelpers,
      // Services
      additionalServices: rawAdditionalServices,
      // Photos (already uploaded URLs)
      coverPhotoId,
      galleryPhotoIds,
      // Contact
      contactName,
      contactEmail,
      contactPhone,
      contactNotes,
      isBusinessMove,
      companyName,
      vatId,
      // Route
      routeDistanceMeters,
      routeDurationSeconds,
      // Payment
      paymentMethod,
      // Country hint from the geocoder (C2)
      pickupCountryCode,
      dropoffCountryCode,
      // Plan crew/3: the client's consent to a smaller crew (on unless switched off).
      allowSmallerCrew,
    } = body

    // Retired services (plan legal/1.scope-lock S1) never reach a new row or its quote.
    const additionalServices = stripRetiredServices(asTextArray(rawAdditionalServices))

    const { databases } = createAdminClient()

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
    // Row-shaped field names, so this quote and a later re-quote from the
    // stored row read exactly the same inputs. The wizard's `vehicleType` is a
    // preference, not a mover's class — `'multiple'` and the like are not
    // classes, so the engine resolves the class from the load instead.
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
          vehicleType: null,
          pickupFloorLevel: floorLevel,
          pickupElevator: elevatorAvailable,
          dropoffFloorLevel,
          dropoffElevator: dropoffElevatorAvailable,
          pickupHaltverbot,
          dropoffHaltverbot,
          packingServiceLevel,
          additionalServices,
          storageWeeks: 0,
          extraHelpers,
        },
        'scheduled',
        countryCode,
        'regular',
        // The client's credit (referrals plan 5): read here, held once the price is accepted.
        (currency) => peekCreditCents(databases, creditIds(), { userId, currency }, (m) => console.warn(`[create-scheduled]`, m)),
      )
    } catch (err) {
      if (err instanceof BasketCapError) {
        return NextResponse.json(
          { error: err.message, fnCode: err.fnCode, fnParams: { itemId: err.violation.itemId, max: err.violation.max } },
          { status: 400 }
        )
      }
      if (err instanceof PricingReconcileError) {
        console.error('[create-scheduled] quote did not reconcile:', err)
        return NextResponse.json(
          { error: t('errors:pricing.reconcile'), fnCode: 'pricing.reconcile' },
          { status: 500 },
        )
      }
      throw err
    }
    const { breakdown, classification, columns } = priced

    // Confirm-price guard (plan device-pass/4): nothing is written.
    const confirmed = confirmedTotalOf(body)
    if (priceRose(breakdown.total, confirmed)) {
      return NextResponse.json(priceChangedBody(breakdown, confirmed as number), { status: PRICE_CHANGED_STATUS })
    }

    const handle = `SM-${Date.now().toString(36).toUpperCase()}`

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
        console.error('[create-scheduled] credit not reserved:', err)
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
        clientId: userId,
        // Pickup country (C2) — the market this move is priced and matched in.
        countryCode,
        status: 'booked',
        moveCategory: 'scheduled',
        // Enforced tier + server totals (crew master D5).
        ...classification,
        moveDate: moveDate || null,

        // Pickup
        pickupLocation: pickupLocation || null,
        pickupLatitude: pickupLatitude ?? null,
        pickupLongitude: pickupLongitude ?? null,
        pickupStreetAddress: pickupStreetAddress || null,
        pickupApartmentUnit: pickupApartmentUnit || null,
        pickupFloorLevel: floorLevel || null,
        pickupElevator: elevatorAvailable ?? false,
        pickupParking: parkingSituation || null,
        pickupHaltverbot: pickupHaltverbot ?? false,

        // Dropoff
        dropoffLocation: dropoffLocation || null,
        dropoffLatitude: dropoffLatitude ?? null,
        dropoffLongitude: dropoffLongitude ?? null,
        dropoffStreetAddress: dropoffStreetAddress || null,
        dropoffApartmentUnit: dropoffApartmentUnit || null,
        dropoffFloorLevel: dropoffFloorLevel || null,
        dropoffElevator: dropoffElevatorAvailable ?? false,
        dropoffParking: dropoffParkingSituation || null,
        dropoffHaltverbot: dropoffHaltverbot ?? false,

        // Home/Property
        homeType: homeType || null,

        // Inventory
        // The normalised basket (contract shapes, zeros stripped).
        inventoryItems: priced.basket.inventoryItems,
        customItems: priced.basket.customItems,

        // Packing
        packingServiceLevel: packingServiceLevel || null,
        packingMaterials: asTextArray(packingMaterials),
        packingNotes: packingNotes || null,

        // Timing
        arrivalWindow: arrivalWindow || null,
        flexibility: flexibility || null,

        // Crew & Vehicle — the *charged* class and crew from the quote
        // (master D13), written below with the other quote columns. The
        // wizard's `crewSize` / `vehicleType` are kept only when the engine
        // produced nothing, which it never does.
        crewSize: columns.crewSize || crewSize || null,
        vehicleType: columns.vehicleType || vehicleType || null,
        // Client-added helpers actually billed (crew master D2).
        extraHelpers: columns.extraHelpers,

        // Services
        additionalServices: asTextArray(additionalServices),
        // Storage is retired with the other additional services (plan legal/6.web-cleanup W1).
        storageWeeks: 0,

        // Photos
        coverPhotoId: asText(coverPhotoId),
        galleryPhotoIds: asTextArray(galleryPhotoIds),

        // Contact
        contactFullName: contactName || null,
        contactPhone: contactPhone || null,
        contactEmail: contactEmail || null,
        contactNotes: contactNotes || null,
        isBusinessMove: isBusinessMove ?? false,
        companyName: companyName || null,
        vatId: vatId || null,

        // Route
        routeDistanceMeters: routeDistanceMeters ?? null,
        routeDurationSeconds: routeDurationSeconds ?? null,

        // Pricing — server-computed (master D5/D13): estimatedPrice,
        // priceBreakdown, pricingVersion, pricedAt, currency (+ the
        // vehicleType / crewSize above). `finalPrice` is set at completion.
        estimatedPrice: columns.estimatedPrice,
        priceBreakdown: columns.priceBreakdown,
        pricingVersion: columns.pricingVersion,
        pricedAt: columns.pricedAt,
        currency: columns.currency,
        finalPrice: null,

        // Payment
        paymentMethod: paymentMethod || null,

        // Legal
        termsAccepted: true,
        privacyAccepted: true,

        // Plan crew/3: a smaller crew may take the move from the lead time
        // before the start unless the client switched it off. Dropped silently
        // before the schema script.
        allowSmallerCrew: allowSmallerCrew !== false,
      },
      (data) =>
        databases.createDocument(
          APPWRITE.DATABASE_ID,
          APPWRITE.COLLECTIONS.MOVES,
          moveId,
          data,
          // No mover is chosen yet, so only the client is granted. The mover's read
          // is added when acceptance sets `moverProfileId` (plan Task 2.2), and
          // browsing unassigned work goes through the redacting `listavailablemoves`
          // function (plan hard case A) rather than a direct read.
          movePermissions(userId),
        ),
      'create-scheduled',
    )
    } catch (err) {
      // The row was not written: the credit held for it goes back.
      if (held) await releaseForMove(databases, creditIds(), moveId).catch(() => undefined)
      throw err
    }

    return NextResponse.json({
      success: true,
      moveId: move.$id,
      handle,
      estimatedPrice: breakdown.total,
      breakdown,
      moveType: classification.moveType,
      systemMoveType: classification.systemMoveType,
      countryCode,
    })
  } catch (err) {
    console.error('POST /api/moves/create-scheduled error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : t('errors:generic.internal') },
      { status: 500 }
    )
  }
}
