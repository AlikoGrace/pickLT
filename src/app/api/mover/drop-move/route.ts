import { getTranslations } from '@/lib/i18n-server'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { isErrorResponse, requireMoverProfile } from '@/lib/mover-auth'
import { relId, writeNotification } from '@/lib/notify'
import { MOVE_STATUS_HISTORY_PERMISSIONS, movePermissions } from '@/lib/doc-permissions'
import { wipeAfterMoveEnded, type PositionDb } from '@/lib/mover-position-server'
import { touchWorkDayForMove, type WorkHoursDb } from '@/lib/work-hours-server'
import { QUEUE_UNDERWAY, RELEASABLE_STATUSES, RELEASED_STATUS, queuedBehindUpdates, type HeldMove } from '@/lib/mover-release'
import { ExecutionMethod, ID, Query } from 'node-appwrite'
import { NextRequest, NextResponse } from 'next/server'

/**
 * POST /api/mover/drop-move
 *
 * The assigned mover drops an accepted instant move (BACKLOG item 5). The web
 * port of the mover path of the Appwrite `cancelmove` function, which is what
 * the mover app's "Drop this job" calls; keep the two in step.
 *
 * Not a cancellation: the client still wants their move, so it is unassigned,
 * returned to `booked` and re-broadcast to other movers. This mover's request
 * turns `cancelled`, which keeps `broadcastmoverequest` from offering the job
 * straight back to them.
 *
 * Body: { moveId: string, reason?: string }
 */
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  try {
    const auth = await requireMoverProfile()
    if (isErrorResponse(auth)) return auth
    const { userId, moverProfile } = auth

    let body: { moveId?: unknown; reason?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }
    const moveId = typeof body.moveId === 'string' ? body.moveId : ''
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : ''
    if (!moveId) {
      return NextResponse.json({ error: 'moveId is required' }, { status: 400 })
    }

    const { databases, functions } = createAdminClient()
    const DB = APPWRITE.DATABASE_ID
    const COL = APPWRITE.COLLECTIONS

    const [move, pending] = await Promise.all([
      databases.getDocument(DB, COL.MOVES, moveId),
      // `accepted` as well as `pending`: this mover's own accepted request has
      // to be retired too, or the job goes back in the pool still carrying a
      // live acceptance.
      databases
        .listDocuments(DB, COL.MOVE_REQUESTS, [
          Query.equal('moveId', moveId),
          Query.equal('status', ['pending', 'accepted']),
          Query.limit(50),
        ])
        .catch(() => ({ documents: [] as { $id: string }[] })),
    ])

    if (relId(move.moverProfileId) !== moverProfile.$id) {
      return NextResponse.json({ error: t('errors:move.notAssigned'), fnCode: 'move.notAuthorized' }, { status: 403 })
    }
    if (!RELEASABLE_STATUSES.includes(move.status as string)) {
      return NextResponse.json(
        { error: t('web:mover.dropJob.tooLate.error'), fnCode: 'move.notCancellableMover' },
        { status: 400 }
      )
    }

    const fromStatus = move.status as string
    const handle = (move.handle as string | undefined) ?? null
    const clientId = relId(move.clientId)

    // Flip the move first and on its own: it is the write both apps' realtime
    // subscriptions wait on. Appwrite REPLACES the permission array, so the
    // dropping mover's read goes with it (back to the client-only set). If the
    // client is unresolvable, leave the permissions alone rather than blanking
    // the owner's access.
    await databases.updateDocument(
      DB,
      COL.MOVES,
      moveId,
      {
        status: RELEASED_STATUS,
        moverProfileId: null,
        ...(fromStatus === 'mover_accepted' ? { moverQueuedBehind: false } : {}),
      },
      clientId ? movePermissions(clientId) : undefined
    )

    await Promise.all([
      // Offline and on no other job: their last position goes (plan legal/2).
      wipeAfterMoveEnded(databases as unknown as PositionDb, move as { $id: string; moverProfileId?: unknown }, RELEASED_STATUS, Date.now()),
      // Working time stops unless online or on another job (plan legal/9).
      touchWorkDayForMove(databases as unknown as WorkHoursDb, move as { $id: string; moverProfileId?: unknown }, RELEASED_STATUS),
      // Clients queued behind this job are no longer behind it.
      syncQueuedBehind(databases, moverProfile.$id, moveId),
      ...pending.documents.map((r) =>
        databases
          .updateDocument(DB, COL.MOVE_REQUESTS, r.$id, { status: 'cancelled' })
          .catch((e) => console.error(`drop-move: request ${r.$id} not cancelled:`, e))
      ),
      databases
        .createDocument(
          DB,
          COL.MOVE_STATUS_HISTORY,
          ID.unique(),
          {
            moveId,
            fromStatus,
            toStatus: RELEASED_STATUS,
            changedBy: userId,
            changedAt: new Date().toISOString(),
            note: reason || 'Released by mover, returned to the available pool',
          },
          MOVE_STATUS_HISTORY_PERMISSIONS
        )
        .catch((e) => console.error('drop-move: status history failed:', e)),
      clientId
        ? writeNotification({
            userId: clientId,
            type: 'move_cancelled',
            title: 'Finding you another mover',
            body: handle
              ? `Your mover had to drop move ${handle}. We're offering it to other movers nearby.`
              : "Your mover had to drop your move. We're offering it to other movers nearby.",
            data: { moveId, handle: move.handle, status: RELEASED_STATUS, released: true },
            i18n: {
              key: 'cancel.reassigning',
              ...(handle ? { bodyKey: 'cancel.reassigning.bodyWithHandle' } : {}),
              params: { handle: handle ?? '' },
            },
          })
        : Promise.resolve(),
      rebroadcast(functions, moveId),
    ])

    return NextResponse.json({
      success: true,
      moveId,
      role: 'mover',
      status: RELEASED_STATUS,
      released: true,
      cancelledRequests: pending.documents.length,
    })
  } catch (error) {
    console.error('POST /api/mover/drop-move error:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}

type AdminDb = ReturnType<typeof createAdminClient>['databases']
type AdminFunctions = ReturnType<typeof createAdminClient>['functions']

/** Restate `moverQueuedBehind` across what this mover still holds. Fail-open. */
async function syncQueuedBehind(databases: AdminDb, moverProfileId: string, endedMoveId: string): Promise<void> {
  try {
    const held = await databases.listDocuments(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, [
      Query.equal('moverProfileId', moverProfileId),
      Query.equal('status', ['mover_accepted', ...QUEUE_UNDERWAY]),
      Query.limit(50),
    ])
    const updates = queuedBehindUpdates(held.documents as unknown as HeldMove[], endedMoveId)
    await Promise.all(
      updates.map((u) =>
        databases
          .updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, u.id, { moverQueuedBehind: u.moverQueuedBehind })
          .catch((e) => console.error(`drop-move: queued-behind ${u.id} not updated:`, e))
      )
    )
  } catch (e) {
    console.error(`drop-move: queued-behind sync failed for ${moverProfileId}:`, e)
  }
}

/**
 * Put the job back in front of other movers through `broadcastmoverequest`,
 * asynchronously so the mover is not held on the fan-out. A failure leaves the
 * move `booked` with no mover, which the expiry sweeper and the client's own
 * re-broadcast path can still recover. Never throws.
 */
async function rebroadcast(functions: AdminFunctions, moveId: string): Promise<void> {
  const functionId = APPWRITE.FUNCTIONS.BROADCAST_MOVE_REQUEST
  if (!functionId) {
    console.error('drop-move: NEXT_PUBLIC_FUNCTION_BROADCAST_MOVE_REQUEST is not set; move released but not re-broadcast')
    return
  }
  try {
    await functions.createExecution({
      functionId,
      body: JSON.stringify({ moveId }),
      async: true,
      xpath: '/',
      method: ExecutionMethod.POST,
    })
  } catch (e) {
    console.error(`drop-move: re-broadcast failed for ${moveId}:`, e)
  }
}
