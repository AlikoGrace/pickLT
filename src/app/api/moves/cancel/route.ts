import { moveStatusLabel } from '@/lib/move-status-label'
import { getTranslations } from '@/lib/i18n-server'
import { getSessionUserId } from '@/lib/auth-session'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { moverUserIdFromProfile, relId, writeNotification } from '@/lib/notify'
import { MOVE_STATUS_HISTORY_PERMISSIONS } from '@/lib/doc-permissions'
import { wipeAfterMoveEnded, type PositionDb } from '@/lib/mover-position-server'
import { touchWorkDayForMove, type WorkHoursDb } from '@/lib/work-hours-server'
import { ID, Query } from 'node-appwrite'
import { NextRequest, NextResponse } from 'next/server'

// Statuses from which the client is allowed to cancel. Must stay in lockstep
// with the Appwrite `cancelmove` function (the mobile app's cancel path) —
// cancel is permitted from booking through the moment items start moving.
// Once items are `in_transit` (or beyond), cancel is no longer offered.
const CANCELLABLE_STATUSES = [
  'draft',
  'booked',
  'pending_payment',
  'paid',
  'awaiting_payment',
  'mover_assigned',
  'mover_accepted',
  'mover_en_route',
  'mover_arrived',
  'loading',
]

// POST /api/moves/cancel — Cancel a move on behalf of the client
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) {
      return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    }

    const body = await request.json()
    const { moveId } = body

    if (!moveId) {
      return NextResponse.json({ error: 'moveId is required' }, { status: 400 })
    }

    const { databases } = createAdminClient()

    // Fetch the move document
    const move = await databases.getDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId
    )

    // Verify the requesting user owns this move
    const clientId = typeof move.clientId === 'string' ? move.clientId : move.clientId?.$id
    if (clientId !== userId) {
      return NextResponse.json({ error: t('errors:auth.forbidden') }, { status: 403 })
    }

    // Verify the move is in a cancellable state
    if (!CANCELLABLE_STATUSES.includes(move.status)) {
      // Never leak a raw enum token like "mover_en_route" into the message.
      //
      // Two whole sentences rather than one sentence with an "its current
      // stage" fragment slotted into it (`5.glossary.md` §7). A translated
      // fragment cannot carry the case German and Polish demand of the noun
      // after "while it is", nor the suffix Turkish demands, so the fallback
      // has to be a sentence that never had a slot in the first place. The
      // named-stage sentence keeps its `{{stage}}` placeholder — that one is
      // filled with a status label the catalog owns, and it is the whole
      // grammatical object of the clause, not a piece of one.
      const stage = moveStatusLabel(t, move.status)
      const knownStage = stage !== '' && stage !== move.status
      return NextResponse.json(
        {
          error: knownStage
            ? t('errors:move.notCancellable', { stage })
            : t('errors:move.notCancellableUnknownStage'),
        },
        { status: 400 }
      )
    }

    // Update the move status to cancelled_by_client
    const fromStatus = move.status
    await databases.updateDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId,
      { status: 'cancelled_by_client' }
    )

    // The job is over: an offline mover with no other job may no longer be
    // located (plan legal/2, P2.2). Never throws.
    await wipeAfterMoveEnded(databases as unknown as PositionDb, move as { $id: string; moverProfileId?: unknown }, 'cancelled_by_client', Date.now())
    // Working time starts or stops with the job (plan legal/9). Never throws.
    await touchWorkDayForMove(databases as unknown as WorkHoursDb, move as { $id: string; moverProfileId?: unknown }, 'cancelled_by_client')

    // Status-history breadcrumb (mirrors the Appwrite `cancelmove` function).
    try {
      await databases.createDocument(
        APPWRITE.DATABASE_ID,
        APPWRITE.COLLECTIONS.MOVE_STATUS_HISTORY,
        ID.unique(),
        {
          moveId,
          fromStatus,
          toStatus: 'cancelled_by_client',
          changedBy: userId ?? 'unknown',
          changedAt: new Date().toISOString(),
          note: 'Cancelled by user',
        },
        // Deliberately empty: `move_status_history` is a server-only audit
        // trail that no client in any app reads.
        MOVE_STATUS_HISTORY_PERMISSIONS
      )
    } catch (err) {
      // Non-critical — the move itself is already cancelled.
      console.warn('Failed to write cancel status-history:', err)
    }

    // Notify the assigned mover so they stop heading to the pickup (fires an OS
    // push via the sendpush function). Critical once cancel is allowed while the
    // mover is en route. Best-effort — must not fail the cancel itself.
    const moverProfileId = relId(move.moverProfileId)
    if (moverProfileId) {
      const moverUserId = await moverUserIdFromProfile(moverProfileId)
      if (moverUserId) {
        await writeNotification({
          userId: moverUserId,
          type: 'move_cancelled',
          title: 'Move Cancelled',
          body: 'The client has cancelled this move.',
          data: { moveId, handle: move.handle, status: 'cancelled_by_client' },
          // `bodyWithHandle` only when there IS a handle — the handle-less
          // variant is a separate key, never a `{{handle}}` interpolated with
          // an empty string, which would leave "move ." in every locale.
          i18n: {
            key: 'cancel.byClient',
            ...(move.handle ? { bodyKey: 'cancel.byClient.bodyWithHandle' } : {}),
            params: { handle: move.handle ?? '' },
          },
        })
      }
    }

    // Also expire/decline any pending move_requests linked to this move
    try {
      const pendingRequests = await databases.listDocuments(
        APPWRITE.DATABASE_ID,
        APPWRITE.COLLECTIONS.MOVE_REQUESTS,
        [
          Query.equal('moveId', [moveId]),
          Query.equal('status', ['pending']),
        ]
      )

      await Promise.all(
        pendingRequests.documents.map((req) =>
          databases.updateDocument(
            APPWRITE.DATABASE_ID,
            APPWRITE.COLLECTIONS.MOVE_REQUESTS,
            req.$id,
            { status: 'expired' }
          )
        )
      )
    } catch (err) {
      // Non-critical — the move itself is already cancelled
      console.warn('Failed to expire related move requests:', err)
    }

    return NextResponse.json({ success: true, moveId, status: 'cancelled_by_client' })
  } catch (error) {
    console.error('Error cancelling move:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
