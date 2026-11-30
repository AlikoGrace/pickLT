/**
 * Server-side arrival geofence (BACKLOG item 4).
 *
 * The mover app and the web mover page already refuse "I've arrived" until
 * the mover's live position is within `GEOFENCE_RADIUS_M` of the pickup (or
 * the drop-off). That check runs on the mover's own device, so a modified
 * client, a direct API call or a mock-location app walked straight past it.
 * The server now repeats the check against the position it stored itself
 * (`mover_profiles.currentLatitude/currentLongitude/locationUpdatedAt`,
 * written by `updatemoverlocation` and the web `update-location` route).
 *
 * The rule, in order (`checkArrivalGeofence`):
 *
 *  1. Only `mover_arrived` (pickup) and `arrived_destination` (drop-off) are
 *     checked. Every other transition passes untouched.
 *  2. Switched off (`SERVER_GEOFENCE_ENFORCED=false` on the function or the
 *     web app, or `platform_config.server_geofence` = `{"enforced":false}`):
 *     passes.
 *  3. FAIL OPEN on missing data: a move without coordinates for that address,
 *     or a mover with no stored position at all, passes. The caller logs a
 *     warning. A real move must never be stuck because a geocode or a
 *     permission prompt failed; the app-side check still applies there.
 *  4. A stored position older than `ARRIVAL_POSITION_MAX_AGE_MS` (the same
 *     3 minutes discovery uses to drop a ghost mover) is refused:
 *     `move.positionStale`.
 *  5. A position the phone reported as mocked (Android's `mocked` flag,
 *     stored as `mover_profiles.locationMocked`) is refused:
 *     `move.mockedLocation`.
 *  6. Farther than `SERVER_GEOFENCE_RADIUS_M` from the address is refused:
 *     `move.notAtPickup` / `move.notAtDropoff`.
 *
 * The server radius is the app radius plus `SERVER_GEOFENCE_SLACK_M`: the
 * stored position is the last ping, not the fix on screen, and two fixes of a
 * parked phone can differ by tens of metres. The app flushes its newest fix
 * just before an arrival, so in practice the two are seconds apart.
 *
 * The device-test trick (set a move's drop-off to the phone's own position)
 * keeps working: the check reads the coordinates stored on the move.
 *
 * Pure: no clock, no I/O. Callers pass `nowMs`.
 *
 * MIRRORS. Byte-identical in pickltmover `lib/`, pickltadmin `src/lib/`
 * (`scripts/check-lib-mirrors.sh`) and pickLT `src/lib/`. The functions carry
 * the plain-JS port `functions/updatemovestatus/src/arrival-geofence.js`;
 * `__tests__/arrival-geofence.test.ts` runs both over one table of cases.
 * Edit this file first, then the port, then copy both to every carrier.
 */

/** How close the app and the web page require the mover to be before "arrived". */
export const GEOFENCE_RADIUS_M = 100;

/** Extra room the server allows for the gap between the last ping and the screen. */
export const SERVER_GEOFENCE_SLACK_M = 50;

/** The radius the server enforces. */
export const SERVER_GEOFENCE_RADIUS_M = GEOFENCE_RADIUS_M + SERVER_GEOFENCE_SLACK_M;

/**
 * A stored position older than this cannot prove an arrival. Same window as
 * `LOCATION_STALE_MS` (discovery, broadcast, priority requests).
 */
export const ARRIVAL_POSITION_MAX_AGE_MS = 3 * 60 * 1000;

/** `platform_config` key of the escape hatch. Value: `{"enforced": false}` switches it off. */
export const CONFIG_KEY_SERVER_GEOFENCE = 'server_geofence';

export type ArrivalTarget = 'pickup' | 'dropoff';

export type GeofenceRefusalCode =
  | 'move.notAtPickup'
  | 'move.notAtDropoff'
  | 'move.positionStale'
  | 'move.mockedLocation';

export type GeofenceVerdict =
  | { ok: true; checked: false; reason: 'notArrival' | 'disabled' | 'noTarget' | 'noPosition' }
  | { ok: true; checked: true; target: ArrivalTarget; distanceM: number }
  | { ok: false; target: ArrivalTarget; fnCode: GeofenceRefusalCode; distanceM: number | null };

/** The move columns the check reads. */
export interface GeofenceMove {
  pickupLatitude?: unknown;
  pickupLongitude?: unknown;
  dropoffLatitude?: unknown;
  dropoffLongitude?: unknown;
}

/** The mover_profiles columns the check reads. */
export interface GeofencePosition {
  currentLatitude?: unknown;
  currentLongitude?: unknown;
  locationUpdatedAt?: unknown;
  locationMocked?: unknown;
}

/** Which address a status confirms the mover has reached, or null. */
export function arrivalTarget(newStatus: unknown): ArrivalTarget | null {
  if (newStatus === 'mover_arrived') return 'pickup';
  if (newStatus === 'arrived_destination') return 'dropoff';
  return null;
}

function coord(value: unknown, limit: number): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function point(lat: unknown, lng: unknown): { latitude: number; longitude: number } | null {
  const latitude = coord(lat, 90);
  const longitude = coord(lng, 180);
  // 0,0 is the classic "never geocoded" placeholder, not an address.
  if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) return null;
  return { latitude, longitude };
}

/** Great-circle distance in metres (haversine, mean Earth radius). */
export function distanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Is the server check on? Off when the env var says so (`false`, `0`, `off`,
 * `no`) or when the config row says `"enforced": false`. Anything else,
 * including a missing or unreadable row, leaves it on.
 */
export function serverGeofenceEnforced(envValue: unknown, configRows?: readonly { key?: unknown; value?: unknown }[] | null): boolean {
  if (typeof envValue === 'string' && ['false', '0', 'off', 'no'].includes(envValue.trim().toLowerCase())) return false;
  for (const row of configRows ?? []) {
    if (!row || row.key !== CONFIG_KEY_SERVER_GEOFENCE) continue;
    let value: unknown = row.value;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        value = null;
      }
    }
    if (value && typeof value === 'object' && (value as { enforced?: unknown }).enforced === false) return false;
  }
  return true;
}

/** The arrival rule. See the file header for the order of the checks. */
export function checkArrivalGeofence(input: {
  newStatus: unknown;
  move: GeofenceMove | null | undefined;
  position: GeofencePosition | null | undefined;
  nowMs: number;
  enforced?: boolean;
  radiusM?: number;
  maxAgeMs?: number;
}): GeofenceVerdict {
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
