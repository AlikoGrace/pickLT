import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../constants', () => ({
  APPWRITE: { DATABASE_ID: 'db', COLLECTIONS: { MOVES: 'moves', MOVER_PROFILES: 'profiles' } },
  PLATFORM_TZ: 'Europe/Berlin',
}))

import { isOnJob, TRACKED_STATUSES } from '../mover-position'
import { WORK_HOURS_DEFAULT_CONFIG } from '../work-hours'
import { touchWorkDay, touchWorkDayForMove, touchWorkDayForUser } from '../work-hours-server'

// The function copy the web port follows. Imported so the two cannot drift apart.
import * as fn from '../../../functions/updatemovestatus/src/work-hours.js'

/**
 * Working hours on the web server (plan `legal/9.working-hours.md`, phase A):
 * the port of `touchWorkDay` must write exactly what the functions write.
 */

type AnyDoc = Record<string, any>

const H = 3600_000
const NOW = Date.parse('2026-12-01T10:00:00.000Z') // 11:00 Berlin
const iso = (ms: number) => new Date(ms).toISOString()

function fakeDb(seed: Record<string, AnyDoc[]>) {
  const store: Record<string, AnyDoc[]> = JSON.parse(JSON.stringify(seed))
  const writes: { op: string; collection: string; id: string; data: AnyDoc }[] = []
  const find = (c: string, id: string) => (store[c] ?? []).find((r) => r.$id === id)
  const notFound = () => Object.assign(new Error('not found'), { code: 404 })
  const parse = (q: unknown) => (typeof q === 'string' ? JSON.parse(q) : q) as { method?: string; attribute?: string; values?: unknown[] }
  const databases = {
    getDocument: vi.fn(async (_db: string, c: string, id: string) => {
      const row = find(c, id)
      if (!row) throw notFound()
      return { ...row }
    }),
    listDocuments: vi.fn(async (_db: string, c: string, queries: unknown[] = []) => {
      let rows = [...(store[c] ?? [])]
      for (const raw of queries) {
        const q = parse(raw)
        if (q?.method !== 'equal' || !q.attribute) continue
        const wanted = q.values ?? []
        rows = rows.filter((r) => wanted.includes(r[q.attribute as string]))
      }
      return { documents: rows.map((r) => ({ ...r })) }
    }),
    updateDocument: vi.fn(async (_db: string, c: string, id: string, data: AnyDoc) => {
      const row = find(c, id)
      if (!row) throw notFound()
      Object.assign(row, data)
      writes.push({ op: 'update', collection: c, id, data })
      return { ...row }
    }),
    createDocument: vi.fn(async (_db: string, c: string, id: string, data: AnyDoc) => {
      if (find(c, id)) throw Object.assign(new Error('already exists'), { code: 409 })
      const row = { $id: id, ...data }
      ;(store[c] ??= []).push(row)
      writes.push({ op: 'create', collection: c, id, data })
      return { ...row }
    }),
  }
  return { databases, store, writes }
}

// The function copy takes plain query objects; the fake reads both shapes.
const Query = {
  equal: (attribute: string, v: unknown) => JSON.stringify({ method: 'equal', attribute, values: Array.isArray(v) ? v : [v] }),
  limit: (n: number) => JSON.stringify({ method: 'limit', values: [n] }),
}

const fnCtx = (databases: unknown) => ({
  databases,
  Query,
  databaseId: 'db',
  profilesCollection: 'profiles',
  movesCollection: 'moves',
  workDaysCollection: 'work_days',
  isOnJob,
  trackedStatuses: [...TRACKED_STATUSES],
  config: WORK_HOURS_DEFAULT_CONFIG,
  tz: 'Europe/Berlin',
})

const SCENARIOS: { name: string; seed: Record<string, AnyDoc[]>; opts: AnyDoc }[] = [
  { name: 'idle, no history', seed: { profiles: [{ $id: 'p1', userId: 'u1', isOnline: false }], moves: [] }, opts: {} },
  { name: 'goes online', seed: { profiles: [{ $id: 'p1', userId: 'u1', isOnline: false }], moves: [] }, opts: { isOnline: true } },
  {
    name: 'goes offline after 3 h',
    seed: { profiles: [{ $id: 'p1', userId: 'u1', isOnline: true, workDate: '2026-12-01', workSecondsToday: 0, workOpenSince: iso(NOW - 3 * H) }], moves: [] },
    opts: { isOnline: false },
  },
  {
    name: 'offline on a job keeps counting',
    seed: {
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: false, workDate: '2026-12-01', workSecondsToday: 0, workOpenSince: iso(NOW - H) }],
      moves: [{ $id: 'm1', moverProfileId: 'p1', status: 'in_transit' }],
    },
    opts: {},
  },
  {
    name: 'the job that just ended stops the count',
    seed: {
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: false, workDate: '2026-12-01', workSecondsToday: 0, workOpenSince: iso(NOW - H) }],
      moves: [{ $id: 'm1', moverProfileId: 'p1', status: 'in_transit' }],
    },
    opts: { excludeMoveId: 'm1' },
  },
  {
    name: 'across midnight',
    seed: {
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: true, workDate: '2026-11-30', workSecondsToday: 600, workOpenSince: '2026-11-30T21:00:00.000Z' }],
      work_days: [{ $id: 'p1_20261130', moverProfileId: 'p1', serviceDate: '2026-11-30', workedSeconds: 600, openSince: '2026-11-30T21:00:00.000Z' }],
      moves: [],
    },
    opts: {},
  },
  {
    // No estimate: 6 h allowance, so a stage last written 7 h ago stopped counting 1 h ago (plan legal/9.1).
    name: 'a stale move closes the segment at its cut-off',
    seed: {
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: true, workDate: '2026-12-01', workSecondsToday: 0, workOpenSince: iso(NOW - 8 * H) }],
      moves: [{ $id: 'm1', handle: 'MV-1', moverProfileId: 'p1', status: 'loading', $updatedAt: iso(NOW - 7 * H) }],
    },
    opts: {},
  },
  {
    name: 'a stale move beside a live one keeps counting',
    seed: {
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: true, workDate: '2026-12-01', workSecondsToday: 0, workOpenSince: iso(NOW - 8 * H) }],
      moves: [
        { $id: 'm1', handle: 'MV-1', moverProfileId: 'p1', status: 'loading', $updatedAt: iso(NOW - 7 * H) },
        { $id: 'm2', handle: 'MV-2', moverProfileId: 'p1', status: 'in_transit', $updatedAt: iso(NOW - H) },
      ],
    },
    opts: {},
  },
  {
    name: 'crosses the limit',
    seed: { profiles: [{ $id: 'p1', userId: 'u1', isOnline: true, workDate: '2026-12-01', workSecondsToday: 7 * 3600, workOpenSince: iso(NOW - H) }], moves: [] },
    opts: {},
  },
]

