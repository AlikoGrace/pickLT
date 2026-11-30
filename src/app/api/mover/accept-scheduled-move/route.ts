import { getTranslations } from '@/lib/i18n-server'
import { deviceGateRefusal } from '@/lib/device-gate'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE, PLATFORM_TZ } from '@/lib/constants'
import { writeDroppingUnknownAttributes } from '@/lib/appwrite-write'
import { profileCrewSize } from '@/app/api/crew/crew-size'
import {
  crewFitOf,
  loadPricingOverrides,
  movePriceColumns,
  offerNeedsClientConfirmation,
  priceForMover,
  shortCrewFallbackActive,
} from '@/lib/offer-pricing-server'
import type { PricingConfig } from '@/lib/pricing'
import { dailyCapRefusal, isErrorResponse, requireServiceReadyMover } from '@/lib/mover-auth'
import { acceptedServiceDateFor } from '@/lib/mover-vetting'
import { NextRequest, NextResponse } from 'next/server'
import { touchWorkDay, type WorkHoursDb } from '@/lib/work-hours-server'

/**
 * POST /api/mover/accept-scheduled-move
 *
 * Allows a mover to accept an unassigned scheduled move directly.
 * The move must be a scheduled move with no moverProfileId and status=draft.
 *
 * Body: { moveId: string }
 */
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  try {
    // Verified driver AND service-ready vehicle (master D4).
    const auth = await requireServiceReadyMover()
    if (isErrorResponse(auth)) return auth
    const { moverProfile } = auth

    const body = await request.json()
    const { moveId } = body

    if (!moveId) {
      return NextResponse.json({ error: 'moveId is required' }, { status: 400 })
    }

    // Daily cap for a driver without a verified certificate (plan legal/7, V2).
    const capRefusal = await dailyCapRefusal(moverProfile, auth.vettingConfig, moveId)
    if (capRefusal) return capRefusal

    const { databases } = createAdminClient()

    // Work only from a trusted phone or browser (plan legal/8).
    const deviceRefusal = await deviceGateRefusal(databases, request, auth.userId, 'accept-scheduled-move', t('errors:device.notTrusted'))
    if (deviceRefusal) return deviceRefusal

    // Fetch the move
    const move = await databases.getDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId
    )

    // Verify it's a scheduled move
    if (move.moveCategory !== 'scheduled') {
      return NextResponse.json({ error: t('errors:move.scheduledOnly') }, { status: 400 })
    }

    // Verify no mover is already assigned
    const existingMoverProfileId =
      typeof move.moverProfileId === 'string'
        ? move.moverProfileId
        : (move.moverProfileId as Record<string, string>)?.$id || null

    if (existingMoverProfileId) {
      return NextResponse.json({ error: t('errors:move.alreadyAssigned') }, { status: 409 })
    }

    // Verify the move is in a state that can be accepted (draft, booked, or paid)
    if (!['draft', 'booked', 'paid', 'pending_payment'].includes(move.status as string)) {
      return NextResponse.json({ error: t('errors:move.notAvailable') }, { status: 409 })
    }

    // Crew gate (BACKLOG 27, plan crew/2): the move's minimum crew is a hard
    // gate. Unknown on either side passes.
    // A smaller crew (plan crew/3) may take it from the lead time before the
    // start, when the client allows it, never below the floor.
    const moverCrew = profileCrewSize(moverProfile)
    let overrides: PricingConfig = {}
    try {
      overrides = await loadPricingOverrides(databases, move.countryCode)
    } catch (e) {
      console.error(`[accept-scheduled-move] pricing config unavailable for ${moveId}:`, e)
    }
    const crewFit = crewFitOf(move, { crewSize: moverCrew }, shortCrewFallbackActive(move, { config: overrides }))
    if (!crewFit) {
      return NextResponse.json(
        { error: t('errors:mover.crewTooSmall'), fnCode: 'mover.crewTooSmall' },
        { status: 409 }
      )
    }

    // The price at this mover's crew: extra helpers the crew does not bring
    // are not billed. Only ever lower than the agreed price; a failure keeps
    // the stored price.
    let priceColumns: Record<string, unknown> = {}
    try {
      const offer = priceForMover({ move, mover: { ...moverProfile, crewSize: moverCrew }, config: overrides, fit: crewFit })
      if (offer && !offerNeedsClientConfirmation(move.estimatedPrice, offer.total)) {
        priceColumns = movePriceColumns(offer)
      }
    } catch (e) {
      console.error(`[accept-scheduled-move] crew price unavailable for ${moveId} (stored price kept):`, e)
    }
    // A smaller crew is never assigned at the full-crew price (plan crew/3).
    if (crewFit === 'short' && !priceColumns.priceBreakdown) {
      return NextResponse.json(
        { error: t('errors:mover.crewTooSmall'), fnCode: 'mover.crewTooSmall' },
        { status: 409 }
      )
    }

    // Assign the mover and update status to mover_accepted
    await writeDroppingUnknownAttributes(
      {
        ...priceColumns,
        moverProfileId: moverProfile.$id,
        status: 'mover_accepted',
        // Vehicle snapshot at assignment (master D13).
        vehicleId: (moverProfile as Record<string, unknown>).currentVehicleId ?? null,
        // The service day of the acceptance: what the daily cap counts on.
        acceptedServiceDate: acceptedServiceDateFor(Date.now(), PLATFORM_TZ),
      },
      (data) => databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId, data),
      'accept-scheduled-move',
    )
    // A scheduled job counts from an hour before its start; bring the count
    // up to now either way (plan legal/9). Never throws.
    await touchWorkDay(databases as unknown as WorkHoursDb, moverProfile.$id)

    return NextResponse.json({
      success: true,
      moveId,
      moverProfileId: moverProfile.$id,
    })
  } catch (error) {
    console.error('POST /api/mover/accept-scheduled-move error:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
