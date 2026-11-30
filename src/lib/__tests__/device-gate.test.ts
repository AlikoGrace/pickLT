import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  checkDeviceGate,
  deviceGateRefusal,
  gateDecision,
  hashInstallId,
  installIdFrom,
  parseGateEnforced,
  type DeviceGateDb,
} from '../device-gate'
import { browserLabel } from '../device-client'

/**
 * The web port of the device gate (plan legal/8 in pickltmobile). The hash
 * must equal the functions' `device-gate.js` (pickltmobile
 * `__tests__/device-gate.test.ts` checks the same vector).
 */

vi.mock('@/lib/appwrite', () => ({ functions: {} }))

const A = 'install-a-0123456789abcdef'
const B = 'install-b-0123456789abcdef'

function fakeDb(devices: Record<string, unknown>[], config: Record<string, unknown>[] = [], fail = false): DeviceGateDb {
  return {
    listDocuments: vi.fn(async (_db: string, collection: string) => {
      if (fail) throw Object.assign(new Error('Collection not found'), { code: 404 })
      return { documents: collection === 'user_devices' ? devices : config }
    }),
  }
}
const req = (id: string | null) => ({ headers: { get: (n: string) => (n === 'x-picklt-install' ? id : null) } })

beforeEach(() => {
  process.env.DEVICE_PEPPER = 'pepper'
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  delete process.env.DEVICE_PEPPER
  vi.restoreAllMocks()
})

describe('hash and rule', () => {
  it('hashes exactly like the functions (fixed vector)', () => {
    expect(hashInstallId(A, 'pepper')).toBe('59a15e666177cbe539060ba81e3d8b98da66d941265421391ea42d3dc913718d')
  })

  it('decides like device-gate.js', () => {
    expect(gateDecision({ trustedHashes: [], installHash: 'x', enforced: true })).toEqual({ allow: true, reason: 'noDevices' })
    expect(gateDecision({ trustedHashes: ['a'], installHash: 'a', enforced: false })).toEqual({ allow: true, reason: 'trusted' })
    expect(gateDecision({ trustedHashes: ['a'], installHash: 'b', enforced: false })).toEqual({ allow: false, reason: 'unknownInstall' })
    expect(gateDecision({ trustedHashes: ['a'], installHash: null, enforced: false })).toEqual({ allow: true, reason: 'missingInstallLenient' })
    expect(gateDecision({ trustedHashes: ['a'], installHash: null, enforced: true })).toEqual({ allow: false, reason: 'missingInstall' })
    expect(parseGateEnforced('true')).toBe(true)
    expect(parseGateEnforced('false')).toBe(false)
  })

  it('reads only a valid install id from the header', () => {
    expect(installIdFrom(req(A))).toBe(A)
    expect(installIdFrom(req('short'))).toBeNull()
    expect(installIdFrom(req(null))).toBeNull()
  })

  it('labels a browser', () => {
    expect(browserLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36')).toBe('Chrome (Windows)')
    expect(browserLabel('')).toBe('Browser')
  })
})

describe('checkDeviceGate', () => {
  const trusted = [{ userId: 'u1', installHash: hashInstallId(A, 'pepper'), trusted: true }]

  it('refuses an unknown browser and passes the trusted one', async () => {
    expect(await checkDeviceGate(fakeDb(trusted), { userId: 'u1', installId: B, route: 't' })).toEqual({ ok: false, reason: 'unknownInstall' })
    expect((await checkDeviceGate(fakeDb(trusted), { userId: 'u1', installId: A, route: 't' })).ok).toBe(true)
  })

  it('passes an account with no device on file', async () => {
    expect((await checkDeviceGate(fakeDb([]), { userId: 'u1', installId: B, route: 't' })).ok).toBe(true)
  })

  it('passes a missing install id until device_gate_enforced is true', async () => {
    expect(await checkDeviceGate(fakeDb(trusted), { userId: 'u1', installId: null, route: 't' })).toEqual({ ok: true, reason: 'missingInstallLenient' })
    const enforced = fakeDb(trusted, [{ key: 'device_gate_enforced', value: 'true' }])
    expect((await checkDeviceGate(enforced, { userId: 'u1', installId: null, route: 't' })).ok).toBe(false)
  })

  it('fails open without the pepper or the table', async () => {
    delete process.env.DEVICE_PEPPER
    expect((await checkDeviceGate(fakeDb(trusted), { userId: 'u1', installId: B, route: 't' })).reason).toBe('noPepper')
    process.env.DEVICE_PEPPER = 'pepper'
    expect((await checkDeviceGate(fakeDb([], [], true), { userId: 'u1', installId: B, route: 't' })).reason).toBe('lookupFailed')
  })

  it('deviceGateRefusal answers 403 device.notTrusted, or null', async () => {
    const res = await deviceGateRefusal(fakeDb(trusted), req(B), 'u1', 't', 'msg')
    expect(res?.status).toBe(403)
    expect(await res?.json()).toEqual({ ok: false, error: 'msg', fnCode: 'device.notTrusted' })
    expect(await deviceGateRefusal(fakeDb(trusted), req(A), 'u1', 't', 'msg')).toBeNull()
  })
})
