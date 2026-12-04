import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `POST /api/moves/create-instant` and `/create-scheduled` — the server basket,
 * totals and tier (inventory parity plan; crew master D2/D5).
 *
 * The client's tier is a floor: the route classifies the basket with the admin
 * thresholds and prices + stores max(client, classified). Client totals are
 * ignored, custom items are normalised, counts over the caps are a 400
 * `inventory.quantityTooHigh`, `extraHelpers` is clamped and billed, and the
 * instant crew gate reads the mover's stored `crewSize`.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_USERS = 'users'
  process.env.APPWRITE_COLLECTION_MOVER_PROFILES = 'mover_profiles'
  process.env.APPWRITE_COLLECTION_MOVES = 'moves'
  process.env.APPWRITE_COLLECTION_MOVE_REQUESTS = 'move_requests'
  process.env.APPWRITE_COLLECTION_INVENTORY_CATALOG = 'inventory_catalog'
})

const db = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  getDocument: vi.fn(),
  createDocument: vi.fn(),
}))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db }) }))
vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => 'user_1' }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/mover-gates', () => ({ directAssignmentBlock: () => null }))
// `scopeLock.violation` lets a case exercise the scope lock (plan legal/1.scope-lock S2/S3).
const scopeLock = vi.hoisted(() => ({ violation: null as string | null }))
vi.mock('@/lib/moveCountry', () => ({
  resolveMoveCountryWithLock: async () => ({ countryCode: 'DE', violation: scopeLock.violation }),
  scopeLockStatus: (code: string) => (code === 'country.pickupNotLive' ? 403 : 400),
}))
vi.mock('@/lib/live-countries-server', () => ({ loadLiveCountries: async () => ['DE'] }))
vi.mock('@/lib/notify', () => ({ relId: (v: unknown) => (typeof v === 'string' ? v : null) }))

import { repriceApproach, type QuoteBreakdown } from '@/lib/pricingEngine'
import { POST as createInstant } from '../create-instant/route'
import { POST as createScheduled } from '../create-scheduled/route'

const CATALOG = [
  { $id: 'd1', itemId: 'sofa_3seater', name: 'Sofa', category: 'living_room', widthCm: 200, heightCm: 90, depthCm: 90, weightKg: 70, moveClassificationWeight: 12, moveTypeMinimum: 'regular', unitPriceEur: 26.7, requiredCrew: 1 },
  { $id: 'd2', itemId: 'piano', name: 'Piano', category: 'special', widthCm: 150, heightCm: 130, depthCm: 60, weightKg: 200, moveClassificationWeight: 25, moveTypeMinimum: 'premium', unitPriceEur: 41.7, requiredCrew: 2 },
  { $id: 'd3', itemId: 'cardboard_boxes', name: 'Boxes', category: 'boxes', widthCm: 60, heightCm: 40, depthCm: 40, weightKg: 10, moveClassificationWeight: 2, moveTypeMinimum: 'light', unitPriceEur: 2.5, requiredCrew: 1 },
]

let mover: Record<string, unknown>

beforeEach(() => {
  db.listDocuments.mockReset()
  db.getDocument.mockReset()
  db.createDocument.mockReset()
  mover = { $id: 'mp_1', userId: 'auth_mover', vehicleType: 'medium_truck', crewSize: 3 }
  db.listDocuments.mockImplementation(async (_d: string, col: string) => {
    if (col === 'inventory_catalog') return { documents: CATALOG }
    if (col === 'pricing_config') return { documents: [] }
    throw new Error(`unexpected ${col}`)
  })
  db.getDocument.mockImplementation(async (_d: string, col: string) => {
    if (col === 'mover_profiles') return mover
    if (col === 'users') return { countryCode: 'DE' }
    throw new Error(`unexpected ${col}`)
  })
  db.createDocument.mockImplementation(async (_d: string, _c: string, id: string, data: object) => ({ ...data, $id: id }))
})

function req(body: Record<string, unknown>) {
  return { json: async () => body } as unknown as Parameters<typeof createInstant>[0]
}

const moveWrite = () => db.createDocument.mock.calls.find((c) => c[1] === 'moves')?.[3] as Record<string, unknown>

