import { getTranslations } from '@/lib/i18n-server'
import { moveCurrency } from '@/lib/currency'
import { getSessionUserId } from '@/lib/auth-session'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE, PLATFORM_TZ } from '@/lib/constants'
import { startGate } from '@/lib/mover-gates'
import { acceptedServiceDateFor, dailyCapCheck, loadVettingConfig } from '@/lib/mover-vetting'
import { writeDroppingUnknownAttributes } from '@/lib/appwrite-write'
import { relId, writeNotification, statusNotification } from '@/lib/notify'
import { paymentPermissions } from '@/lib/doc-permissions'
import { wipeAfterMoveEnded, type PositionDb } from '@/lib/mover-position-server'
import { touchWorkDayForMove, type WorkHoursDb } from '@/lib/work-hours-server'
import { arrivalGeofenceVerdict, type GeofenceDb } from '@/lib/arrival-geofence-server'
import type { GeofenceMove, GeofencePosition } from '@/lib/arrival-geofence'
import { Query, ID } from 'node-appwrite'
import { NextRequest, NextResponse } from 'next/server'

// Valid status transitions for moves (per BACKEND_ARCHITECTURE.md)
const VALID_TRANSITIONS: Record<string, string[]> = {
  accepted: ['mover_en_route'],
  mover_assigned: ['mover_en_route'],
  mover_accepted: ['mover_en_route'],
  mover_en_route: ['mover_arrived'],
  mover_arrived: ['loading'],
  loading: ['in_transit'],
  in_transit: ['arrived_destination'],
  arrived_destination: ['unloading'],
  unloading: ['awaiting_payment'],
  // awaiting_payment → completed is handled by the payment confirmation flow
}

