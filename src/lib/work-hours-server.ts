/**
 * Server half of driver working hours on the web (plan `legal/9.working-hours.md`,
 * phase A): the port of `touchWorkDay` / `loadWorkHoursConfig` in
 * `functions/<fn>/src/work-hours.js`, for the routes that port the functions
 * which start or stop work (online switch, accept, status updates, payment
 * confirmation, cancellation).
 *
 * Measures only: nothing here refuses anything. Optional: without
 * `APPWRITE_COLLECTION_MOVER_WORK_DAYS` every call answers `misconfigured`
 * and touches nothing, so the routes behave exactly as before the feature.
 *
 * Never throws. The caller's own work has already succeeded and must not be
 * undone by a failed count. `work-hours-server.test.ts` runs this port and the
 * function copy over the same fake database.
 */
import { Query } from 'node-appwrite'

import { APPWRITE, PLATFORM_TZ } from './constants'
import { TRACKED_STATUSES, isOnJob } from './mover-position'
import {
  CONFIG_KEY_WORK_HOURS,
  WORK_HOURS_DEFAULT_CONFIG,
  accrueUntil,
  isMoveStageStale,
  isWorking,
  moveStageCutoffMs,
  parseWorkHoursConfig,
  standingFromSnapshot,
  stateFromSnapshot,
  workDayRowId,
  workLimitSeconds,
  workSnapshotPatch,
  type WorkDayState,
  type WorkHoursConfig,
  type WorkStanding,
} from './work-hours'

type AnyDoc = Record<string, any>

/** The slice of `Databases` these operations use (a fake in the tests). */
export interface WorkHoursDb {
  listDocuments(db: string, collection: string, queries?: string[]): Promise<{ documents: AnyDoc[] }>
  getDocument(db: string, collection: string, id: string): Promise<AnyDoc>
  createDocument(db: string, collection: string, id: string, data: AnyDoc, permissions?: string[]): Promise<AnyDoc>
  updateDocument(db: string, collection: string, id: string, data: AnyDoc, permissions?: string[]): Promise<AnyDoc>
}

const PLATFORM_CONFIG_COLLECTION = 'platform_config'

/** The `mover_work_days` collection id, or '' when not configured. */
export function workDaysCollection(): string {
  return process.env.APPWRITE_COLLECTION_MOVER_WORK_DAYS || ''
}

function idOf(value: unknown): string | null {
  if (!value) return null
  if (typeof value === 'string') return value
  const id = (value as { $id?: unknown }).$id
  return typeof id === 'string' ? id : null
}

function isNotFound(e: unknown): boolean {
  const err = e as { code?: number; type?: string; message?: string } | null
  return !!err && (err.code === 404 || /not.?found/i.test(String(err.type || err.message || '')))
}

function isConflict(e: unknown): boolean {
  const err = e as { code?: number; type?: string; message?: string } | null
  return !!err && (err.code === 409 || /already.?exists/i.test(String(err.type || err.message || '')))
}

/** The `work_hours` config row; the defaults (never enforcing) when it cannot be read. */
export async function loadWorkHoursConfig(databases: WorkHoursDb): Promise<WorkHoursConfig> {
  try {
    const res = await databases.listDocuments(APPWRITE.DATABASE_ID, PLATFORM_CONFIG_COLLECTION, [
      Query.equal('key', [CONFIG_KEY_WORK_HOURS]),
      Query.limit(1),
    ])
    return parseWorkHoursConfig(res.documents as { key?: string; value?: unknown }[])
  } catch (err) {
    console.error('[work-hours] config unavailable (defaults apply):', err)
    return { ...WORK_HOURS_DEFAULT_CONFIG }
  }
}

/**
 * Statuses in which a move is under way and its time is working time: from
 * starting the route to the end of unloading (same list as `work-hours.js`).
 */
export const WORK_ACTIVE_STATUSES = ['mover_en_route', 'mover_arrived', 'loading', 'in_transit', 'arrived_destination', 'unloading'] as const

export interface TouchOptions {
  nowMs?: number
  tz?: string
  /** The `isOnline` value just written; read from the profile when absent. */
  isOnline?: boolean
  /** A move that just ended: its row can still read back live. */
  excludeMoveId?: string | null
  config?: WorkHoursConfig
}

/** A live move past its stage allowance (plan legal/9.1): it no longer counts as work. */
export interface StaleMove {
  $id: string
  handle: string | null
  status: string
  cutoffAt: string
}

export type TouchResult =
  | { ok: false; reason: 'misconfigured' | 'error' }
  | {
      ok: true
      changed: boolean
      standing: WorkStanding
      today: WorkDayState
      todayRow: AnyDoc | null
      config: WorkHoursConfig
      staleMoves: StaleMove[]
    }

/**
 * Brings one driver's working time up to now and writes what changed (the
 * `mover_work_days` rows and the snapshot on `mover_profiles`). Same rules and
 * the same writes as `touchWorkDay` in the functions.
 */