describe.each([
  ['create-instant', createInstant, { moverProfileId: 'mp_1' }],
  ['create-scheduled', createScheduled, {}],
] as const)('%s', (_name, route, extra) => {
  it('a forced light tier with a piano is priced and stored premium; client totals ignored', async () => {
    const res = await route(req({ ...extra, moveType: 'light', inventoryItems: JSON.stringify({ piano: 1 }), totalItemCount: 99, routeDistanceMeters: 10_000 }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ moveType: 'premium', systemMoveType: 'premium' })
    expect((body.breakdown as QuoteBreakdown).tier).toBe('premium')
    expect(moveWrite()).toMatchObject({ moveType: 'premium', systemMoveType: 'premium', totalItemCount: 1, totalWeightKg: 200, totalVolumeCm3: 1_170_000 })
  })

  it('normalises legacy custom items and counts their quantities', async () => {
    await route(req({
      ...extra,
      moveType: 'regular',
      inventoryItems: { cardboard_boxes: 2, sofa_3seater: 0 },
      customItems: [JSON.stringify({ id: 'w1', name: 'Aquarium', quantity: 2, approxSize: 'XL', approxWeight: '45 kg' }), { id: 'w2', name: 'Lamp', approxSize: '', approxWeight: '' }],
    }))
    const data = moveWrite()
    expect(data.inventoryItems).toBe('{"cardboard_boxes":2}')
    expect(data.customItems).toEqual([
      '{"id":"w1","name":"Aquarium","quantity":2,"approxSize":"extra_large","approxWeight":45}',
      '{"id":"w2","name":"Lamp","quantity":1,"approxSize":"medium","approxWeight":20}',
    ])
    expect(data).toMatchObject({ totalItemCount: 5, totalWeightKg: 130 })
  })

  it('clamps extraHelpers to crew.maxExtraHelpers, bills the line and stores the whole crew', async () => {
    // A crew big enough to bring every extra helper (BACKLOG 27 bills by the mover's crew).
    mover = { ...mover, crewSize: 9 }
    const res = await route(req({ ...extra, moveType: 'regular', inventoryItems: { cardboard_boxes: 2 }, extraHelpers: 8, routeDistanceMeters: 10_000 }))
    const b = (await res.json()).breakdown as QuoteBreakdown
    expect(b.profile.extraHelpers).toBe(3)
    expect(b.lines.extraHelpers).toBe(3 * 24 * b.profile.billableHours)
    expect(moveWrite()).toMatchObject({ extraHelpers: 3, crewSize: String(b.profile.crew + 3) })
  })

  it('rejects counts over the caps with inventory.quantityTooHigh and writes nothing', async () => {
    const res = await route(req({ ...extra, inventoryItems: { piano: 11 } }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ fnCode: 'inventory.quantityTooHigh', fnParams: { itemId: 'piano', max: 10 } })
    expect(db.createDocument).not.toHaveBeenCalled()
  })
})

