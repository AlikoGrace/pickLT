import { getTranslations } from '@/lib/i18n-server'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { isErrorResponse, requireMoverProfile } from '@/lib/mover-auth'
import { relId, writeNotification } from '@/lib/notify'
import { MOVE_STATUS_HISTORY_PERMISSIONS, movePermissions } from '@/lib/doc-permissions'
import { RELEASED_STATUS, WITHDRAWABLE_STATUSES } from '@/lib/mover-release'
import { ID } from 'node-appwrite'
import { NextRequest, NextResponse } from 'next/server'

/**
 * POST /api/mover/withdraw-scheduled-move
 *
 * The assigned mover withdraws from a scheduled move. The web port of the
 * Appwrite `withdrawscheduledmove` function (the mover app's "Withdraw"); keep
 * the two in step. The move is unassigned and returned to `booked` so another
 * mover can accept it, the withdrawing mover loses read access to it, and the
 * client is told.
 *
 * Like the function, it needs a mover profile but not a verified one: a
 * suspended driver must still be able to hand back a job they cannot do.
 *
 * Body: { moveId: string }
 */
export async function POST(request: NextRequest) {
  const { t } = await getTranslations()
  try {
    const auth = await requireMoverProfile()
    if (isErrorResponse(auth)) return auth
    const { userId, moverProfile } = auth

    let body: { moveId?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }
    const moveId = typeof body.moveId === 'string' ? body.moveId : ''
    if (!moveId) {
      return NextResponse.json({ error: 'moveId is required' }, { status: 400 })
    }

    const { databases } = createAdminClient()

    const move = await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId)

    if (relId(move.moverProfileId) !== moverProfile.$id) {
      return NextResponse.json({ error: t('errors:move.notAssigned'), fnCode: 'move.notAssigned' }, { status: 403 })
    }
    if (!WITHDRAWABLE_STATUSES.includes(move.status as string)) {
      return NextResponse.json(
        { error: t('errors:move.withdrawTooLate'), fnCode: 'move.cannotWithdraw' },
        { status: 400 }
      )
    }

    const fromStatus = move.status as string
    // Appwrite REPLACES the permission array, so unassigning re-emits the
    // client-only set: a mover who walked away must not keep reading the
    // customer's address. Unresolvable client: leave the permissions alone.
    const clientId = relId(move.clientId)
    await databases.updateDocument(
      APPWRITE.DATABASE_ID,
      APPWRITE.COLLECTIONS.MOVES,
      moveId,
      { moverProfileId: null, status: RELEASED_STATUS },
      clientId ? movePermissions(clientId) : undefined
    )

    await databases
      .createDocument(
        APPWRITE.DATABASE_ID,
        APPWRITE.COLLECTIONS.MOVE_STATUS_HISTORY,
        ID.unique(),
        {
          moveId,
          fromStatus,
          toStatus: RELEASED_STATUS,
          changedBy: userId,
          changedAt: new Date().toISOString(),
          note: 'Mover withdrew from scheduled move',
        },
        MOVE_STATUS_HISTORY_PERMISSIONS
      )
      .catch((e) => console.error('withdraw-scheduled-move: status history failed:', e))

    // Tell the client their mover withdrew (the move goes back to the pool).
    if (clientId) {
      await writeNotification({
        userId: clientId,
        type: 'move_cancelled',
        title: 'Mover Withdrew',
        body: 'Your mover withdrew. We are finding you another mover.',
        data: { moveId, handle: move.handle, status: RELEASED_STATUS },
        i18n: { key: 'status.moverWithdrew', params: { handle: move.handle ?? '' } },
      })
    }

    return NextResponse.json({ success: true, ok: true, moveId })
  } catch (error) {
    console.error('POST /api/mover/withdraw-scheduled-move error:', error)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