// POST /api/mover/update-move-status — Update the status of an active move
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) {
      return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    }

    const body = await request.json()
    const { moveId, status } = body

    if (!moveId || !status) {
      return NextResponse.json({ error: 'moveId and status are required' }, { status: 400 })
    }

    const { databases } = createAdminClient()

    // Get mover profile for this user
    const profiles = await databases.listDocuments(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVER_PROFILES,
      [Query.equal('userId', [userId])]
    )
    const moverProfile = profiles.documents[0]
    if (!moverProfile) {
      return NextResponse.json({ error: t('errors:mover.profileNotFound') }, { status: 404 })
    }

    // Require verified mover to update move status
    if (moverProfile.verificationStatus !== 'verified') {
      return NextResponse.json(
        { error: t('errors:mover.notVerified') },
        { status: 403 }
      )
    }

    // Get the move document
    const move = await databases.getDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId
    )

    // Verify this mover is assigned to the move
    const moveMoverProfileId =
      typeof move.moverProfileId === 'string'
        ? move.moverProfileId
        : (move.moverProfileId as Record<string, string>)?.$id || null
    if (moveMoverProfileId !== moverProfile.$id) {
      return NextResponse.json({ error: t('errors:move.notAssigned') }, { status: 403 })
    }

    // Validate status transition
    const allowedNext = VALID_TRANSITIONS[move.status as string]
    if (!allowedNext || !allowedNext.includes(status)) {
      return NextResponse.json(
        // Two status slots, so a per-value family would have been 17 × 17.
        // The transition is developer diagnostics — the server log still has
        // both statuses — and the user needs the outcome, not the enum pair.
        { error: t('errors:move.invalidTransition') },
        { status: 400 }
      )
    }

    // Server-side arrival geofence (BACKLOG item 4): the two arrivals need
    // the mover's stored position to be fresh, not mocked and near the address
    // on the move. Missing coordinates fail open (logged). Escape hatch:
    // SERVER_GEOFENCE_ENFORCED=false or platform_config.server_geofence.
    const geofence = await arrivalGeofenceVerdict(databases as unknown as GeofenceDb, {
      moveId,
      newStatus: status,
      move: move as GeofenceMove,
      profile: moverProfile as GeofencePosition,
      nowMs: Date.now(),
    })
    if (!geofence.ok) {
      return NextResponse.json(
        // i18n-keys: errors:move.notAtPickup, errors:move.notAtDropoff,
        // i18n-keys: errors:move.positionStale, errors:move.mockedLocation
        { error: t(`errors:${geofence.fnCode}`), fnCode: geofence.fnCode },
        { status: 403 }
      )
    }

    // Leaving `mover_assigned` starts a job that was pinned to this mover
    // without an accept route, so it takes the accept gate here (master D4).
    // Every later transition is a move already under way and stays ungated.
    // The vetting settings are only needed for that one transition (plan legal/7).
    const vettingConfig = move.status === 'mover_assigned' ? await loadVettingConfig(databases) : null
    const start = startGate(move, moverProfile, Date.now(), PLATFORM_TZ, vettingConfig?.residenceGateFromMs ?? null)
    if (start.blocked) {
      const fnCode = start.fnCode ?? 'mover.vehicleNotReady'
      return NextResponse.json(
        // i18n-keys: errors:mover.vehicleNotReady, errors:fees.restricted,
        // i18n-keys: errors:mover.residenceNotVerified, errors:mover.residenceExpired
        { error: t(`errors:${fnCode}`), fnCode },
        { status: 403 }
      )
    }
    // Taking the job counts against the daily cap of a driver without a
    // verified certificate (V2), exactly as an accept route would.
    if (start.taking && vettingConfig) {
      const cap = await dailyCapCheck(databases, moverProfile, vettingConfig, Date.now(), PLATFORM_TZ, moveId)
      if (!cap.ok) {
        return NextResponse.json(
          { error: t('errors:mover.dailyCapReached'), fnCode: 'mover.dailyCapReached' },
          { status: 403 }
        )
      }
    }

    // Prevent starting a route before the scheduled move date
    if (move.status === 'mover_accepted' && status === 'mover_en_route' && move.moveDate) {
      const today = new Date()
      const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate())
      const moveDateObj = new Date(move.moveDate as string)
      const moveDateOnly = new Date(moveDateObj.getFullYear(), moveDateObj.getMonth(), moveDateObj.getDate())
      if (moveDateOnly > todayDate) {
        return NextResponse.json(
          { error: t('errors:move.tooEarly') },
          { status: 400 }
        )
      }
    }

    // Update the move status
    const updateData: Record<string, unknown> = { status }
    // Vehicle snapshot (master D13) when the accept route never wrote one.
    if (start.vehicleId) updateData.vehicleId = start.vehicleId
    // The service day the job was taken: what the daily cap counts on.
    if (start.taking) updateData.acceptedServiceDate = acceptedServiceDateFor(Date.now(), PLATFORM_TZ)

    // If transitioning to awaiting_payment, create a payment record
    if (status === 'awaiting_payment') {
      const finalPrice = body.finalPrice || move.estimatedPrice || 0

      // Update finalPrice on the move
      updateData.finalPrice = finalPrice

      // Create payment record (non-blocking — don't let this fail the status update)
      // Both confirm-payment endpoints will also create one if this fails
      try {
        await databases.createDocument(
          APPWRITE.DATABASE_ID,
          APPWRITE.COLLECTIONS.PAYMENTS,
          ID.unique(),
          {
            moveId: moveId,
            amount: finalPrice,
            // The currency the move was priced in (plan currency/0).
            currency: moveCurrency(move as { currency?: unknown }),
            status: 'pending',
            // Record how the move actually settles — card moves were being logged as cash (T7 parity fix).
            paymentMethod: (move.paymentMethod as string) || 'cash',
          },
          // Both parties settle against this record. `userId` is the mover's
          // own auth id (session subject); the payer comes off the move.
          paymentPermissions(relId(move.clientId), userId)
        )
      } catch (paymentErr) {
        console.error('Failed to create payment record (will be created on confirm):', paymentErr)
      }
    }

    await writeDroppingUnknownAttributes(
      updateData,
      (data) => databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId, data),
      'update-move-status',
    )

    // The job is over: an offline mover with no other job may no longer be
    // located (plan legal/2, P2.2). Never throws.
    await wipeAfterMoveEnded(databases as unknown as PositionDb, move as { $id: string; moverProfileId?: unknown }, String(updateData.status ?? ''), Date.now())
    // Working time starts or stops with the job (plan legal/9). Never throws.
    await touchWorkDayForMove(databases as unknown as WorkHoursDb, move as { $id: string; moverProfileId?: unknown }, String(updateData.status ?? ''))

    // No D12 hook here: `completed` is not reachable through this route. It is hooked in both confirm-payment routes.

    // Notify the client of the status change (pushable statuses fan out an OS
    // push via sendpush; granular in-progress steps stay silent).
    const clientId = relId(move.clientId)
    const notif = statusNotification(status as string)
    if (clientId && notif) {
      await writeNotification({
        userId: clientId,
        type: notif.type,
        title: notif.title,
        body: notif.body,
        data: { moveId, handle: move.handle, status },
        i18n: { key: notif.i18nKey, params: { handle: move.handle ?? '' } },
      })
    }

    return NextResponse.json({ success: true, moveId, status })
  } catch (error) {
    console.error('Error updating move status:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