describe('create-instant crew gate reads the stored crewSize', () => {
  it('refuses a mover whose stored crew is below the required crew', async () => {
    mover = { ...mover, crewSize: 1, crew_members: [{ role: 'helper' }, { role: 'helper' }] }
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'premium', inventoryItems: { piano: 1 } }))
    expect(res.status).toBe(400)
    expect((await res.json()).fnCode).toBe('instant.moverCrewTooSmall')
    expect(db.createDocument).not.toHaveBeenCalled()
  })

  it('refuses a mover below the tier crew when the client did not allow a smaller crew (BACKLOG 27)', async () => {
    // Premium tier crew is 3; boxes need 1.
    mover = { ...mover, crewSize: 2 }
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'premium', inventoryItems: { cardboard_boxes: 2 }, allowSmallerCrew: false }))
    expect(res.status).toBe(400)
    expect((await res.json()).fnCode).toBe('instant.moverCrewTooSmall')
  })

  it('books a smaller crew the client picked at the short-crew price and starts the fallback (plan crew/3)', async () => {
    mover = { ...mover, crewSize: 2 }
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'premium', inventoryItems: { cardboard_boxes: 2 } }))
    expect(res.status).toBe(200)
    const b = (await res.json()).breakdown as QuoteBreakdown
    expect(b.shortCrew).toMatchObject({ minimumCrew: 3, crew: 2 })
    expect(b.lines.workloadPremium).toBeGreaterThan(0)
    expect(moveWrite()).toMatchObject({ crewSize: '2', allowSmallerCrew: true })
    expect(typeof moveWrite().shortCrewActiveAt).toBe('string')
  })

  it('never books a crew below the floor the items need (plan crew/3)', async () => {
    mover = { ...mover, crewSize: 1 }
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'premium', inventoryItems: { piano: 1 } }))
    expect(res.status).toBe(400)
    expect((await res.json()).fnCode).toBe('instant.moverCrewTooSmall')
  })

  it('bills only the extra helpers the mover brings (BACKLOG 27)', async () => {
    // Regular: minimum crew 2; the mover brings 3 people, so 1 of 3 extras.
    mover = { ...mover, crewSize: 3 }
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'regular', inventoryItems: { cardboard_boxes: 2 }, extraHelpers: 3 }))
    expect(res.status).toBe(200)
    const b = (await res.json()).breakdown as QuoteBreakdown
    expect(b.profile.extraHelpers).toBe(1)
    expect(b.profile.extraHelpersRequested).toBe(3)
    expect(b.lines.extraHelpers).toBe(24 * b.profile.billableHours)
    expect(moveWrite()).toMatchObject({ extraHelpers: 1, crewSize: '3' })
  })

  it('falls back to driver + active helpers when crewSize is missing', async () => {
    mover = { ...mover, crewSize: null, crew_members: [{ role: 'helper', isActive: true }, { role: 'helper' }, { role: 'driver' }] }
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'premium', inventoryItems: { piano: 1 } }))
    expect(res.status).toBe(200)
  })
})

// P6 pass 2026-11-29: the move stays unassigned until the mover accepts, so
// the mover app shows the offer, acceptmove can take it and the expiry
// sweeper can rebroadcast it. The offer itself names the mover.
describe('create-instant leaves the move for the accept', () => {
  it('writes a booked move with no mover or vehicle, and a pending request to the chosen mover', async () => {
    const res = await createInstant(req({ moverProfileId: 'mp_1', moveType: 'light', inventoryItems: { armchair: 1 } }))
    expect(res.status).toBe(200)
    const move = moveWrite()
    expect(move.status).toBe('booked')
    expect(move.moverProfileId).toBeUndefined()
    expect(move.vehicleId).toBeUndefined()
    const request = db.createDocument.mock.calls.find((c) => c[1] === 'move_requests')?.[3] as Record<string, unknown>
    expect(request).toMatchObject({ moverProfileId: 'mp_1', status: 'pending' })
  })
})

// Plan legal/1.scope-lock S2/S3: a closed pickup market or a cross-border move
// is refused before anything is written.
describe.each([
  ['create-instant', createInstant, { moverProfileId: 'mp_1' }],
  ['create-scheduled', createScheduled, {}],
] as const)('%s scope lock', (_name, route, extra) => {
  afterEach(() => {
    scopeLock.violation = null
  })

  it('400 country.crossBorder and nothing written', async () => {
    scopeLock.violation = 'country.crossBorder'
    const res = await route(req({ ...extra, moveType: 'light', inventoryItems: { cardboard_boxes: 2 } }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ fnCode: 'country.crossBorder', error: 'errors:country.crossBorder' })
    expect(db.createDocument).not.toHaveBeenCalled()
  })

  it('403 country.pickupNotLive and nothing written', async () => {
    scopeLock.violation = 'country.pickupNotLive'
    const res = await route(req({ ...extra, moveType: 'light', inventoryItems: { cardboard_boxes: 2 } }))
    expect(res.status).toBe(403)
    expect((await res.json()).fnCode).toBe('country.pickupNotLive')
    expect(db.createDocument).not.toHaveBeenCalled()
  })
})

// Plans legal/1.scope-lock S1 and legal/6.web-cleanup W1: every additional
// service and storage is retired and never stored.
describe('create-scheduled retired services', () => {
  it('strips every additional service and storage from the row and the quote', async () => {
    const res = await createScheduled(
      req({ moveType: 'light', inventoryItems: { cardboard_boxes: 2 }, additionalServices: ['disposal_entsorgung', 'furniture_assembly', 'temporary_storage'], storageWeeks: 4 }),
    )
    expect(res.status).toBe(200)
    expect(moveWrite().additionalServices).toEqual([])
    expect(moveWrite().storageWeeks).toBe(0)
    expect(String(moveWrite().priceBreakdown)).not.toContain('furniture_assembly')
    expect(String(moveWrite().priceBreakdown)).not.toContain('disposal')
  })
})

