/**
 * Sign-in from a different phone (plan legal/8 in pickltmobile): the web port
 * of `functions/<fn>/src/device-gate.js` for the web mover routes.
 *
 * The browser keeps a random install id in localStorage (`install-id.ts`) and
 * sends it as the `x-picklt-install` header on the mover's work and money
 * calls. These routes refuse with `device.notTrusted` (403) when the mover
 * has trusted devices on file (`user_devices`, written by the
 * `registerdevice` function) and this browser is not one of them.
 *
 * Same passes as the functions: no trusted device on file; no install id
 * while `platform_config.device_gate_enforced` is not true (logged); no
 * `DEVICE_PEPPER` on the web app or no `user_devices` table yet (logged).
 *
 * The hash MUST equal the functions' (same `DEVICE_PEPPER` value on Vercel and
 * on the functions); `__tests__/device-gate.test.ts` checks the fixed vector
 * the functions' test checks too.
 */
import { createHash } from 'node:crypto'
import { Query } from 'node-appwrite'
import { NextResponse } from 'next/server'

import { APPWRITE } from './constants'

export const INSTALL_KEY = 'x-picklt-install'
export const CONFIG_KEY_DEVICE_GATE = 'device_gate_enforced'
export const DEVICE_NOT_TRUSTED = 'device.notTrusted'

const INSTALL_ID_RE = /^[A-Za-z0-9_-]{16,128}$/

const DEVICES = () => process.env.APPWRITE_COLLECTION_USER_DEVICES || 'user_devices'
const PLATFORM_CONFIG = () => process.env.APPWRITE_COLLECTION_PLATFORM_CONFIG || 'platform_config'

export function isValidInstallId(value: unknown): value is string {
  return typeof value === 'string' && INSTALL_ID_RE.test(value)
}

/** SHA-256 hex of `<pepper>:<installId>`, exactly as the functions hash it. */
export function hashInstallId(installId: string, pepper: string): string {
  return createHash('sha256').update(`${pepper}:${installId}`).digest('hex')
}

export type GateReason = 'noDevices' | 'missingInstall' | 'missingInstallLenient' | 'trusted' | 'unknownInstall'

export function gateDecision(input: {
  trustedHashes: readonly (string | null | undefined)[]
  installHash: string | null
  enforced: boolean
}): { allow: boolean; reason: GateReason } {
  const trusted = input.trustedHashes.filter((h): h is string => !!h)
  if (trusted.length === 0) return { allow: true, reason: 'noDevices' }
  if (!input.installHash) {
    return input.enforced ? { allow: false, reason: 'missingInstall' } : { allow: true, reason: 'missingInstallLenient' }
  }
  if (trusted.includes(input.installHash)) return { allow: true, reason: 'trusted' }
  return { allow: false, reason: 'unknownInstall' }
}

export function parseGateEnforced(value: unknown): boolean {
  if (value === true) return true
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (raw === 'true') return true
  try {
    const parsed = JSON.parse(raw)
    return parsed === true || (!!parsed && typeof parsed === 'object' && (parsed as { enforced?: unknown }).enforced === true)
  } catch {
    return false
  }
}

/** The slice of `Databases` the gate uses (a fake in the tests). */
export interface DeviceGateDb {
  listDocuments(db: string, collection: string, queries?: string[]): Promise<{ documents: Record<string, unknown>[] }>
}

/** The install id a request carries in its header, or null. */
export function installIdFrom(request: { headers?: { get?(name: string): string | null } } | null | undefined): string | null {
  const value = typeof request?.headers?.get === 'function' ? request.headers.get(INSTALL_KEY) : null
  return isValidInstallId(value) ? value : null
}

/** `{ ok: true }` or `{ ok: false, reason }`. Never throws. */
export async function checkDeviceGate(
  databases: DeviceGateDb,
  input: { userId: string; installId: string | null; route: string },
): Promise<{ ok: boolean; reason: string }> {
  const pepper = process.env.DEVICE_PEPPER
  if (!pepper) {
    console.warn(`[device-gate ${input.route}] DEVICE_PEPPER not set; gate skipped for ${input.userId}`)
    return { ok: true, reason: 'noPepper' }
  }
  let rows: Record<string, unknown>[]
  try {
    const res = await databases.listDocuments(APPWRITE.DATABASE_ID, DEVICES(), [
      Query.equal('userId', [input.userId]),
      Query.equal('trusted', [true]),
      Query.limit(100),
    ])
    rows = res.documents
  } catch (err) {
    console.error(`[device-gate ${input.route}] device lookup failed for ${input.userId} (passing):`, err instanceof Error ? err.message : err)
    return { ok: true, reason: 'lookupFailed' }
  }
  const installHash = isValidInstallId(input.installId) ? hashInstallId(input.installId, pepper) : null
  const trustedHashes = rows.map((r) => (typeof r.installHash === 'string' ? r.installHash : null))
  let enforced = false
  if (!installHash && trustedHashes.some(Boolean)) {
    try {
      const res = await databases.listDocuments(APPWRITE.DATABASE_ID, PLATFORM_CONFIG(), [
        Query.equal('key', [CONFIG_KEY_DEVICE_GATE]),
        Query.limit(1),
      ])
      enforced = parseGateEnforced(res.documents[0]?.value)
    } catch {
      enforced = false
    }
  }
  const decision = gateDecision({ trustedHashes, installHash, enforced })
  if (decision.reason === 'missingInstallLenient') {
    console.warn(`[device-gate ${input.route}] no install id from ${input.userId}; passing while ${CONFIG_KEY_DEVICE_GATE} is off`)
  }
  if (!decision.allow) console.warn(`[device-gate ${input.route}] refused ${input.userId}: ${decision.reason}`)
  return { ok: decision.allow, reason: decision.reason }
}

/** For a route: `null` to go on, or the 403 `device.notTrusted` response. */
export async function deviceGateRefusal(
  databases: DeviceGateDb,
  request: { headers?: { get?(name: string): string | null } } | null | undefined,
  userId: string,
  route: string,
  message: string,
): Promise<NextResponse | null> {
  const gate = await checkDeviceGate(databases, { userId, installId: installIdFrom(request), route })
  if (gate.ok) return null
  return NextResponse.json({ ok: false, error: message, fnCode: DEVICE_NOT_TRUSTED }, { status: 403 })
}