export async function touchWorkDay(databases: WorkHoursDb, moverProfileId: string, opts: TouchOptions = {}): Promise<TouchResult> {
  // The collection id first: without it nothing else is read (not even the
  // constants), so a route behaves exactly as before the feature.
  const workDays = workDaysCollection()
  if (!moverProfileId || !workDays) return { ok: false, reason: 'misconfigured' }
  const db = APPWRITE.DATABASE_ID
  const profiles = APPWRITE.COLLECTIONS.MOVER_PROFILES
  if (!db || !profiles) return { ok: false, reason: 'misconfigured' }
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now()
  const tz = opts.tz || PLATFORM_TZ
  try {
    const profile = await databases.getDocument(db, profiles, moverProfileId)
    const state = stateFromSnapshot(profile, nowMs, tz)

    // Always looked up: being online says nothing about working any more.
    // A move left in one stage past its allowance stops counting at its
    // cut-off (plan legal/9.1); it is reported back as `staleMoves`.
    const live = await databases.listDocuments(db, APPWRITE.COLLECTIONS.MOVES, [
      Query.equal('moverProfileId', moverProfileId),
      Query.equal('status', [...WORK_ACTIVE_STATUSES]),
      Query.limit(10),
    ])
    let onJob = false
    let closeAtMs: number | null = null
    const staleMoves: StaleMove[] = []
    for (const m of live.documents) {
      if (m.$id === opts.excludeMoveId) continue
      if (isMoveStageStale(m, nowMs)) {
        const cutoff = moveStageCutoffMs(m) as number
        staleMoves.push({ $id: m.$id, handle: m.handle || null, status: m.status, cutoffAt: new Date(cutoff).toISOString() })
        closeAtMs = closeAtMs == null ? cutoff : Math.max(closeAtMs, cutoff)
      } else {
        onJob = true
      }
    }
    const working = isWorking({ onJob })
    const config = opts.config ?? (await loadWorkHoursConfig(databases))
    const result = accrueUntil(state, working, nowMs, closeAtMs, tz)
    const today = result.days[result.days.length - 1]
    const extraStatus: string = profile.workDate === today.serviceDate && profile.workExtraStatus ? profile.workExtraStatus : 'none'
    const standing = standingFromSnapshot(
      { workDate: today.serviceDate, workSecondsToday: today.workedSeconds, workOpenSince: today.openSince, workExtraStatus: extraStatus },
      nowMs,
      config,
      tz,
    )
    const limitFlipped = (profile.workLimitReached === true) !== standing.reached
    let todayRow: AnyDoc | null = null
    if (result.changed || limitFlipped) {
      const driverUserId = idOf(profile.userId)
      for (const day of result.days) {
        const isToday = day === today
        const empty = day.workedSeconds === 0 && !day.openSince
        if (empty && (!isToday || !limitFlipped)) continue
        const id = workDayRowId(moverProfileId, day.serviceDate)
        const patch: AnyDoc = { workedSeconds: day.workedSeconds, openSince: day.openSince }
        if (isToday) patch.limitSeconds = standing.limitSeconds
        let row: AnyDoc
        try {
          row = await databases.updateDocument(db, workDays, id, patch)
        } catch (e) {
          if (!isNotFound(e)) throw e
          try {
            row = await databases.createDocument(db, workDays, id, {
              moverProfileId,
              driverUserId,
              serviceDate: day.serviceDate,
              workedSeconds: day.workedSeconds,
              openSince: day.openSince,
              limitSeconds: isToday ? standing.limitSeconds : workLimitSeconds('none', config),
              extraStatus: 'none',
            })
          } catch (e2) {
            // Another writer created it a moment ago: update theirs.
            if (!isConflict(e2)) throw e2
            row = await databases.updateDocument(db, workDays, id, patch)
          }
        }
        if (isToday) todayRow = row
      }
      await databases.updateDocument(db, profiles, moverProfileId, workSnapshotPatch(today, standing, extraStatus))
    }
    return { ok: true, changed: result.changed || limitFlipped, standing, today, todayRow, config, staleMoves }
  } catch (err) {
    console.error(`[work-hours] touch for ${moverProfileId} failed:`, err)
    return { ok: false, reason: 'error' }
  }
}

/**
 * A move changed status (or was assigned): bring its driver's count up to now.
 * A status that is no longer live (completed, cancelled) is excluded from the
 * "on a job" check. No-op for a move without a driver. Never throws.
 */
export async function touchWorkDayForMove(
  databases: WorkHoursDb,
  move: { $id: string; moverProfileId?: unknown },
  newStatus: string,
  opts: Omit<TouchOptions, 'excludeMoveId'> = {},
): Promise<TouchResult | null> {
  const moverProfileId = idOf(move.moverProfileId)
  if (!moverProfileId) return null
  const ended = !TRACKED_STATUSES.includes(newStatus)
  return touchWorkDay(databases, moverProfileId, { ...opts, excludeMoveId: ended ? move.$id : null })
}

/**
 * The same for a driver known by their auth account id (the online switch,
 * whose result does not carry the profile id). Never throws.
 */
export async function touchWorkDayForUser(databases: WorkHoursDb, userId: string, opts: TouchOptions = {}): Promise<TouchResult> {
  if (!userId || !workDaysCollection()) return { ok: false, reason: 'misconfigured' }
  try {
    const res = await databases.listDocuments(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVER_PROFILES, [
      Query.equal('userId', userId),
      Query.limit(1),
    ])
    const profileId = res.documents[0]?.$id
    if (typeof profileId !== 'string') return { ok: false, reason: 'error' }
    return await touchWorkDay(databases, profileId, opts)
  } catch (err) {
    console.error(`[work-hours] profile lookup for ${userId} failed:`, err)
    return { ok: false, reason: 'error' }
  }
}
