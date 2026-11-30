import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `GET /api/mover/work-hours` (plan legal/9, phase B): the driver's own
 * working-hours snapshot and the settings, read only.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_MOVER_PROFILES = 'mover_profiles'
})

const h = vi.hoisted(() => ({
  profile: null as Record<string, any> | null,
  config: [] as Record<string, any>[],
  configFails: false,
}))

const db = vi.hoisted(() => ({ listDocuments: vi.fn() }))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db }) }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/mover-auth', () => ({
  requireMoverProfile: async () =>
    h.profile ? { userId: 'auth_1', moverProfile: h.profile } : NextResponse.json({ error: 'errors:auth.unauthorized' }, { status: 401 }),
  isErrorResponse: (r: unknown) => r instanceof NextResponse,
}))

import { GET } from '../work-hours/route'

beforeEach(() => {
  h.profile = { $id: 'mp_1', userId: 'auth_1', workDate: '2026-11-30', workSecondsToday: 7200, workOpenSince: null }
  h.config = []
  h.configFails = false
  db.listDocuments.mockReset()
  db.listDocuments.mockImplementation(async (_db: string, collection: string) => {
    if (h.configFails) throw new Error('boom')
    if (collection === 'platform_config') return { documents: h.config }
    throw new Error(`unexpected read of ${collection}`)
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET /api/mover/work-hours', () => {
  it('needs a mover session', async () => {
    h.profile = null
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('returns the snapshot, the defaults and the platform zone', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.snapshot).toMatchObject({ workDate: '2026-11-30', workSecondsToday: 7200, workOpenSince: null })
    expect(body.config).toMatchObject({ dailySeconds: 28800, enforced: false })
    expect(body.tz).toBe('Europe/Berlin')
    expect(body.snapshot).not.toHaveProperty('userId')
  })

  it('reads the work_hours config row, and falls back when it cannot', async () => {
    h.config = [{ key: 'work_hours', value: '{"dailySeconds":21600}' }]
    expect((await (await GET()).json()).config.dailySeconds).toBe(21600)
    h.configFails = true
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).config.dailySeconds).toBe(28800)
  })
})
