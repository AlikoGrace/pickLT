import { beforeEach, describe, expect, it, vi } from 'vitest'

// Web port of pickltmover feb41b0 (BACKLOG 10a): a fee restriction that takes
// the driver offline also removes their stored position, unless on a job.

vi.mock('@/lib/constants', () => ({
  APPWRITE: {
    DATABASE_ID: 'db',
    COLLECTIONS: { MOVER_PROFILES: 'profiles', MOVES: 'moves', MOVER_LOCATIONS: 'locations' },
  },
  PLATFORM_TZ: 'Europe/Berlin',
}))
vi.mock('node-appwrite', () => ({
  ID: { unique: () => 'new_id' },
  Permission: { read: (r: string) => `read(${r})` },
  Role: { user: (id: string) => `user:${id}` },
  Query: {
    equal: (k: string, v: unknown) => `equal(${k},${String(v)})`,
    limit: (n: number) => `limit(${n})`,
    orderAsc: (k: string) => `orderAsc(${k})`,
    orderDesc: (k: string) => `orderDesc(${k})`,
    cursorAfter: (id: string) => `cursorAfter(${id})`,
  },
  Client: class {},
  Databases: class {},
  Storage: class {},
  Users: class {},
}))

import { MOVER_LEDGER_COLLECTION, recomputeFeeSnapshot, snapshotPatch } from '../fee-ledger-server'
import { computeFeeStanding } from '../feeLedger'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

/** A cash fee 8 days past due: restricted under the default policy. */
const OVERDUE_ROWS = [{ $id: 'l1', kind: 'cash_fee_due', amountCents: -2260, dueAt: iso(NOW - 8 * DAY), $createdAt: iso(NOW - 15 * DAY) }]

function fakeDb(by: Record<string, Record<string, unknown>[]>) {
  const db = {
    listDocuments: vi.fn(async (_db: string, collection: string) => ({ documents: by[collection] ?? [] })),
    getDocument: vi.fn(),
    createDocument: vi.fn(async () => ({})),
    updateDocument: vi.fn(async () => ({})),
    deleteDocument: vi.fn(async () => ({})),
  }
  return db
}

const profileWrites = (db: ReturnType<typeof fakeDb>) =>
  (db.updateDocument.mock.calls as unknown as unknown[][]).filter((c) => c[1] === 'profiles').map((c) => c[3])

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('snapshotPatch: a restriction takes the driver offline', () => {
  const restricted = computeFeeStanding(
    OVERDUE_ROWS.map((r) => ({ kind: r.kind, amountCents: r.amountCents, dueAt: r.dueAt, createdAt: r.$createdAt })),
    NOW,
  )

  it('sets isOnline false on the transition for a driver not already offline', () => {
    expect(restricted.standing).toBe('restricted')
    expect(snapshotPatch({ feeStanding: 'overdue', isOnline: true }, restricted, iso(NOW)).isOnline).toBe(false)
    // A legacy row without the flag is treated as maybe online.
    expect(snapshotPatch({ feeStanding: 'ok' }, restricted, iso(NOW)).isOnline).toBe(false)
  })

  it('leaves isOnline alone when already offline, already restricted, or not restricted', () => {
    expect(snapshotPatch({ feeStanding: 'overdue', isOnline: false }, restricted, iso(NOW))).not.toHaveProperty('isOnline')
    expect(snapshotPatch({ feeStanding: 'restricted', isOnline: true }, restricted, iso(NOW))).not.toHaveProperty('isOnline')
    expect(snapshotPatch({ feeStanding: 'restricted', isOnline: true }, computeFeeStanding([], NOW), iso(NOW))).not.toHaveProperty('isOnline')
  })
})

describe('recomputeFeeSnapshot: position wipe', () => {
  const online = { $id: 'prof_1', feeStanding: 'overdue', isOnline: true, currentLatitude: 52.5, currentLongitude: 13.4 }

  it('an online driver who becomes restricted loses the stored position', async () => {
    const db = fakeDb({ [MOVER_LEDGER_COLLECTION]: OVERDUE_ROWS, moves: [], locations: [{ $id: 'loc_1' }] })
    const { result } = await recomputeFeeSnapshot(db as never, online, NOW)
    expect(result.standing).toBe('restricted')
    expect(profileWrites(db)).toEqual([
      expect.objectContaining({ feeStanding: 'restricted', isOnline: false }),
      { currentLatitude: null, currentLongitude: null, locationUpdatedAt: null },
    ])
    expect(db.deleteDocument).toHaveBeenCalledWith('db', 'locations', 'loc_1')
  })

  it('a driver on a job keeps the position', async () => {
    const db = fakeDb({
      [MOVER_LEDGER_COLLECTION]: OVERDUE_ROWS,
      moves: [{ $id: 'm1', status: 'in_transit', moverProfileId: 'prof_1' }],
      locations: [{ $id: 'loc_1' }],
    })
    await recomputeFeeSnapshot(db as never, online, NOW)
    expect(profileWrites(db)).toHaveLength(1)
    expect(db.deleteDocument).not.toHaveBeenCalled()
  })

  it('no transition, no wipe', async () => {
    const db = fakeDb({ [MOVER_LEDGER_COLLECTION]: OVERDUE_ROWS, locations: [{ $id: 'loc_1' }] })
    await recomputeFeeSnapshot(db as never, { ...online, feeStanding: 'restricted', isOnline: false }, NOW)
    expect(profileWrites(db)).toHaveLength(1)
    expect(db.deleteDocument).not.toHaveBeenCalled()
  })

  it('a failing wipe never throws', async () => {
    const db = fakeDb({ [MOVER_LEDGER_COLLECTION]: OVERDUE_ROWS })
    db.deleteDocument.mockRejectedValue(new Error('boom'))
    db.listDocuments.mockImplementation(async (_db: string, collection: string) => {
      if (collection === 'moves') throw new Error('boom')
      return { documents: collection === MOVER_LEDGER_COLLECTION ? OVERDUE_ROWS : [] }
    })
    await expect(recomputeFeeSnapshot(db as never, online, NOW)).resolves.toMatchObject({ result: { standing: 'restricted' } })
  })
})
