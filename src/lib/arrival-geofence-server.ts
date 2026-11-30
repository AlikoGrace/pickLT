/**
 * Server half of the arrival geofence (BACKLOG item 4) for the web mover
 * routes: the same rule `updatemovestatus` applies, read from the same stored
 * position (`mover_profiles.currentLatitude/currentLongitude/
 * locationUpdatedAt/locationMocked`).
 *
 * Escape hatch, either one switches the check off:
 *   - env `SERVER_GEOFENCE_ENFORCED=false` on the web app,
 *   - `platform_config` row `server_geofence` = `{"enforced":false}`.
 * An unreadable config row leaves the check on.
 */
import { Query } from 'node-appwrite'

import {
  CONFIG_KEY_SERVER_GEOFENCE,
  arrivalTarget,
  checkArrivalGeofence,
  serverGeofenceEnforced,
  type GeofenceMove,
  type GeofencePosition,
  type GeofenceVerdict,
} from './arrival-geofence'
import { APPWRITE } from './constants'

const PLATFORM_CONFIG = () => process.env.APPWRITE_COLLECTION_PLATFORM_CONFIG || 'platform_config'

/** The slice of `Databases` the check uses (a fake in the tests). */
export interface GeofenceDb {
  listDocuments(db: string, collection: string, queries?: string[]): Promise<{ documents: Record<string, unknown>[] }>
}

/** Is the server check on right now? */
export async function loadServerGeofenceEnforced(databases: GeofenceDb): Promise<boolean> {
  const envValue = process.env.SERVER_GEOFENCE_ENFORCED
  if (!serverGeofenceEnforced(envValue, [])) return false
  try {
    const res = await databases.listDocuments(APPWRITE.DATABASE_ID, PLATFORM_CONFIG(), [
      Query.equal('key', [CONFIG_KEY_SERVER_GEOFENCE]),
      Query.limit(1),
    ])
    return serverGeofenceEnforced(envValue, res.documents as { key?: unknown; value?: unknown }[])
  } catch (err) {
    console.error('[arrival-geofence] config unavailable (check stays on):', err instanceof Error ? err.message : err)
    return true
  }
}

/**
 * The verdict for one transition. Non-arrivals return at once without a read.
 * A skipped check (missing coordinates: fail open) is logged as a warning.
 */
export async function arrivalGeofenceVerdict(
  databases: GeofenceDb,
  input: { moveId: string; newStatus: string; move: GeofenceMove; profile: GeofencePosition; nowMs: number },
): Promise<GeofenceVerdict> {
  if (!arrivalTarget(input.newStatus)) return { ok: true, checked: false, reason: 'notArrival' }
  const enforced = await loadServerGeofenceEnforced(databases)
  const verdict = checkArrivalGeofence({
    newStatus: input.newStatus,
    move: input.move,
    position: input.profile,
    nowMs: input.nowMs,
    enforced,
  })
  if (!verdict.ok) {
    console.warn(
      `[arrival-geofence] refused ${input.moveId} -> ${input.newStatus}: ${verdict.fnCode}` +
        (verdict.distanceM !== null ? ` (${Math.round(verdict.distanceM)} m)` : ''),
    )
  } else if (!verdict.checked && verdict.reason !== 'disabled') {
    console.warn(`[arrival-geofence] skipped ${input.moveId} -> ${input.newStatus}: ${verdict.reason} (fail-open)`)
  }
  return verdict
}
