import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `POST /api/mover/update-move-status` repeats the arrival geofence on the
 * server (BACKLOG item 4), on the position stored by `update-location`.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_MOVER_PROFILES = 'mover_profiles'
  process.env.APPWRITE_COLLECTION_MOVES = 'moves'
})

const NOW = Date.parse('2026-11-30T10:00:00.000Z')
const PICKUP = { latitude: 52.5219, longitude: 13.4132 }
const DROPOFF = { latitude: 52.5079, longitude: 13.3755 }

const h = vi.hoisted(() => ({
  profile: {} as Record<string, any>,
  move: {} as Record<string, any>,
  config: [] as Record<string, any>[],
}))

const db = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
  createDocument: vi.fn(),
}))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db }) }))
vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => 'mover_auth' }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/notify', () => ({
  relId: (v: unknown) => (typeof v === 'string' ? v : ((v as { $id?: string } | null)?.$id ?? null)),
  writeNotification: vi.fn(),
  statusNotification: () => null,
}))
vi.mock('@/lib/mover-position-server', () => ({ wipeAfterMoveEnded: vi.fn() }))
vi.mock('@/lib/work-hours-server', () => ({ touchWorkDayForMove: vi.fn() }))
vi.mock('@/lib/mover-vetting', () => ({
  acceptedServiceDateFor: () => '2026-11-30',
  dailyCapCheck: async () => ({ ok: true }),
  loadVettingConfig: async () => ({ residenceGateFromMs: null }),
}))

import { POST } from '../update-move-status/route'

const at = (p: { latitude: number; longitude: number }, dLat = 0, extra: Record<string, unknown> = {}) => ({
  currentLatitude: p.latitude + dLat,
  currentLongitude: p.longitude,
  locationUpdatedAt: new Date(NOW - 10_000).toISOString(),
  locationMocked: false,
  ...extra,
})

function seed(status: string, position: Record<string, unknown>, move: Record<string, unknown> = {}) {
  h.profile = { $id: 'prof_1', userId: 'mover_auth', verificationStatus: 'verified', ...position }
  h.move = {
    $id: 'move_1',
    status,
    moverProfileId: 'prof_1',
    clientId: 'client_1',
    pickupLatitude: PICKUP.latitude,
    pickupLongitude: PICKUP.longitude,
    dropoffLatitude: DROPOFF.latitude,
    dropoffLongitude: DROPOFF.longitude,
    ...move,
  }
}

const post = (status: string) =>
  POST(
    new NextRequest('http://localhost/api/mover/update-move-status', {
      method: 'POST',
      body: JSON.stringify({ moveId: 'move_1', status }),
    }),
  )

const statusWrites = () => db.updateDocument.mock.calls.filter((c) => c[1] === 'moves')

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  h.config = []
  delete process.env.SERVER_GEOFENCE_ENFORCED
  for (const fn of Object.values(db)) fn.mockReset()
  db.listDocuments.mockImplementation(async (_db: string, collection: string) => {
    if (collection === 'mover_profiles') return { documents: [h.profile] }
    if (collection === 'platform_config') return { documents: h.config }
    return { documents: [] }
  })
  db.getDocument.mockImplementation(async () => h.move)
  db.updateDocument.mockResolvedValue({})
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.useRealTimers())

describe('POST /api/mover/update-move-status: arrival geofence', () => {
  it('passes an arrival at the pickup', async () => {
    seed('mover_en_route', at(PICKUP))
    const res = await post('mover_arrived')
    expect(res.status).toBe(200)
    expect(statusWrites()).toHaveLength(1)
  })

  it.each([
    ['far from the pickup', 'mover_en_route', 'mover_arrived', at(PICKUP, 0.01), 'move.notAtPickup'],
    ['far from the drop-off', 'in_transit', 'arrived_destination', at(PICKUP), 'move.notAtDropoff'],
    ['a stale position', 'mover_en_route', 'mover_arrived', at(PICKUP, 0, { locationUpdatedAt: new Date(NOW - 600_000).toISOString() }), 'move.positionStale'],
    ['a mocked position', 'in_transit', 'arrived_destination', at(DROPOFF, 0, { locationMocked: true }), 'move.mockedLocation'],
  ])('refuses %s', async (_name, from, to, position, fnCode) => {
    seed(from, position)
    const res = await post(to)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: `errors:${fnCode}`, fnCode })
    expect(statusWrites()).toHaveLength(0)
  })

  it('fails open on a move without coordinates', async () => {
    seed('in_transit', at(PICKUP), { dropoffLatitude: null, dropoffLongitude: null })
    expect((await post('arrived_destination')).status).toBe(200)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('noTarget'))
  })

  it('fails open for a mover with no stored position', async () => {
    seed('mover_en_route', { currentLatitude: null, currentLongitude: null })
    expect((await post('mover_arrived')).status).toBe(200)
  })

  it('keeps the device-test trick: drop-off moved to the phone', async () => {
    const phone = { latitude: 5.6037, longitude: -0.187 }
    seed('in_transit', at(phone), { dropoffLatitude: phone.latitude, dropoffLongitude: phone.longitude })
    expect((await post('arrived_destination')).status).toBe(200)
  })

  it('does not check other transitions', async () => {
    seed('mover_arrived', at(PICKUP, 1, { locationMocked: true }))
    expect((await post('loading')).status).toBe(200)
    expect(db.listDocuments.mock.calls.some((c) => c[1] === 'platform_config')).toBe(false)
  })

  it('is switched off by SERVER_GEOFENCE_ENFORCED=false', async () => {
    process.env.SERVER_GEOFENCE_ENFORCED = 'false'
    seed('mover_en_route', at(PICKUP, 0.05))
    expect((await post('mover_arrived')).status).toBe(200)
  })

  it('is switched off by platform_config.server_geofence', async () => {
    h.config = [{ key: 'server_geofence', value: '{"enforced":false}' }]
    seed('mover_en_route', at(PICKUP, 0.05))
    expect((await post('mover_arrived')).status).toBe(200)
  })

  it('stays on when the config cannot be read', async () => {
    seed('mover_en_route', at(PICKUP, 0.05))
    db.listDocuments.mockImplementation(async (_db: string, collection: string) => {
      if (collection === 'platform_config') throw new Error('down')
      return { documents: [h.profile] }
    })
    expect((await post('mover_arrived')).status).toBe(403)
  })
})