// Plan pricing/8: the price of an instant move is the price for the chosen
// mover, with their drive to the pickup measured on the server.
describe('create-instant travel to pickup', () => {
  const PICKUP = { pickupLatitude: 52.52, pickupLongitude: 13.405 }
  /** A stored position `km` north of the pickup. */
  const north = (km: number) => ({ currentLatitude: 52.52 + km / 111.195, currentLongitude: 13.405 })
  const base = { moverProfileId: 'mp_1', moveType: 'light', inventoryItems: { cardboard_boxes: 2 }, routeDistanceMeters: 10_000, ...PICKUP }
  const requestWrite = () => db.createDocument.mock.calls.find((c) => c[1] === 'move_requests')?.[3] as Record<string, unknown>

  it('adds the chosen mover\'s distance to the price, the row and the offer; the response carries the total', async () => {
    const without = (await (await createInstant(req(base))).json()).breakdown as QuoteBreakdown
    expect(without.lines.approach).toBe(0)
    db.createDocument.mockClear()

    mover = { ...mover, ...north(30) }
    const res = await createInstant(req(base))
    expect(res.status).toBe(200)
    const body = await res.json()
    const b = body.breakdown as QuoteBreakdown
    expect(Math.abs(body.approachM - 30_000)).toBeLessThanOrEqual(2)
    expect(b.lines.approach).toBeGreaterThan(0)
    expect(b.total).toBeGreaterThan(without.total)
    expect(b.total).toBe(repriceApproach(without, body.approachM / 1000, {}).total)
    expect(body).toMatchObject({ total: b.total, estimatedPrice: b.total })
    expect(moveWrite()).toMatchObject({ estimatedPrice: b.total, approachM: body.approachM, pricingVersion: 'v3' })
    expect(JSON.parse(String(moveWrite().priceBreakdown)).total).toBe(b.total)
    expect(requestWrite()).toMatchObject({
      status: 'pending',
      offerTotalCents: Math.round(b.total * 100),
      offerPayoutCents: Math.round((b.net - b.platformFee) * 100),
      offerApproachM: body.approachM,
    })
  })

  it('never reads a distance or a price sent by the browser', async () => {
    mover = { ...mover, ...north(30) }
    const honest = await (await createInstant(req(base))).json()
    db.createDocument.mockClear()
    const res = await createInstant(req({ ...base, approachKm: 0, approachM: 0, distanceKm: 0, estimatedPrice: 1, total: 1, offerTotalCents: 1 }))
    const body = await res.json()
    expect(body.total).toBe(honest.total)
    expect(body.approachM).toBe(honest.approachM)
    expect(moveWrite().estimatedPrice).toBe(honest.total)
    expect(requestWrite().offerTotalCents).toBe(Math.round(honest.total * 100))
  })

  it('books at the price without the line when the mover has no usable position', async () => {
    mover = { ...mover, currentLatitude: 0, currentLongitude: 0 }
    const res = await createInstant(req(base))
    const body = await res.json()
    expect(body.approachM).toBeUndefined()
    expect((body.breakdown as QuoteBreakdown).lines.approach).toBe(0)
    expect(moveWrite()).not.toHaveProperty('approachM')
    expect(requestWrite()).not.toHaveProperty('offerApproachM')
  })

  it('still books when the schema has no columns for the feature', async () => {
    mover = { ...mover, ...north(30) }
    const newColumns = ['approachM', 'offerTotalCents', 'offerPayoutCents', 'offerApproachM']
    db.createDocument.mockImplementation(async (_d: string, _c: string, id: string, data: Record<string, unknown>) => {
      const bad = Object.keys(data).find((k) => newColumns.includes(k))
      if (bad) throw new Error(`Invalid document structure: Unknown attribute: "${bad}"`)
      return { ...data, $id: id }
    })
    const res = await createInstant(req(base))
    expect(res.status).toBe(200)
    const writes = db.createDocument.mock.calls
    const lastOf = (col: string) => [...writes].reverse().find((c) => c[1] === col)?.[3] as Record<string, unknown>
    expect(lastOf('moves')).not.toHaveProperty('approachM')
    expect(lastOf('move_requests')).toEqual(expect.objectContaining({ status: 'pending', moveId: expect.any(String) }))
    expect(lastOf('move_requests')).not.toHaveProperty('offerTotalCents')
  })
})

