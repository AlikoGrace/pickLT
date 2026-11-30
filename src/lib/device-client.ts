/**
 * Browser client for `registerdevice` (plan legal/8 in pickltmobile): the web
 * mover side's "sign-in from a different phone" check and "Your devices".
 * Every action goes straight to the function with the signed-in user's own
 * Appwrite session (the path `calls.ts` uses), carrying this browser's
 * install id.
 */
import { ExecutionMethod } from 'appwrite'

import { functions } from '@/lib/appwrite'
import { parseFunctionResponse } from '@/lib/call-state'
import { getInstallId, INSTALL_KEY } from '@/lib/install-id'

const REGISTER_DEVICE_FUNCTION = process.env.NEXT_PUBLIC_FUNCTION_REGISTER_DEVICE || 'registerdevice'

export type DeviceStatus = 'trusted' | 'first' | 'confirmRequired' | 'noticed'
export type CodeChannel = 'sms' | 'email'

export interface DeviceCheck {
  status: DeviceStatus
  channels: { sms: string | null; email: string | null } | null
}

export interface DeviceRow {
  id: string
  platform: 'android' | 'ios' | 'web' | null
  label: string | null
  trusted: boolean
  lastSeenAt: string | null
  current: boolean
}

async function execute(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const installId = getInstallId()
  const execution = await functions.createExecution({
    functionId: REGISTER_DEVICE_FUNCTION,
    body: JSON.stringify(installId ? { ...body, installId, [INSTALL_KEY]: installId } : body),
    async: false,
    xpath: '/',
    method: ExecutionMethod.POST,
    headers: { 'content-type': 'application/json' },
  })
  return parseFunctionResponse(execution.responseStatusCode, execution.responseBody)
}

/** "Chrome (Windows)" style label, at most 64 characters. */
export function browserLabel(userAgent: string): string {
  const ua = userAgent || ''
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser'
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : ''
  return (os ? `${browser} (${os})` : browser).slice(0, 64)
}

export async function checkDevice(): Promise<DeviceCheck> {
  const res = await execute({
    action: 'check',
    platform: 'web',
    label: browserLabel(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
  })
  const channels = res.channels as DeviceCheck['channels'] | undefined
  return { status: res.status as DeviceStatus, channels: channels ?? null }
}

export async function sendDeviceCode(channel: CodeChannel): Promise<{ channel: CodeChannel; destination: string | null }> {
  const res = await execute({ action: 'sendCode', channel })
  return { channel: res.channel as CodeChannel, destination: typeof res.destination === 'string' ? res.destination : null }
}

export async function confirmDevice(code: string): Promise<void> {
  await execute({ action: 'confirm', code })
}

export async function listDevices(): Promise<DeviceRow[]> {
  const res = await execute({ action: 'list' })
  return Array.isArray(res.devices) ? (res.devices as DeviceRow[]) : []
}

export async function removeDevice(deviceId: string): Promise<void> {
  await execute({ action: 'remove', deviceId })
}

/** The catalog key for a failed call: `errors:<fnCode>` for a device code, else the fallback. */
export function deviceErrorKey(err: unknown, fallback: string): string {
  const code = err && typeof err === 'object' && 'fnCode' in err ? String((err as { fnCode: unknown }).fnCode) : ''
  return code.startsWith('device.') ? `errors:${code}` : fallback
}
