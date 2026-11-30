import { getTranslations } from '@/lib/i18n-server'
import { moveCurrency } from '@/lib/currency'
import { getSessionUserId } from '@/lib/auth-session'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { Query } from 'node-appwrite'
import { NextResponse } from 'next/server'
import { loadPricingConfig } from '@/lib/pricing-server'
import { moverPayoutEur } from '@/lib/moverPayout'
import { asTextArray } from '@/lib/move-normalizers'
import { feeRestricted, residenceBlock } from '@/lib/mover-gates'
import { feeRestrictedResponse, vettingRefusalResponse } from '@/lib/mover-auth'
import { loadVettingConfig } from '@/lib/mover-vetting'
import { profileCrewSize } from '@/app/api/crew/crew-size'
import { crewFitOf, priceForMoverCrew, priceShortCrewForMover, shortCrewFallbackActive } from '@/lib/offer-pricing-server'

// GET /api/mover/available-moves — Get move requests for the authenticated mover
export async function GET() {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) {
      return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    }

    const { databases } = createAdminClient()

    // Get the mover profile for this user
    const profiles = await databases.listDocuments(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVER_PROFILES,
      [Query.equal('userId', [userId])]
    )

    const moverProfile = profiles.documents[0]
    if (!moverProfile) {
      return NextResponse.json({ error: t('errors:mover.profileNotFound') }, { status: 404 })
    }

    // A fee-restricted driver is not offered requests (plan fees §5, the
    // `listavailablemoves` gate).
    if (feeRestricted(moverProfile)) return feeRestrictedResponse()
    // Nor is a driver whose residence document is not approved (plan legal/7, V1).
    const residence = residenceBlock(moverProfile, Date.now(), (await loadVettingConfig(databases)).residenceGateFromMs)
    if (residence) return vettingRefusalResponse(residence)

    // Get pending move requests for this mover
    const moveRequests = await databases.listDocuments(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVE_REQUESTS,
      [
        Query.equal('moverProfileId', [moverProfile.$id]),
        Query.equal('status', ['pending']),
        Query.orderDesc('$createdAt'),
        Query.limit(50),
      ]
    )

    // Rates for rows booked before the pricing engine (no stored breakdown);
    // engine rows carry their own rates inside `priceBreakdown`.
    const pricingConfig = await loadPricingConfig(databases)
    const moverCrew = profileCrewSize(moverProfile)

    // For each move request, fetch the associated move details
    const movesWithDetails = await Promise.all(
      moveRequests.documents.map(async (request) => {
        try {
          const moveId = typeof request.moveId === 'string' ? request.moveId : request.moveId?.$id
          if (!moveId) return null

          const move = await databases.getDocument(
            APPWRITE.DATABASE_ID,
            APPWRITE.COLLECTIONS.MOVES,
            moveId
          )

          // Only include scheduled moves on the available-moves page
          if (move.moveCategory !== 'scheduled') return null

          // Skip cancelled moves (client may have cancelled after request was sent)
          if (move.status === 'cancelled_by_client' || move.status === 'cancelled_by_mover') return null

          // Crew gate (BACKLOG 27, plan crew/2): a move whose minimum crew this
          // mover's crew does not meet is not offered. Unknown passes.
          // A smaller crew sees it once the short-crew fallback is active (plan crew/3).
          const myCrew = { crewSize: moverCrew }
          const fit = crewFitOf(move, myCrew, shortCrewFallbackActive(move, { config: pricingConfig }))
          if (!fit) return null
          // The price billed at this mover's crew (extras they do not bring are
          // not billed; a smaller crew is priced with the workload premium).
          const short = fit === 'short' ? priceShortCrewForMover({ move, mover: myCrew, config: pricingConfig }) : null
          const atCrew = short ?? priceForMoverCrew({ move, mover: myCrew, config: pricingConfig })

          return {
            requestId: request.$id,
            requestStatus: request.status,
            expiresAt: request.expiresAt,
            move: {
              id: move.$id,
              handle: move.handle,
              moveType: move.moveType,
              moveCategory: move.moveCategory,
              status: move.status,
              // Pickup
              pickupLocation: move.pickupLocation,
              pickupStreetAddress: move.pickupStreetAddress,
              pickupLatitude: move.pickupLatitude,
              pickupLongitude: move.pickupLongitude,
              pickupFloorLevel: move.pickupFloorLevel,
              pickupElevator: move.pickupElevator,
              // Dropoff
              dropoffLocation: move.dropoffLocation,
              dropoffStreetAddress: move.dropoffStreetAddress,
              dropoffLatitude: move.dropoffLatitude,
              dropoffLongitude: move.dropoffLongitude,
              dropoffFloorLevel: move.dropoffFloorLevel,
              dropoffElevator: move.dropoffElevator,
              // Details
              homeType: move.homeType,
              totalItemCount: move.totalItemCount,
              estimatedPrice: move.estimatedPrice,
              finalPrice: move.finalPrice ?? null,
              priceBreakdown: move.priceBreakdown ?? null,
              // The move's own currency (plan currency/0); euro for an older row.
              currency: moveCurrency(move as { currency?: unknown }),
              // What the driver earns: net after the platform fee (plan 7).
              payout: atCrew ? atCrew.payout : moverPayoutEur(
                {
                  estimatedPrice: move.estimatedPrice as number | null,
                  finalPrice: move.finalPrice as number | null,
                  priceBreakdown: move.priceBreakdown as string | null,
                },
                pricingConfig,
              ),
              additionalServices: move.additionalServices || [],
              packingServiceLevel: move.packingServiceLevel ?? null,
              // Materials to bring (BACKLOG 24; slugs, the app sends them too).
              packingMaterials: asTextArray(move.packingMaterials),
              contactNotes: move.contactNotes,
              crewSize: move.crewSize,
              extraHelpers: move.extraHelpers ?? 0,
              // The mover's own crew, driver included: the payout above is for it.
              moverCrewSize: moverCrew,
              // A smaller crew's job (plan crew/3): their crew, the minimum, the premium.
              shortCrewOffer: short?.shortCrew ? { ...short.shortCrew, total: short.total, payout: short.payout } : null,
              moveDate: move.moveDate,
              arrivalWindow: move.arrivalWindow,
              routeDistanceMeters: move.routeDistanceMeters,
              routeDurationSeconds: move.routeDurationSeconds,
              coverPhotoId: move.coverPhotoId || null,
              galleryPhotoIds: move.galleryPhotoIds || [],
              createdAt: move.$createdAt,
            },
          }
        } catch {
          return null
        }
      })
    )

    return NextResponse.json({
      moves: movesWithDetails.filter(Boolean),
      total: moveRequests.total,
    })
  } catch (error) {
    console.error('Error fetching available moves:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
