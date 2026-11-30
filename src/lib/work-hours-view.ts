import { formatWorkDuration } from '@/lib/format'
import {
  DEFAULT_WORK_TZ,
  WORK_HOURS_DEFAULT_CONFIG,
  standingFromSnapshot,
  type WorkHoursConfig,
  type WorkSnapshot,
} from '@/lib/work-hours'

/**
 * What the mover dashboard's working-hours card shows (plan legal/9, phase B;
 * port of pickltmover `lib/work-hours-view.ts`): "Today: 5 hr 20 min of 8 hr"
 * with a bar, amber in the last hour, and a reached state. Phase B only
 * informs: nothing here blocks anything, whatever `config.enforced` says.
 */
export type WorkHoursTone = 'normal' | 'lastHour' | 'reached'

export interface WorkHoursCardView {
  workedSeconds: number
  limitSeconds: number
  remainingSeconds: number
  /** 0 to 1, for the bar. */
  progress: number
  tone: WorkHoursTone
  /** Already formatted for the active locale. */
  workedLabel: string
  limitLabel: string
  remainingLabel: string
}

/** `GET /api/mover/work-hours`: the snapshot columns of the driver's own profile, and the settings. */
export interface WorkHoursPayload {
  snapshot: WorkSnapshot | null
  config: WorkHoursConfig
  tz: string
}

/** The working-hours columns of a `mover_profiles` row; every one may be absent on an old row. */
export function workSnapshotFromProfile(profile: Record<string, unknown> | null | undefined): WorkSnapshot | null {
  if (!profile) return null
  const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null)
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    workDate: str(profile.workDate),
    workSecondsToday: num(profile.workSecondsToday),
    workOpenSince: str(profile.workOpenSince),
    workLimitSeconds: num(profile.workLimitSeconds),
    workLimitReached: profile.workLimitReached === true,
    workExtraStatus: str(profile.workExtraStatus),
  }
}

/**
 * The card's state from the profile snapshot at `nowMs`. A snapshot of an
 * earlier day, or a row without the columns, reads as a fresh day: 0 of 8.
 */
export function workHoursCardView(
  snapshot: WorkSnapshot | null | undefined,
  nowMs: number,
  config: WorkHoursConfig = WORK_HOURS_DEFAULT_CONFIG,
  tz: string = DEFAULT_WORK_TZ,
  locale?: string,
): WorkHoursCardView {
  const { workedSeconds, limitSeconds, remainingSeconds, reached } = standingFromSnapshot(snapshot, nowMs, config, tz)
  const tone: WorkHoursTone = reached ? 'reached' : remainingSeconds <= config.warnBeforeSeconds ? 'lastHour' : 'normal'
  return {
    workedSeconds,
    limitSeconds,
    remainingSeconds,
    progress: limitSeconds > 0 ? Math.min(1, workedSeconds / limitSeconds) : 0,
    tone,
    workedLabel: formatWorkDuration(workedSeconds, { locale }),
    limitLabel: formatWorkDuration(limitSeconds, { locale }),
    remainingLabel: formatWorkDuration(remainingSeconds, { locale }),
  }
}
