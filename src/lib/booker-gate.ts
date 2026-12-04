import type { Databases } from 'node-appwrite'
import { APPWRITE } from '@/lib/constants'
import { roleGate, type RoleRefusalCode } from '@/lib/role-gate'

/**
 * Only client accounts book (pickltmobile plan auth/6): the web twin of
 * the functions' `booker-gate.js`. Returns the refusal code when the session
 * belongs to a mover or an admin, null when it may book. No users row yet, or
 * a legacy row without a role, books as a client. A failed read throws: the
 * route answers 500 and nothing is booked.
 */
export async function bookerRefusal(databases: Databases, userId: string): Promise<RoleRefusalCode | null> {
  let userType: unknown = null
  try {
    const row = await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.USERS, userId)
    userType = row?.userType ?? null
  } catch (e) {
    if ((e as { code?: number })?.code === 404) return null
    throw e
  }
  const gate = roleGate(userType, 'client')
  return gate.allowed ? null : gate.code
}
