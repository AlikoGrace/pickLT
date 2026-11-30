import { getTranslations } from '@/lib/i18n-server'
import { moveCurrency } from '@/lib/currency'
import { getSessionUserId } from '@/lib/auth-session'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { moverUserIdFromProfile, relId, writeNotification } from '@/lib/notify'
import { paymentPermissions } from '@/lib/doc-permissions'
import { markReconfirmRequiredForMover } from '@/lib/vehicle-repo'
import { wipeAfterMoveEnded, type PositionDb } from '@/lib/mover-position-server'
import { touchWorkDayForMove, type WorkHoursDb } from '@/lib/work-hours-server'
import { Query, ID } from 'node-appwrite'
import { NextRequest, NextResponse } from 'next/server'

/**
 * POST /api/moves/confirm-payment
 * Client confirms they have paid the mover.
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

    // Get the move
    const move = await databases.getDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId
    )

    // Verify the client owns this move
    const clientId = typeof move.clientId === 'string' ? move.clientId : move.clientId?.$id
    if (clientId !== userId) {
      return NextResponse.json({ error: t('errors:move.notAuthorized') }, { status: 403 })
    }

    // Move must be in awaiting_payment status
    if (move.status !== 'awaiting_payment') {
      return NextResponse.json(
        { error: t('errors:payment.notAwaiting') },
        { status: 400 }
      )
    }

    // The assigned mover's auth id, for the payment row's grants.
    // `move.moverProfileId` is a mover_profiles $id, not an auth id.
    const assignedMoverProfileId = relId(move.moverProfileId)
    const assignedMoverUserId = assignedMoverProfileId
      ? await moverUserIdFromProfile(assignedMoverProfileId)
      : null

    // Find the pending payment for this move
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
        // Paying client + assigned mover.
        paymentPermissions(userId, assignedMoverUserId)
      )
    }

    // Update client confirmation
    await databases.updateDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.PAYMENTS,
      payment.$id,
      { clientConfirmedAt: new Date().toISOString() }
    )

    // Check if mover has also confirmed
    const moverConfirmed = !!payment.moverConfirmedAt
    if (moverConfirmed) {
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
      const moverProfileId = assignedMoverProfileId
      if (moverProfileId) {
        try {
          const profile = await databases.getDocument(
            APPWRITE.DATABASE_ID,
            APPWRITE.COLLECTIONS.MOVER_PROFILES,
            moverProfileId
          )
          await databases.updateDocument(
            APPWRITE.DATABASE_ID,
            APPWRITE.COLLECTIONS.MOVER_PROFILES,
            moverProfileId,
            { totalMoves: (profile.totalMoves || 0) + 1 }
          )
        } catch {
          // Non-critical — don't fail the request
        }

        // Master D12: the move is truly complete here too (the mover confirmed
        // first), so a rental driver must re-confirm SAME/CHANGE before the
        // next one. Best-effort, and independent of the counter write above.
        await markReconfirmRequiredForMover(databases, moverProfileId, { moveId, handle: move.handle ?? null })
      }

      // Notify the client their move is complete.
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
      })
    }

    return NextResponse.json({
      success: true,
      paymentStatus: 'pending',
      message: t('booking:payment.clientConfirmed.success'),
    })
  } catch (error) {
    console.error('POST /api/moves/confirm-payment error:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
