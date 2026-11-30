import { Client, Databases, ID, Permission, Query, Role } from 'node-appwrite';

import { TRACKED_STATUSES, movesOnJob, moverMaySharePosition } from './mover-position.js';

const DATABASE_ID = process.env.APPWRITE_DATABASE_ID;
const MOVER_PROFILES_COLLECTION = process.env.APPWRITE_COLLECTION_MOVER_PROFILES;
const MOVER_LOCATIONS_COLLECTION = process.env.APPWRITE_COLLECTION_MOVER_LOCATIONS;
const MOVES_COLLECTION = process.env.APPWRITE_COLLECTION_MOVES;

// Relationship attributes deserialize as a bare id OR a hydrated object.
const relId = (v) => (!v ? null : typeof v === 'string' ? v : v.$id ?? null);

// Service-day timezone for scheduled start times (the 60-minute lead in
// mover-position.js). Optional: defaults to the platform's home zone.
const PLATFORM_TZ = process.env.PLATFORM_TZ || 'Europe/Berlin';

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * updatemoverlocation
 *
 * Upserts ONE mover_locations row per mover instead of appending a row per ping.
 *
 * Why upsert: `mover_locations.moveId` is a **oneToOne** relationship, so at most
 * one row may reference a given move. Appending meant the first ping of a move
 * succeeded and every later one failed with "Document with the requested ID
 * '<new id>' already exists" — Appwrite interpolates the *new* document id into
 * its uniqueness error, which disguised the constraint violation as an
 * ID.unique() collision. The client consequently never saw the mover move.
 *
 * One row per mover also bounds table growth and turns the client's realtime
 * feed into `*.update` events on a stable document id.
 *
 * The row's `moveId` tag and its reader list are derived server-side from the
 * moves this mover is assigned to (see below), so a ping is correct from any
 * screen, foreground or background.
 */
