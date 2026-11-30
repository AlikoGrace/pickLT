import { NextRequest } from 'next/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashInstallId } from '@/lib/device-gate'

/**
 * `POST /api/mover/online` applies the device gate (plan legal/8): a browser
 * the mover has not confirmed cannot go online; going offline is never gated.
 * The other gated routes call the same `deviceGateRefusal`.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.DEVICE_PEPPER = 'pepper'
})

const h = vi.hoisted(() => ({ devices: [] as Record<string, unknown>[] }))
const db = vi.hoisted(() => ({
  listDocuments: vi.fn(async (_db: string, collection: string) => ({
    documents: collection === 'user_devices' ? h.devices : [],
  })),
}))
const setMoverOnline = vi.hoisted(() => vi.fn(async (_db: unknown, i: { isOnline: boolean }) => ({ ok: true, isOnline: i.isOnline, positionWiped: false })))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db }) }))
vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => 'mover_auth' }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/mover-position-server', () => ({ setMoverOnline }))
vi.mock('@/lib/mover-vetting', () => ({ loadVettingConfig: async () => ({ residenceGateFromMs: null }) }))
vi.mock('@/lib/work-hours-server', () => ({ touchWorkDayForUser: vi.fn() }))

import { POST } from '../online/route'

const A = 'install-a-0123456789abcdef'
const B = 'install-b-0123456789abcdef'

const post = (isOnline: boolean, installId: string | null) =>
  POST(
    new NextRequest('http://localhost/api/mover/online', {
      method: 'POST',
      headers: installId ? { 'x-picklt-install': installId } : {},
      body: JSON.stringify({ isOnline }),
    }),
  )

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setMoverOnline.mockClear()
  h.devices = [{ userId: 'mover_auth', installHash: hashInstallId(A, 'pepper'), trusted: true }]
})
afterAll(() => {
  delete process.env.DEVICE_PEPPER
})

describe('POST /api/mover/online', () => {
  it('refuses going online from an untrusted browser', async () => {
    const res = await post(true, B)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ fnCode: 'device.notTrusted', error: 'errors:device.notTrusted' })
    expect(setMoverOnline).not.toHaveBeenCalled()
  })

  it('goes online from a trusted browser, and with no device on file', async () => {
    expect((await post(true, A)).status).toBe(200)
    h.devices = []
    expect((await post(true, B)).status).toBe(200)
  })

  it('going offline is never gated', async () => {
    expect((await post(false, B)).status).toBe(200)
  })

  it('an old page that sends no install id passes while the flag is off', async () => {
    expect((await post(true, null)).status).toBe(200)
  })
})
