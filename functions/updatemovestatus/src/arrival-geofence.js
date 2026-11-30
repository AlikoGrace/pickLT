/**
 * Server-side arrival geofence (BACKLOG item 4): the plain-JS port of
 * pickltmobile/lib/arrival-geofence.ts, plus `loadServerGeofenceEnforced`,
 * which exists only on the server.
 *
 * `updatemovestatus` refuses `mover_arrived` / `arrived_destination` unless
 * the mover's stored position (mover_profiles.currentLatitude,
 * currentLongitude, locationUpdatedAt, locationMocked) is fresh, not mocked
 * and within SERVER_GEOFENCE_RADIUS_M of the pickup / drop-off. Missing
 * coordinates on the move, or no stored position at all, FAIL OPEN (the
 * caller logs a warning). The TS module's header has the full rule.
 *
 * Escape hatch: env `SERVER_GEOFENCE_ENFORCED=false` on the function, or the
 * `platform_config` row `server_geofence` = `{"enforced":false}`.
 *
 * Carried byte-identically by every copy of `updatemovestatus`
 * (`check-function-mirrors.sh` SHARED_FILES); `arrival-geofence.test.ts`
 * runs this port and the TS module over the same cases. Edit the TS module
 * first, then this file, then re-copy to every carrier.
 *
 * No imports on purpose: the caller hands in `databases` and `Query`.
 */

export const GEOFENCE_RADIUS_M = 100;
export const SERVER_GEOFENCE_SLACK_M = 50;
export const SERVER_GEOFENCE_RADIUS_M = GEOFENCE_RADIUS_M + SERVER_GEOFENCE_SLACK_M;
export const ARRIVAL_POSITION_MAX_AGE_MS = 3 * 60 * 1000;
export const CONFIG_KEY_SERVER_GEOFENCE = 'server_geofence';

export function arrivalTarget(newStatus) {
  if (newStatus === 'mover_arrived') return 'pickup';
  if (newStatus === 'arrived_destination') return 'dropoff';
  return null;
}

function coord(value, limit) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function point(lat, lng) {
  const latitude = coord(lat, 90);
  const longitude = coord(lng, 180);
  if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) return null;
  return { latitude, longitude };
}

export function distanceMeters(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function serverGeofenceEnforced(envValue, configRows) {
  if (typeof envValue === 'string' && ['false', '0', 'off', 'no'].includes(envValue.trim().toLowerCase())) return false;
  for (const row of configRows ?? []) {
    if (!row || row.key !== CONFIG_KEY_SERVER_GEOFENCE) continue;
    let value = row.value;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        value = null;
      }
    }
    if (value && typeof value === 'object' && value.enforced === false) return false;
  }
  return true;
}

export function checkArrivalGeofence(input) {
  const target = arrivalTarget(input.newStatus);
  if (!target) return { ok: true, checked: false, reason: 'notArrival' };
  if (input.enforced === false) return { ok: true, checked: false, reason: 'disabled' };

  const move = input.move ?? {};
  const address =
    target === 'pickup'
      ? point(move.pickupLatitude, move.pickupLongitude)
      : point(move.dropoffLatitude, move.dropoffLongitude);
  if (!address) return { ok: true, checked: false, reason: 'noTarget' };

  const position = input.position ?? {};
  const here = point(position.currentLatitude, position.currentLongitude);
  if (!here) return { ok: true, checked: false, reason: 'noPosition' };

  const distanceM = distanceMeters(here, address);
  const stampedAt = typeof position.locationUpdatedAt === 'string' ? Date.parse(position.locationUpdatedAt) : NaN;
  const maxAgeMs = input.maxAgeMs ?? ARRIVAL_POSITION_MAX_AGE_MS;
  if (!Number.isFinite(stampedAt) || input.nowMs - stampedAt > maxAgeMs) {
    return { ok: false, target, fnCode: 'move.positionStale', distanceM };
  }
  if (position.locationMocked === true) {
    return { ok: false, target, fnCode: 'move.mockedLocation', distanceM };
  }
  if (distanceM > (input.radiusM ?? SERVER_GEOFENCE_RADIUS_M)) {
    return { ok: false, target, fnCode: target === 'pickup' ? 'move.notAtPickup' : 'move.notAtDropoff', distanceM };
  }
  return { ok: true, checked: true, target, distanceM };
}

/**
 * Is the check on? Reads the env var and the `server_geofence` config row.
 * An unreadable config leaves it ON (the env var can still switch it off).
 */
export async function loadServerGeofenceEnforced({ databases, Query, databaseId, collectionId, envValue, error }) {
  if (!serverGeofenceEnforced(envValue, [])) return false;
  try {
    const res = await databases.listDocuments(databaseId, collectionId || 'platform_config', [
      Query.equal('key', [CONFIG_KEY_SERVER_GEOFENCE]),
      Query.limit(1),
    ]);
    return serverGeofenceEnforced(envValue, res.documents);
  } catch (e) {
    if (typeof error === 'function') error(`arrival-geofence: config unavailable (check stays on): ${e && e.message ? e.message : e}`);
    return true;
  }
}