// Confirm-price guard (plan device-pass/4): the page sends the total it showed;
// a higher server total books nothing and answers 409 priceChanged.
describe.each([
  ['create-instant', createInstant, { moverProfileId: 'mp_1' }],
  ['create-scheduled', createScheduled, {}],
] as const)('%s confirm-price guard', (name, route, extra) => {
  const body = { ...extra, moveType: 'regular', inventoryItems: { cardboard_boxes: 2 }, routeDistanceMeters: 10_000, pickupLatitude: 52.52, pickupLongitude: 13.405 }

  /** The total the route books for this body (unguarded). */
  async function serverTotal(): Promise<number> {
    // The instant mover is 20 km north, so the price carries their approach line.
    if (name === 'create-instant') mover = { ...mover, currentLatitude: 52.52 + 20 / 111.195, currentLongitude: 13.405 }
    const total = ((await (await route(req(body))).json()).breakdown as QuoteBreakdown).total
    db.createDocument.mockClear()
    return total
  }

  it('a higher total writes nothing and answers 409 priceChanged with the new figures', async () => {
    const total = await serverTotal()
    const res = await route(req({ ...body, confirmedTotal: total - 20 }))
    expect(res.status).toBe(409)
    const answer = await res.json()
    expect(answer).toMatchObject({ ok: false, code: 'priceChanged', fnCode: 'booking.priceChanged', total, previousTotal: total - 20, currency: 'EUR' })
    expect((answer.breakdown as QuoteBreakdown).total).toBe(total)
    expect(db.createDocument).not.toHaveBeenCalled()
  })

  it('an equal total books', async () => {
    const total = await serverTotal()
    const res = await route(req({ ...body, confirmedTotal: total }))
    expect(res.status).toBe(200)
    expect(moveWrite()).toMatchObject({ estimatedPrice: total })
  })

  it('a lower total books at the server price', async () => {
    const total = await serverTotal()
    const res = await route(req({ ...body, confirmedTotal: total + 30 }))
    expect(res.status).toBe(200)
    expect(moveWrite()).toMatchObject({ estimatedPrice: total })
  })

  it('one cent above is rounding, not a change', async () => {
    const total = await serverTotal()
    const res = await route(req({ ...body, confirmedTotal: Math.round((total - 0.01) * 100) / 100 }))
    expect(res.status).toBe(200)
  })

  it('no confirmedTotal (an older page) books as before', async () => {
    await serverTotal()
    const res = await route(req(body))
    expect(res.status).toBe(200)
    expect(moveWrite()).toBeDefined()
  })
})

// Only client accounts book (pickltmobile plan auth/6).
describe('booker gate', () => {
  const asRole = (userType: string | null) =>
    db.getDocument.mockImplementation(async (_d: string, col: string) => {
      if (col === 'mover_profiles') return mover
      if (col === 'users') return { countryCode: 'DE', userType }
      throw new Error(`unexpected ${col}`)
    })
  const post = (body: object) =>
    new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as unknown as Parameters<typeof createInstant>[0]

  it.each([
    ['mover', 'auth.registeredAsMover'],
    ['admin', 'auth.adminAccount'],
  ])('a %s session cannot book on either route', async (role, code) => {
    asRole(role)
    for (const route of [createInstant, createScheduled]) {
      const res = await route(post({}))
      expect(res.status).toBe(403)
      expect((await res.json()).code).toBe(code)
    }
    expect(db.createDocument).not.toHaveBeenCalled()
  })

  it('a client, and a legacy row without a role, get past the gate', async () => {
    for (const role of ['client', null]) {
      asRole(role)
      const res = await createScheduled(post({}))
      expect(res.status).not.toBe(403)
    }
  })
})