describe('touchWorkDay (web) writes what the function writes', () => {
  beforeEach(() => vi.stubEnv('APPWRITE_COLLECTION_MOVER_WORK_DAYS', 'work_days'))
  afterEach(() => vi.unstubAllEnvs())

  it.each(SCENARIOS)('$name', async ({ seed, opts }) => {
    const web = fakeDb(seed)
    const js = fakeDb(seed)
    const a = await touchWorkDay(web.databases, 'p1', { ...opts, nowMs: NOW, config: WORK_HOURS_DEFAULT_CONFIG })
    const b = await fn.touchWorkDay(fnCtx(js.databases), 'p1', { ...opts, nowMs: NOW })
    expect(a).toEqual(b)
    expect(web.writes).toEqual(js.writes)
    expect(web.store).toEqual(js.store)
  })

  it('a stale move is reported and its time stops at the cut-off', async () => {
    const seed = SCENARIOS.find((c) => c.name === 'a stale move closes the segment at its cut-off')!.seed
    const r = await touchWorkDay(fakeDb(seed).databases, 'p1', { nowMs: NOW, config: WORK_HOURS_DEFAULT_CONFIG })
    if (!r.ok) throw new Error('touch failed')
    expect(r.staleMoves).toEqual([{ $id: 'm1', handle: 'MV-1', status: 'loading', cutoffAt: iso(NOW - H) }])
    expect(r.today.openSince).toBeNull()
    expect(r.today.workedSeconds).toBe(7 * 3600)
  })

  it('touchWorkDayForMove excludes a move that ended, not one still live', async () => {
    const seed = {
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: false, workDate: '2026-12-01', workSecondsToday: 0, workOpenSince: iso(NOW - H) }],
      moves: [{ $id: 'm1', moverProfileId: 'p1', status: 'in_transit' }],
    }
    const live = fakeDb(seed)
    const kept = await touchWorkDayForMove(live.databases, { $id: 'm1', moverProfileId: { $id: 'p1' } }, 'unloading', { nowMs: NOW, config: WORK_HOURS_DEFAULT_CONFIG })
    expect(kept).toMatchObject({ ok: true, today: { openSince: iso(NOW - H) } })
    const ended = fakeDb(seed)
    const closed = await touchWorkDayForMove(ended.databases, { $id: 'm1', moverProfileId: 'p1' }, 'completed', { nowMs: NOW, config: WORK_HOURS_DEFAULT_CONFIG })
    expect(closed).toMatchObject({ ok: true, today: { workedSeconds: 3600, openSince: null } })
    await expect(touchWorkDayForMove(ended.databases, { $id: 'm2', moverProfileId: null }, 'completed')).resolves.toBeNull()
  })

  it('touchWorkDayForUser finds the profile by the auth id', async () => {
    const { databases, store } = fakeDb({
      profiles: [{ $id: 'p1', userId: 'u1', isOnline: false }],
      moves: [{ $id: 'm1', moverProfileId: 'p1', status: 'in_transit', moveCategory: 'instant' }],
    })
    const out = await touchWorkDayForUser(databases, 'u1', { nowMs: NOW, config: WORK_HOURS_DEFAULT_CONFIG })
    expect(out.ok).toBe(true)
    expect(store.profiles[0]).toMatchObject({ workOpenSince: iso(NOW) })
    await expect(touchWorkDayForUser(databases, 'nobody', { nowMs: NOW })).resolves.toEqual({ ok: false, reason: 'error' })
  })

  it('never throws', async () => {
    const { databases } = fakeDb({ profiles: [], moves: [] })
    await expect(touchWorkDay(databases, 'missing', { nowMs: NOW })).resolves.toEqual({ ok: false, reason: 'error' })
  })
})

describe('without APPWRITE_COLLECTION_MOVER_WORK_DAYS', () => {
  it('touches nothing at all, so the routes behave as before', async () => {
    vi.stubEnv('APPWRITE_COLLECTION_MOVER_WORK_DAYS', '')
    const { databases } = fakeDb({ profiles: [{ $id: 'p1', userId: 'u1' }], moves: [] })
    await expect(touchWorkDay(databases, 'p1', { isOnline: true })).resolves.toEqual({ ok: false, reason: 'misconfigured' })
    await expect(touchWorkDayForUser(databases, 'u1')).resolves.toEqual({ ok: false, reason: 'misconfigured' })
    await expect(touchWorkDayForMove(databases, { $id: 'm1', moverProfileId: 'p1' }, 'completed')).resolves.toEqual({ ok: false, reason: 'misconfigured' })
    expect(databases.getDocument).not.toHaveBeenCalled()
    expect(databases.listDocuments).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })
})
