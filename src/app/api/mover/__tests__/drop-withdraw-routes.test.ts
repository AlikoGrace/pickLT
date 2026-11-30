import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * BACKLOG item 5: the web mover can step away from an accepted move, with the
 * same server behaviour as the mover app.
 *
 *   POST /api/mover/drop-move               the mover path of `cancelmove`
 *   POST /api/mover/withdraw-scheduled-move `withdrawscheduledmove`
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_MOVER_PROFILES = 'mover_profiles'
  process.env.APPWRITE_COLLECTION_MOVES = 'moves'
  process.env.APPWRITE_COLLECTION_MOVE_REQUESTS = 'move_requests'
  process.env.APPWRITE_COLLECTION_MOVE_STATUS_HISTORY = 'move_status_history'
  process.env.APPWRITE_COLLECTION_NOTIFICATIONS = 'notifications'
  process.env.NEXT_PUBLIC_FUNCTION_BROADCAST_MOVE_REQUEST = 'fn_broadcast'
})

type Doc = Record<string, any>

const h = vi.hoisted(() => ({
  profile: null as Doc | null,
  move: null as Doc | null,
  requests: [] as Doc[],
  held: [] as Doc[],
  notifications: [] as Doc[],
  wiped: [] as unknown[][],
  touched: [] as unknown[][],
}))

