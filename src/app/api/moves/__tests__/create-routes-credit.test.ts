import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `POST /api/moves/create-instant` and `/create-scheduled` with a client
 * credit (pickltmobile plan referrals/5 T3): the credit is read server side,
 * priced as a discount out of the platform fee, held for the new move once the
 * price is accepted, and given back when the row is not written.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_USERS = 'users'
  process.env.APPWRITE_COLLECTION_MOVER_PROFILES = 'mover_profiles'
  process.env.APPWRITE_COLLECTION_MOVES = 'moves'
  process.env.APPWRITE_COLLECTION_MOVE_REQUESTS = 'move_requests'
  process.env.APPWRITE_COLLECTION_INVENTORY_CATALOG = 'inventory_catalog'
})

type Row = Record<string, unknown> & { $id: string }
const state = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failMoves: false }))
const db = vi.hoisted(() => ({
  listDocuments: vi.fn(async (_d: string, col: string, queries: unknown[] = []) => {
    if (!(col in state.tables)) throw new Error(`unexpected ${col}`)
    let rows = [...state.tables[col]]
    for (const q of queries as string[]) {
      const m = typeof q === 'string' ? /"method":"equal","attribute":"([^"]+)","values":\[("?)([^"\]]*)\2\]/.exec(q) : null
      if (m) rows = rows.filter((r) => String(r[m[1]]) === m[3])
    }
    return { documents: rows, total: rows.length }
  }),
  getDocument: vi.fn(async (_d: string, col: string, id: string) => {
    if (col === 'mover_profiles') return { $id: 'mp_1', userId: 'auth_mover', vehicleType: 'medium_truck', crewSize: 3 }
    if (col === 'users') return { countryCode: 'DE' }
    return { ...state.tables[col].find((r) => r.$id === id)! }
  }),
  createDocument: vi.fn(async (_d: string, col: string, id: string, data: Record<string, unknown>) => {
    if (col === 'moves' && state.failMoves) throw new Error('write failed')
    const row = { ...data, $id: id } as Row
    ;(state.tables[col] ??= []).push(row)
    return row
  }),
  updateDocument: vi.fn(async (_d: string, col: string, id: string, patch: Record<string, unknown>) =>
    Object.assign(state.tables[col].find((r) => r.$id === id)!, patch)),
}))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db }) }))
vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => 'user_1' }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/mover-gates', () => ({ directAssignmentBlock: () => null }))
vi.mock('@/lib/moveCountry', () => ({
  resolveMoveCountryWithLock: async () => ({ countryCode: 'DE', violation: null }),
  scopeLockStatus: () => 400,
}))
vi.mock('@/lib/live-countries-server', () => ({ loadLiveCountries: async () => ['DE'] }))
vi.mock('@/lib/notify', () => ({ relId: (v: unknown) => (typeof v === 'string' ? v : null) }))

import type { QuoteBreakdown } from '@/lib/pricingEngine'
import { POST as createInstant } from '../create-instant/route'
import { POST as createScheduled } from '../create-scheduled/route'

const CATALOG = [
  { $id: 'd3', itemId: 'cardboard_boxes', name: 'Boxes', category: 'boxes', widthCm: 60, heightCm: 40, depthCm: 40, weightKg: 10, moveClassificationWeight: 2, moveTypeMinimum: 'light', unitPriceEur: 2.5, requiredCrew: 1 },
]
const credit = (over: Partial<Row> = {}): Row => ({
  $id: 'cr_1', userId: 'user_1', amountCents: 500, remainingCents: 500, currency: 'EUR', source: 'referral_referrer', status: 'available', ...over,
})
const BODY = { moveType: 'regular', inventoryItems: { cardboard_boxes: 4 }, routeDistanceMeters: 10_000, discountCents: 99_999, discountSource: 'hack' }

beforeEach(() => {
  state.failMoves = false
  state.tables = {
    inventory_catalog: CATALOG as unknown as Row[], pricing_config: [], platform_config: [], moves: [], move_requests: [],
    client_credits: [credit()], client_credit_uses: [],
  }
  for (const m of Object.values(db)) m.mockClear()
})

const req = (body: Record<string, unknown>) => ({ json: async () => body }) as unknown as Parameters<typeof createInstant>[0]
const moveRow = () => state.tables.moves[0]

describe.each([
  ['create-instant', createInstant, { moverProfileId: 'mp_1' }],
  ['create-scheduled', createScheduled, {}],
] as const)('%s with a credit', (_name, route, extra) => {
  it('prices the discount out of the fee, holds the credit and writes the columns; the body cannot set one', async () => {
    state.tables.client_credits = []
    const plain = (await (await route(req({ ...extra, ...BODY }))).json()).breakdown as QuoteBreakdown
    expect(moveRow().discountCents).toBeUndefined()

    state.tables.moves = []
    state.tables.client_credits = [credit()]
    const res = await route(req({ ...extra, ...BODY }))
    expect(res.status).toBe(200)
    const b = (await res.json()).breakdown as QuoteBreakdown
    expect(b.discount).toBe(5)
    expect(b.platformFee).toBe(plain.platformFee)
    expect(Math.round((plain.net - b.net) * 100)).toBe(500)
    // The mover's side is the same to the cent.
    expect(Math.round((b.net + b.discount - b.platformFee) * 100)).toBe(Math.round((plain.net - plain.platformFee) * 100))
    expect(moveRow()).toMatchObject({ discountCents: 500, discountSource: 'client_credit:cr_1', estimatedPrice: b.total })
    expect(state.tables.client_credit_uses).toEqual([
      expect.objectContaining({ creditId: 'cr_1', moveId: moveRow().$id, amountCents: 500, status: 'reserved' }),
    ])
    expect(state.tables.client_credits[0].remainingCents).toBe(0)
  })

  it('a refused price holds nothing', async () => {
    const res = await route(req({ ...extra, ...BODY, confirmedTotal: 1 }))
    expect(res.status).not.toBe(200)
    expect(state.tables.client_credit_uses).toHaveLength(0)
    expect(state.tables.client_credits[0].remainingCents).toBe(500)
  })

  it('a failed write gives the credit back', async () => {
    state.failMoves = true
    const res = await route(req({ ...extra, ...BODY }))
    expect(res.status).toBe(500)
    expect(state.tables.client_credits[0].remainingCents).toBe(500)
    expect(state.tables.client_credit_uses.map((u) => u.status)).toEqual(['released'])
  })

  it('another currency`s credit is not used', async () => {
    state.tables.client_credits = [credit({ currency: 'GBP' })]
    await route(req({ ...extra, ...BODY }))
    expect(moveRow().discountCents).toBeUndefined()
    expect(state.tables.client_credit_uses).toHaveLength(0)
  })
})