export default async ({ req, res, log, error }) => {
  // Keep-warm ping (scheduled trigger): short-circuit before any work. Position
  // pings land every ~3 s while a job is live; a cold start stalls the client's
  // view of the mover.
  if (req.headers['x-appwrite-trigger'] === 'schedule') {
    return res.json({ ok: true, warm: true });
  }

  // Startup assertion. A missing id used to be swallowed by a guarded
  // `if (VAR)` and the function would silently do nothing; name it instead.
  // After the keep-warm short-circuit: a scheduled ping does no work and
  // must not turn a misconfiguration into a loop of failed executions.
  const missingEnv = [
    'APPWRITE_COLLECTION_MOVER_LOCATIONS',
    'APPWRITE_COLLECTION_MOVER_PROFILES',
    'APPWRITE_COLLECTION_MOVES',
    'APPWRITE_DATABASE_ID',
  ].filter((k) => !process.env[k]);
  if (missingEnv.length) {
    error(`[updatemoverlocation] missing env: ${missingEnv.join(', ')}`);
    return res.json({ error: 'misconfigured', fnCode: 'generic.misconfigured' }, 500);
  }

  const client = new Client()
    .setEndpoint(process.env.APPWRITE_FUNCTION_API_ENDPOINT)
    .setProject(process.env.APPWRITE_FUNCTION_PROJECT_ID)
    .setKey(req.headers['x-appwrite-key'] ?? '');
  const databases = new Databases(client);

  if (req.method !== 'POST') {
    return res.json({ error: 'Method not allowed', fnCode: 'generic.methodNotAllowed' }, 405);
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { moveId, latitude, longitude, heading, speed } = body;
    // Android reports a fix from a mock-location app as `mocked` (expo-location).
    // Stored, never refused here: only an ARRIVAL on a mocked position is
    // refused (updatemovestatus, BACKLOG item 4). An old build sends nothing,
    // which reads as not mocked.
    const mocked = body.mocked === true || body.isMocked === true;
    const authId = req.headers['x-appwrite-user-id'] ?? null;

    if (!authId) return res.json({ error: 'Unauthenticated', fnCode: 'api.unauthorized' }, 401);
    if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) {
      return res.json({ error: 'latitude and longitude are required', fnCode: 'generic.badRequest' }, 400);
    }
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      return res.json({ error: 'latitude/longitude out of range', fnCode: 'generic.badRequest' }, 400);
    }

    // Resolve the caller's own profile — never trust a body-supplied id.
    const profiles = await databases.listDocuments(DATABASE_ID, MOVER_PROFILES_COLLECTION, [
      Query.equal('userId', authId),
      Query.limit(1),
    ]);
    if (profiles.documents.length === 0) return res.json({ error: 'Not a mover', fnCode: 'mover.notAMover' }, 403);
    const profile = profiles.documents[0];
    const moverProfileId = profile.$id;

    // Which move does this ping belong to, and who may read it? Decided here,
    // from the moves this mover is actually assigned to — never from the
    // client. The mover app streams from every screen, foreground and
    // background (field test 2026-08-25), so it cannot know which of its
    // screens "owns" the row; and a body-supplied moveId used to let any
    // mover grant themselves a stranger's client as a reader and repaint that
    // client's truck marker.
    //
    // ONE row per mover, upserted in place, and Appwrite REPLACES the
    // permission array on every write — so the full set is recomputed each
    // ping. authId is the mover's auth account id; mover_profiles.$id is not.
    let liveMoves = [];
    try {
      const r = await databases.listDocuments(DATABASE_ID, MOVES_COLLECTION, [
        Query.equal('moverProfileId', moverProfileId),
        Query.equal('status', TRACKED_STATUSES),
        Query.limit(10),
      ]);
      liveMoves = r.documents;
    } catch (lookupErr) {
      // Never fail a position ping over the lookup — an online mover keeps
      // their own read and the profile mirror below still feeds discovery.
      // An OFFLINE mover's ping is dropped below: with no moves in hand there
      // is no proof of a job.
      error(`updatemoverlocation: live-move lookup failed: ${lookupErr.message}`);
    }

    // Location is shared only while the mover is online or on a job (plan
    // legal/2, P2). Anything else is dropped HERE, so a build that still pings
    // while offline stores nothing. HTTP 200 on purpose: an old build must not
    // surface an error for a ping the server chose not to keep.
    const nowMs = Date.now();
    if (!moverMaySharePosition({ isOnline: profile.isOnline === true, liveMoves, nowMs, tz: PLATFORM_TZ })) {
      return res.json({ success: true, shared: false, reason: 'offline' });
    }

    // The moves whose client may follow this mover right now. A scheduled move
    // accepted for next week is assigned, but its client has no business
    // reading the mover's position until an hour before the start.
    const jobMoves = movesOnJob(liveMoves, nowMs, PLATFORM_TZ);

    // Tag: the caller's stated move if it is one of theirs (screen intent),
    // else the most advanced live move, else none.
    const rank = (m) => TRACKED_STATUSES.indexOf(m.status);
    const stated = moveId ? jobMoves.find((m) => m.$id === moveId) : null;
    const tagged =
      stated ?? [...jobMoves].sort((a, b) => rank(b) - rank(a))[0] ?? null;

    const payload = {
      moverProfileId,
      moveId: tagged ? tagged.$id : null,
      latitude,
      longitude,
      heading: heading ?? null,
      speed: speed ?? null,
      timestamp: new Date().toISOString(),
    };

    const readers = new Set([authId]);
    for (const m of jobMoves) {
      const clientAuthId = relId(m.clientId);
      if (clientAuthId) readers.add(clientAuthId);
    }
    const locationPermissions = [...readers].map((id) => Permission.read(Role.user(id)));

    // Upsert this mover's single location row.
    const existing = await databases.listDocuments(DATABASE_ID, MOVER_LOCATIONS_COLLECTION, [
      Query.equal('moverProfileId', moverProfileId),
      Query.limit(1),
    ]);
    let rowId = existing.documents[0]?.$id ?? null;

    if (rowId) {
      await databases.updateDocument(
        DATABASE_ID,
        MOVER_LOCATIONS_COLLECTION,
        rowId,
        payload,
        locationPermissions,
      );
    } else {
      try {
        const created = await databases.createDocument(
          DATABASE_ID,
          MOVER_LOCATIONS_COLLECTION,
          ID.unique(),
          payload,
          locationPermissions,
        );
        rowId = created.$id;
      } catch (createErr) {
        // Two first-pings can race; the oneToOne moveId constraint surfaces that
        // as a 409. Re-read and update whichever row landed first.
        if (createErr.code !== 409) throw createErr;
        const raced = await databases.listDocuments(DATABASE_ID, MOVER_LOCATIONS_COLLECTION, [
          Query.equal('moverProfileId', moverProfileId),
          Query.limit(1),
        ]);
        rowId = raced.documents[0]?.$id ?? null;
        if (!rowId) throw createErr;
        await databases.updateDocument(
          DATABASE_ID,
          MOVER_LOCATIONS_COLLECTION,
          rowId,
          payload,
          locationPermissions,
        );
      }
    }

    // Mirror the position onto the profile — the client seeds its marker from
    // here before the first realtime event lands. `locationUpdatedAt` is the
    // freshness stamp discovery filters on (T2: a killed app leaves isOnline
    // stuck true with frozen coords; staleness is how ghosts are excluded).
    //
    // `locationMocked` is the mock-location flag of THIS fix. Until the column
    // exists (`npm run schema:geofence`) the write is retried without it, so
    // deploying this before the schema never drops a position.
    const profilePatch = {
      currentLatitude: latitude,
      currentLongitude: longitude,
      locationUpdatedAt: payload.timestamp,
    };
    try {
      await databases.updateDocument(DATABASE_ID, MOVER_PROFILES_COLLECTION, moverProfileId, {
        ...profilePatch,
        locationMocked: mocked,
      });
    } catch (patchErr) {
      if (!/unknown attribute/i.test(String(patchErr && patchErr.message))) throw patchErr;
      error(`updatemoverlocation: mover_profiles.locationMocked missing (run schema:geofence): ${patchErr.message}`);
      await databases.updateDocument(DATABASE_ID, MOVER_PROFILES_COLLECTION, moverProfileId, profilePatch);
    }

    return res.json({ success: true, shared: true, locationId: rowId });
  } catch (err) {
    error(`Update mover location failed: ${err.message}`);
    return res.json({ error: 'Something went wrong. Please try again.', fnCode: 'generic.unexpected' }, 500);
  }
};