const db = vi.hoisted(() => ({
  getDocument: vi.fn(),
  listDocuments: vi.fn(),
  updateDocument: vi.fn(),
  createDocument: vi.fn(),
}))
const fns = vi.hoisted(() => ({ createExecution: vi.fn() }))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db, functions: fns }) }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/mover-auth', () => ({
  requireMoverProfile: async () =>
    h.profile
      ? { userId: 'auth_mover', moverProfile: h.profile }
      : NextResponse.json({ error: 'errors:auth.unauthorized' }, { status: 401 }),
  isErrorResponse: (r: unknown) => r instanceof NextResponse,
}))
vi.mock('@/lib/notify', () => ({
  relId: (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' ? ((v as Doc).$id ?? null) : null),
  writeNotification: async (n: Doc) => {
    h.notifications.push(n)
  },
}))
vi.mock('@/lib/mover-position-server', () => ({
  wipeAfterMoveEnded: async (...args: unknown[]) => {
    h.wiped.push(args)
  },
}))
vi.mock('@/lib/work-hours-server', () => ({
  touchWorkDayForMove: async (...args: unknown[]) => {
    h.touched.push(args)
    return null
  },
}))

import { POST as dropMove } from '../drop-move/route'
import { POST as withdrawMove } from '../withdraw-scheduled-move/route'

const req = (path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/mover/${path}`, { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  h.profile = { $id: 'mp_1', userId: 'auth_mover', verificationStatus: 'verified' }
  h.move = {
    $id: 'mv_1',
    handle: 'PL-123',
    status: 'mover_en_route',
    moveCategory: 'instant',
    clientId: 'auth_client',
    moverProfileId: 'mp_1',
  }
  h.requests = [
    { $id: 'rq_mine', moveId: 'mv_1', status: 'accepted', moverProfileId: 'mp_1' },
    { $id: 'rq_other', moveId: 'mv_1', status: 'pending', moverProfileId: 'mp_2' },
  ]
  h.held = []
  h.notifications = []
  h.wiped = []
  h.touched = []
  for (const f of [...Object.values(db), fns.createExecution]) f.mockReset()
  db.getDocument.mockImplementation(async (_db: string, col: string, id: string) => {
    if (col === 'moves' && h.move && id === h.move.$id) return { ...h.move }
    throw new Error('not found')
  })
  db.listDocuments.mockImplementation(async (_db: string, col: string) => {
    if (col === 'move_requests') return { documents: h.requests }
    if (col === 'moves') return { documents: h.held }
    throw new Error(`unexpected list of ${col}`)
  })
  db.updateDocument.mockResolvedValue({})
  db.createDocument.mockResolvedValue({})
  fns.createExecution.mockResolvedValue({})
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

const moveUpdate = () => db.updateDocument.mock.calls.find((c) => c[1] === 'moves' && c[2] === 'mv_1')

describe('POST /api/mover/drop-move', () => {
  it('needs a mover session', async () => {
    h.profile = null
    const res = await dropMove(req('drop-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(401)
    expect(db.updateDocument).not.toHaveBeenCalled()
  })

  it('needs a moveId', async () => {
    const res = await dropMove(req('drop-move', {}))
    expect(res.status).toBe(400)
  })

  it('refuses a mover who is not assigned to the move', async () => {
    h.move!.moverProfileId = 'mp_2'
    const res = await dropMove(req('drop-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(403)
    expect(db.updateDocument).not.toHaveBeenCalled()
    expect(fns.createExecution).not.toHaveBeenCalled()
  })

  it.each(['mover_arrived', 'loading', 'in_transit', 'awaiting_payment', 'completed', 'booked'])(
    'refuses at %s (the cut-off is arrival)',
    async (status) => {
      h.move!.status = status
      const res = await dropMove(req('drop-move', { moveId: 'mv_1' }))
      expect(res.status).toBe(400)
      expect((await res.json()).fnCode).toBe('move.notCancellableMover')
      expect(db.updateDocument).not.toHaveBeenCalled()
    }
  )

  it.each(['mover_assigned', 'mover_accepted', 'mover_en_route'])('releases the move at %s', async (status) => {
    h.move!.status = status
    const res = await dropMove(req('drop-move', { moveId: 'mv_1', reason: 'Mover dropped the job' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      success: true,
      moveId: 'mv_1',
      role: 'mover',
      status: 'booked',
      released: true,
      cancelledRequests: 2,
    })

    // Unassigned, back in the pool, client-only permissions.
    const upd = moveUpdate()!
    expect(upd[3]).toMatchObject({ status: 'booked', moverProfileId: null })
    expect('moverQueuedBehind' in upd[3]).toBe(status === 'mover_accepted')
    expect(upd[4]).toEqual(['read("user:auth_client")', 'delete("user:auth_client")'])
  })

  it('cancels every live request on the move, so the dropping mover is not offered it again', async () => {
    await dropMove(req('drop-move', { moveId: 'mv_1' }))
    const reqUpdates = db.updateDocument.mock.calls.filter((c) => c[1] === 'move_requests')
    expect(reqUpdates.map((c) => [c[2], c[3]])).toEqual([
      ['rq_mine', { status: 'cancelled' }],
      ['rq_other', { status: 'cancelled' }],
    ])
  })

  it('re-broadcasts asynchronously through broadcastmoverequest', async () => {
    await dropMove(req('drop-move', { moveId: 'mv_1' }))
    expect(fns.createExecution).toHaveBeenCalledTimes(1)
    expect(fns.createExecution.mock.calls[0][0]).toMatchObject({
      functionId: 'fn_broadcast',
      body: JSON.stringify({ moveId: 'mv_1' }),
      async: true,
    })
  })

  it('a failed re-broadcast does not fail the drop', async () => {
    fns.createExecution.mockRejectedValue(new Error('no scope'))
    const res = await dropMove(req('drop-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(200)
  })

  it('stops working time and the position for the original mover', async () => {
    await dropMove(req('drop-move', { moveId: 'mv_1' }))
    expect(h.touched).toHaveLength(1)
    expect(h.touched[0][1]).toMatchObject({ $id: 'mv_1', moverProfileId: 'mp_1' })
    expect(h.touched[0][2]).toBe('booked')
    expect(h.wiped).toHaveLength(1)
    expect(h.wiped[0][1]).toMatchObject({ $id: 'mv_1', moverProfileId: 'mp_1' })
    expect(h.wiped[0][2]).toBe('booked')
  })

  it('writes the history row and tells the client the move is being re-offered', async () => {
    await dropMove(req('drop-move', { moveId: 'mv_1', reason: 'Mover dropped the job' }))
    const hist = db.createDocument.mock.calls.find((c) => c[1] === 'move_status_history')!
    expect(hist[3]).toMatchObject({
      moveId: 'mv_1',
      fromStatus: 'mover_en_route',
      toStatus: 'booked',
      changedBy: 'auth_mover',
      note: 'Mover dropped the job',
    })
    expect(hist[4]).toEqual([])
    expect(h.notifications).toHaveLength(1)
    expect(h.notifications[0]).toMatchObject({
      userId: 'auth_client',
      type: 'move_cancelled',
      data: { moveId: 'mv_1', status: 'booked', released: true },
      i18n: { key: 'cancel.reassigning', bodyKey: 'cancel.reassigning.bodyWithHandle', params: { handle: 'PL-123' } },
    })
  })

  it('releases clients queued behind the dropped job', async () => {
    h.held = [
      { $id: 'mv_1', status: 'mover_en_route' },
      { $id: 'mv_q', status: 'mover_accepted', moverQueuedBehind: true },
    ]
    await dropMove(req('drop-move', { moveId: 'mv_1' }))
    const q = db.updateDocument.mock.calls.find((c) => c[1] === 'moves' && c[2] === 'mv_q')
    expect(q?.[3]).toEqual({ moverQueuedBehind: false })
  })
})

describe('POST /api/mover/withdraw-scheduled-move', () => {
  beforeEach(() => {
    h.move!.moveCategory = 'scheduled'
    h.move!.status = 'mover_accepted'
  })

  it('needs a mover session', async () => {
    h.profile = null
    const res = await withdrawMove(req('withdraw-scheduled-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(401)
  })

  it('refuses a mover who is not assigned', async () => {
    h.move!.moverProfileId = 'mp_2'
    const res = await withdrawMove(req('withdraw-scheduled-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(403)
    expect(db.updateDocument).not.toHaveBeenCalled()
  })

  it('refuses once the route has started', async () => {
    h.move!.status = 'mover_en_route'
    const res = await withdrawMove(req('withdraw-scheduled-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(400)
    expect(db.updateDocument).not.toHaveBeenCalled()
  })

  it('works for an unverified mover too, like the function', async () => {
    h.profile!.verificationStatus = 'suspended'
    const res = await withdrawMove(req('withdraw-scheduled-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(200)
  })

  it('unassigns, drops the mover read, writes history and tells the client', async () => {
    const res = await withdrawMove(req('withdraw-scheduled-move', { moveId: 'mv_1' }))
    expect(res.status).toBe(200)
    const upd = moveUpdate()!
    expect(upd[3]).toEqual({ moverProfileId: null, status: 'booked' })
    expect(upd[4]).toEqual(['read("user:auth_client")', 'delete("user:auth_client")'])
    const hist = db.createDocument.mock.calls.find((c) => c[1] === 'move_status_history')!
    expect(hist[3]).toMatchObject({ fromStatus: 'mover_accepted', toStatus: 'booked', note: 'Mover withdrew from scheduled move' })
    expect(h.notifications[0]).toMatchObject({ userId: 'auth_client', i18n: { key: 'status.moverWithdrew' } })
    // Scheduled withdrawal does not re-broadcast (same as the function).
    expect(fns.createExecution).not.toHaveBeenCalled()
  })
})
