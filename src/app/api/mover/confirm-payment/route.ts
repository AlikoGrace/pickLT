import { getTranslations } from '@/lib/i18n-server'
import { moveCurrency } from '@/lib/currency'
import { getSessionUserId } from '@/lib/auth-session'
import { deviceGateRefusal } from '@/lib/device-gate'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { relId, writeNotification } from '@/lib/notify'
import { paymentPermissions } from '@/lib/doc-permissions'
import { markReconfirmRequired } from '@/lib/vehicle-repo'
import { wipeAfterMoveEnded, type PositionDb } from '@/lib/mover-position-server'
import { touchWorkDayForMove, type WorkHoursDb } from '@/lib/work-hours-server'
import { Query, ID } from 'node-appwrite'
import { NextRequest, NextResponse } from 'next/server'

/**
 * POST /api/mover/confirm-payment
 * Mover confirms they have received the payment from the client.
 * Body: { moveId: string }
 *
 * If both client and mover have confirmed, the payment is marked as completed,
 * the move transitions to 'completed', and mover stats are updated.
 */
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) {
      return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    }

    const { moveId } = await request.json()
    if (!moveId) {
      return NextResponse.json({ error: 'moveId is required' }, { status: 400 })
    }

    const { databases } = createAdminClient()

    // Get mover profile
    const profiles = await databases.listDocuments(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVER_PROFILES,
      [Query.equal('userId', [userId])]
    )
    const moverProfile = profiles.documents[0]
    if (!moverProfile) {
      return NextResponse.json({ error: t('errors:mover.profileNotFound') }, { status: 404 })
    }

    // Require verified mover to confirm payment
    if (moverProfile.verificationStatus !== 'verified') {
      return NextResponse.json(
        { error: t('errors:mover.notVerified') },
        { status: 403 }
      )
    }

    // Get the move
    const move = await databases.getDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId
    )

    // Verify this mover is assigned to the move
    const moveMoverProfileId = typeof move.moverProfileId === 'string'
      ? move.moverProfileId
      : move.moverProfileId?.$id
    if (moveMoverProfileId !== moverProfile.$id) {
      return NextResponse.json({ error: t('errors:move.notAssigned') }, { status: 403 })
    }

    // Money is confirmed from a trusted phone or browser only (plan legal/8).
    const deviceRefusal = await deviceGateRefusal(databases, request, userId, 'confirm-payment', t('errors:device.notTrusted'))
    if (deviceRefusal) return deviceRefusal

    // Move must be in awaiting_payment status
    if (move.status !== 'awaiting_payment') {
      return NextResponse.json(
        // `(current: {{status}})` dropped a translated status label into a
        // parenthesis; see `accept-move/route.ts` for why the slot went away
        // rather than becoming a 17-key family.
        { error: t('errors:payment.notAwaiting') },
        { status: 400 }
      )
    }

    // Find the pending payment for this move (or any payment)
    let payments = await databases.listDocuments(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.PAYMENTS,
      [
        Query.equal('moveId', [moveId]),
        Query.equal('status', ['pending']),
        Query.limit(1),
      ]
    )

    // If no pending payment exists, create one now
    // (the payment record creation in update-move-status may have failed)
    let payment = payments.documents[0]
    if (!payment) {
      const finalPrice = move.finalPrice || move.estimatedPrice || 0
      payment = await databases.createDocument(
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
        // Paying client + assigned mover. `userId` is this mover's auth id.
        paymentPermissions(relId(move.clientId), userId)
      )
    }

    // Update mover confirmation
    await databases.updateDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.PAYMENTS,
      payment.$id,
      { moverConfirmedAt: new Date().toISOString() }
    )

    // Check if client has also confirmed
    const clientConfirmed = !!payment.clientConfirmedAt
    if (clientConfirmed) {
      // Both confirmed — complete the payment and the move
      await databases.updateDocument(
        APPWRITE.DATABASE_ID,
        APPWRITE.COLLECTIONS.PAYMENTS,
        payment.$id,
        { status: 'completed' }
      )

      // Complete the move
      await databases.updateDocument(
        APPWRITE.DATABASE_ID,
        APPWRITE.COLLECTIONS.MOVES,
        moveId,
        {
          status: 'completed',
          completedAt: new Date().toISOString(),
          paidAt: new Date().toISOString(),
          finalPrice: payment.amount,
        }
      )

      // The job is over: an offline mover with no other job may no longer be
      // located (plan legal/2, P2.2). Never throws.
      await wipeAfterMoveEnded(databases as unknown as PositionDb, move as { $id: string; moverProfileId?: unknown }, 'completed', Date.now())
      // Working time starts or stops with the job (plan legal/9). Never throws.
      await touchWorkDayForMove(databases as unknown as WorkHoursDb, move as { $id: string; moverProfileId?: unknown }, 'completed')

      // Increment mover's totalMoves
      try {
        await databases.updateDocument(
          APPWRITE.DATABASE_ID,
          APPWRITE.COLLECTIONS.MOVER_PROFILES,
          moverProfile.$id,
          { totalMoves: (moverProfile.totalMoves || 0) + 1 }
        )
      } catch {
        // Non-critical
      }

      // Master D12: the move is truly complete here, so a rental driver must
      // re-confirm SAME/CHANGE before the next one. Best-effort.
      await markReconfirmRequired(databases, moverProfile, { moveId, handle: move.handle ?? null })

      // Notify the client their move is complete.
      const clientId = relId(move.clientId)
      if (clientId) {
        await writeNotification({
          userId: clientId,
          type: 'move_completed',
          title: 'Move Completed',
          body: 'Your move has been completed! Please leave a review.',
          data: { moveId, handle: move.handle, status: 'completed' },
          i18n: { key: 'status.completed', params: { handle: move.handle ?? '' } },
        })
      }

      return NextResponse.json({
        success: true,
        paymentStatus: 'completed',
        moveStatus: 'completed',
        moveCompleted: true,
      })
    }

    return NextResponse.json({
      success: true,
      paymentStatus: 'pending',
      message: t('booking:payment.moverConfirmed.success'),
    })
  } catch (error) {
    console.error('POST /api/mover/confirm-payment error:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
