/**
 * This browser's random install id (plan legal/8 in pickltmobile).
 *
 * Created on first use and kept in localStorage, across sign-outs: it names
 * the browser, not the account. It is not a secret (the server only stores a
 * peppered hash). Clearing the browser's site data makes a new one, which the
 * server treats as a new phone: the safe direction.
 *
 * Sent as the `x-picklt-install` header on the mover's work and money calls
 * (`installHeaders()`), and in the body of `registerdevice` calls.
 */

export const INSTALL_KEY = 'x-picklt-install'
const STORAGE_KEY = 'picklt_install_id'
const VALID = /^[A-Za-z0-9_-]{16,128}$/

let memory: string | null = null

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // fall through
  }
  let out = ''
  for (let i = 0; i < 16; i += 1) out += Math.floor(Math.random() * 256).toString(16).padStart(2, '0')
  return out
}

/** This browser's id, or null on the server. Never throws. */
export function getInstallId(): string | null {
  if (typeof window === 'undefined') return null
  if (memory) return memory
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored && VALID.test(stored)) return (memory = stored)
    const id = newId()
    window.localStorage.setItem(STORAGE_KEY, id)
    return (memory = id)
  } catch {
    // Storage blocked (private window): an id for this page load only.
    return (memory = newId())
  }
}

/** `{ 'x-picklt-install': id }`, or `{}` when there is none. */
export function installHeaders(): Record<string, string> {
  const id = getInstallId()
  return id ? { [INSTALL_KEY]: id } : {}
}

/** Tests only. */
export function resetInstallIdMemory(): void {
  memory = null
}
