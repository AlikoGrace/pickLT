/**
 * Driver working hours (plan `.agent/plans/legal/9.working-hours.md`).
 *
 * A driver may work through the app for 8 hours per service day (day
 * boundaries in the platform zone), 4 more on request once an administrator
 * approves and the driver accepts the extra-hours terms. Working time is the
 * time the driver is on a job, from starting the route to the end of
 * unloading (owner 2026-12-05). A move left in one stage past its allowance
 * stops counting at its cut-off (plan legal/9.1).
 *
 * Phases A (measure) and B (show) ship with `enforced: false`: the hours are
 * counted and shown, nothing is blocked. Phase C (enforce) waits for the
 * lawyer (plan legal/5, section 6, question 1).
 *
 * How time is stored. Each driver has a snapshot on `mover_profiles`:
 * `workDate` (the service day it describes), `workSecondsToday` (CLOSED
 * seconds of that day) and `workOpenSince` (start of the segment still
 * running, or null). The running segment is never written minute by minute:
 * the live total is `workSecondsToday + (now - workOpenSince)`. A write is
 * needed only when the driver starts or stops working, when a day turns over,
 * and when a notice or the limit is due. That keeps two writers (the sweep
 * and a trigger) from adding the same minutes twice, and a sweep that runs
 * late loses nothing because everything is computed from timestamps.
 * `mover_work_days` keeps one row per driver per day for the admin history.
 *
 * No clock and no I/O: callers pass `nowMs`, the zone and the parsed config.
 *
 * MIRRORS. Byte-identical in pickltmover `lib/` and pickltadmin `src/lib/`
 * (`scripts/check-lib-mirrors.sh`) and in pickLT `src/lib/`. The server
 * functions carry the plain-JS port `functions/<fn>/src/work-hours.js`
 * (`SHARED_FILES` in `scripts/check-function-mirrors.sh`); the parity test
 * runs both over the same cases. Edit here, then re-copy.
 */

export const DEFAULT_WORK_TZ = 'Europe/Berlin';
export const CONFIG_KEY_WORK_HOURS = 'work_hours';

export type ExtraStatus = 'none' | 'requested' | 'approved' | 'declined' | 'accepted';
export type ExtraReason = 'on_move' | 'more_work';

export const EXTRA_STATUSES: readonly ExtraStatus[] = ['none', 'requested', 'approved', 'declined', 'accepted'];
export const EXTRA_REASONS: readonly ExtraReason[] = ['on_move', 'more_work'];

export interface WorkHoursConfig {
  /** The normal day: 8 hours. */
  dailySeconds: number;
  /** What an approved and accepted request adds: 4 hours. */
  extraSeconds: number;
  /** The "one hour left" notice, and from when extra hours may be requested. */
  warnBeforeSeconds: number;
  /** False in phases A and B: measured and shown, nothing blocked. */
  enforced: boolean;
  extraTermsVersion: string;
}

export const WORK_HOURS_DEFAULT_CONFIG: WorkHoursConfig = {
  dailySeconds: 8 * 3600,
  extraSeconds: 4 * 3600,
  warnBeforeSeconds: 3600,
  enforced: false,
  extraTermsVersion: '1',
};

/** The working-hours columns of a `mover_profiles` row. Every one may be absent on an old row. */
export interface WorkSnapshot {
  workDate?: string | null;
  workSecondsToday?: number | null;
  workOpenSince?: string | null;
  workLimitSeconds?: number | null;
  workLimitReached?: boolean | null;
  workExtraStatus?: string | null;
}

/** One service day of one driver: the state `accrue` reads and writes. */
export interface WorkDayState {
  serviceDate: string;
  workedSeconds: number;
  /** ISO start of the running segment, or null. */
  openSince: string | null;
}

export interface WorkStanding {
  workedSeconds: number;
  limitSeconds: number;
  remainingSeconds: number;
  reached: boolean;
  /** Within the last hour of the normal day and no request made yet. */
  canRequestExtra: boolean;
  /** The "one hour left" notice is due (the caller dedupes on `warnedAt`). */
  warnDue: boolean;
}

// ── Config ──────────────────────────────────────────────────────────────────

function positiveInt(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
}

/**
 * The `work_hours` row of `platform_config` (value: a JSON object). A missing
 * or unreadable row gives the defaults, which never enforce anything.
 */
export function parseWorkHoursConfig(rows: readonly ({ key?: string; value?: unknown } | null | undefined)[] | null | undefined): WorkHoursConfig {
  const config: WorkHoursConfig = { ...WORK_HOURS_DEFAULT_CONFIG };
  for (const row of rows ?? []) {
    if (!row || row.key !== CONFIG_KEY_WORK_HOURS) continue;
    let value: Record<string, unknown> | null = null;
    if (typeof row.value === 'string') {
      try {
        const parsed: unknown = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed as Record<string, unknown>;
      } catch {
        value = null;
      }
    } else if (row.value && typeof row.value === 'object' && !Array.isArray(row.value)) {
      value = row.value as Record<string, unknown>;
    }
    if (!value) continue;
    config.dailySeconds = positiveInt(value.dailySeconds, config.dailySeconds, 24 * 3600);
    config.extraSeconds = positiveInt(value.extraSeconds, config.extraSeconds, 24 * 3600);
    config.warnBeforeSeconds = positiveInt(value.warnBeforeSeconds, config.warnBeforeSeconds, 24 * 3600);
    config.enforced = value.enforced === true;
    if (typeof value.extraTermsVersion === 'string' && value.extraTermsVersion.trim() !== '') {
      config.extraTermsVersion = value.extraTermsVersion.trim();
    }
  }
  return config;
}

// ── Service days ────────────────────────────────────────────────────────────

/** `YYYY-MM-DD` of the instant in the zone (falls back to UTC on a bad zone). */
export function workServiceDate(nowMs: number, tz: string = DEFAULT_WORK_TZ): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  if (y.length !== 4 || m.length !== 2 || d.length !== 2) return new Date(nowMs).toISOString().slice(0, 10);
  return `${y}-${m}-${d}`;
}

/** The zone's offset from UTC at an instant, in ms (0 on a bad zone). */
function zoneOffsetMs(tz: string, utcMs: number): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    // NOT a display locale: 'en-US' is a fixed parsing anchor for formatToParts.
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(utcMs));
  } catch {
    return 0;
  }
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** The instant the service day `YYYY-MM-DD` begins in the zone (local midnight). */
export function serviceDayStartMs(serviceDate: string, tz: string = DEFAULT_WORK_TZ): number {
  const [y, m, d] = serviceDate.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d);
  // Two passes settle the offset across a DST change.
  let guess = wall - zoneOffsetMs(tz, wall);
  guess = wall - zoneOffsetMs(tz, guess);
  return guess;
}

/** The instant the service day after the one containing `ms` begins. */
export function nextServiceDayStartMs(ms: number, tz: string = DEFAULT_WORK_TZ): number {
  const [y, m, d] = workServiceDate(ms, tz).split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return serviceDayStartMs(next, tz);
}

/** Splits `[fromMs, toMs)` at local midnights: whole seconds per service day. */
export function splitByServiceDay(fromMs: number, toMs: number, tz: string = DEFAULT_WORK_TZ): { serviceDate: string; seconds: number }[] {
  const out: { serviceDate: string; seconds: number }[] = [];
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return out;
  let cursor = fromMs;
  // A guard against a runaway loop on a broken zone: no segment spans 60 days.
  for (let i = 0; i < 60 && cursor < toMs; i += 1) {
    const boundary = nextServiceDayStartMs(cursor, tz);
    const end = boundary > cursor && boundary < toMs ? boundary : toMs;
    const seconds = Math.floor(end / 1000) - Math.floor(cursor / 1000);
    if (seconds > 0) out.push({ serviceDate: workServiceDate(cursor, tz), seconds });
    cursor = end;
  }
  return out;
}

// ── Accrual ─────────────────────────────────────────────────────────────────

/**
 * Working means actively on a job: a move under way, from starting the route
 * to the end of unloading (owner 2026-12-05). Being online and waiting for
 * work is not working time, nor is an accepted move not yet started or a
 * finished one waiting for payment. `isOnline` is accepted and ignored.
 */
export function isWorking(input: { isOnline?: boolean | null; onJob?: boolean | null } | null | undefined): boolean {
  return !!input && input.onJob === true;
}

function parseMs(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** The day state a snapshot describes (an empty day when there is none). */
export function stateFromSnapshot(snapshot: WorkSnapshot | null | undefined, nowMs: number, tz: string = DEFAULT_WORK_TZ): WorkDayState {
  const date = typeof snapshot?.workDate === 'string' && snapshot.workDate ? snapshot.workDate : workServiceDate(nowMs, tz);
  const worked = typeof snapshot?.workSecondsToday === 'number' && snapshot.workSecondsToday > 0 ? Math.floor(snapshot.workSecondsToday) : 0;
  const open = parseMs(snapshot?.workOpenSince);
  return { serviceDate: date, workedSeconds: worked, openSince: open == null ? null : new Date(open).toISOString() };
}

export interface AccrueResult {
  /**
   * The final state of every service day touched, oldest first. The last
   * entry is always today. Earlier entries are days the running segment
   * reached into and that are now closed (their `openSince` is null).
   */
  days: WorkDayState[];
  /** False when nothing needs writing (still working within the same day, or still idle). */
  changed: boolean;
}

/**
 * Brings a driver's time up to `nowMs`. `working` is whether they are working
 * NOW (after whatever just happened). A running segment is closed when they
 * stopped, kept open when they did not, and split at every local midnight it
 * crossed; a new one opens when they start. A segment that starts in the
 * future (a clock skew) is treated as starting now.
 */
export function accrue(state: WorkDayState, working: boolean, nowMs: number, tz: string = DEFAULT_WORK_TZ): AccrueResult {
  const today = workServiceDate(nowMs, tz);
  const openMs = parseMs(state.openSince);
  const start = openMs == null ? null : Math.min(openMs, nowMs);
  const sameDay = state.serviceDate === today;

  if (start == null) {
    const base = sameDay ? state.workedSeconds : 0;
    const opened = working ? new Date(nowMs).toISOString() : null;
    const days: WorkDayState[] = [];
    if (!sameDay && state.workedSeconds > 0) days.push({ serviceDate: state.serviceDate, workedSeconds: state.workedSeconds, openSince: null });
    days.push({ serviceDate: today, workedSeconds: base, openSince: opened });
    return { days, changed: working || !sameDay };
  }

  const pieces = splitByServiceDay(start, nowMs, tz);
  const totals = new Map<string, number>();
  totals.set(state.serviceDate, state.workedSeconds);
  for (const p of pieces) {
    if (p.serviceDate === today && working) continue; // still running: stays open
    totals.set(p.serviceDate, (totals.get(p.serviceDate) ?? 0) + p.seconds);
  }
  if (!totals.has(today)) totals.set(today, 0);

  const days: WorkDayState[] = [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([serviceDate, workedSeconds]) => ({ serviceDate, workedSeconds, openSince: null }));
  const last = days[days.length - 1];
  if (working) {
    // The segment keeps running; from today's midnight when it began earlier.
    const todayStart = serviceDayStartMs(today, tz);
    last.openSince = new Date(Math.max(start, todayStart)).toISOString();
  }
  const changed = !working || !sameDay;
  return { days, changed };
}

/**
 * `accrue`, except that a driver who is no longer working stopped at
 * `closeAtMs` (the cut-off of a stale move) rather than now. The segment is
 * closed at `closeAtMs`, never before it opened, and the days after it are
 * rolled over to `nowMs` like any idle driver's. With `working`, no cut-off or
 * a cut-off not in the past, it is plain `accrue`.
 */
export function accrueUntil(
  state: WorkDayState,
  working: boolean,
  nowMs: number,
  closeAtMs: number | null | undefined,
  tz: string = DEFAULT_WORK_TZ,
): AccrueResult {
  const openMs = parseMs(state.openSince);
  if (working || openMs == null || typeof closeAtMs !== 'number' || !Number.isFinite(closeAtMs) || closeAtMs >= nowMs) {
    return accrue(state, working, nowMs, tz);
  }
  const closeMs = Math.max(closeAtMs, Math.min(openMs, nowMs));
  const first = accrue(state, false, closeMs, tz);
  const closed = first.days[first.days.length - 1];
  const rest = accrue(closed, false, nowMs, tz);
  const days = [...first.days.slice(0, -1), ...rest.days];
  return { days, changed: true };
}

// ── Stale moves (plan legal/9.1) ────────────────────────────────────────────

/** A stage with no job estimate is overdue after this long. */
export const STALE_STAGE_DEFAULT_SECONDS = 6 * 3600;
/** Shortest and longest time one stage of a move may run before it is overdue. */
export const STALE_STAGE_MIN_SECONDS = 3 * 3600;
export const STALE_STAGE_MAX_SECONDS = 12 * 3600;
/** Added to the estimate (or the estimate doubled, whichever is longer). */
export const STALE_STAGE_SLACK_SECONDS = 2 * 3600;

/** The move fields the stale rule reads. */
export interface StaleMoveInput {
  $updatedAt?: string | null;
  priceBreakdown?: unknown;
}

/**
 * The job estimate of a move in seconds: `priceBreakdown.profile.billableHours`
 * (pricing v3; the column holds JSON text or, already parsed, an object).
 * Null when it is missing or not a positive number.
 */
export function estimatedJobSeconds(move: StaleMoveInput | null | undefined): number | null {
  let breakdown: unknown = move ? move.priceBreakdown : null;
  if (typeof breakdown === 'string') {
    try {
      breakdown = JSON.parse(breakdown);
    } catch {
      return null;
    }
  }
  if (!breakdown || typeof breakdown !== 'object') return null;
  const profile = (breakdown as { profile?: unknown }).profile;
  if (!profile || typeof profile !== 'object') return null;
  const hours = (profile as { billableHours?: unknown }).billableHours;
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? Math.round(hours * 3600) : null;
}

/**
 * How long one stage of the move may run before it is overdue:
 * max(2 x estimate, estimate + 2 h), kept within 3 h and 12 h; 6 h without an
 * estimate.
 */
export function stageAllowanceSeconds(move: StaleMoveInput | null | undefined): number {
  const estimate = estimatedJobSeconds(move);
  if (estimate == null) return STALE_STAGE_DEFAULT_SECONDS;
  const wanted = Math.max(2 * estimate, estimate + STALE_STAGE_SLACK_SECONDS);
  return Math.min(STALE_STAGE_MAX_SECONDS, Math.max(STALE_STAGE_MIN_SECONDS, wanted));
}

/**
 * When the move's current stage stops counting as working time: its last
 * write (`$updatedAt`, which every status change sets) plus the allowance.
 * Null when the move has no readable `$updatedAt` (then it is never stale).
 */
export function moveStageCutoffMs(move: StaleMoveInput | null | undefined): number | null {
  const since = parseMs(move ? move.$updatedAt : null);
  return since == null ? null : since + stageAllowanceSeconds(move) * 1000;
}

/** True when the move has sat in its current stage past its allowance. */
export function isMoveStageStale(move: StaleMoveInput | null | undefined, nowMs: number): boolean {
  const cutoff = moveStageCutoffMs(move);
  return cutoff != null && nowMs >= cutoff;
}

/** The driver's seconds today, the running segment included. */
export function workedSecondsNow(snapshot: WorkSnapshot | null | undefined, nowMs: number, tz: string = DEFAULT_WORK_TZ): number {
  const state = stateFromSnapshot(snapshot, nowMs, tz);
  const result = accrue(state, true, nowMs, tz);
  const today = result.days[result.days.length - 1];
  const open = parseMs(today.openSince);
  const running = open == null ? 0 : Math.max(0, Math.floor(nowMs / 1000) - Math.floor(open / 1000));
  // An idle driver has no open segment: `accrue(…, true)` opened one at now, worth 0.
  return today.workedSeconds + running;
}

// ── Standing ────────────────────────────────────────────────────────────────

/** Today's limit: 8 hours, or 12 once extra hours were approved AND accepted. */
export function workLimitSeconds(extraStatus: string | null | undefined, config: WorkHoursConfig = WORK_HOURS_DEFAULT_CONFIG): number {
  return extraStatus === 'accepted' ? config.dailySeconds + config.extraSeconds : config.dailySeconds;
}

export function workStanding(
  day: { workedSeconds: number; extraStatus?: string | null; warnedAt?: string | null },
  config: WorkHoursConfig = WORK_HOURS_DEFAULT_CONFIG,
): WorkStanding {
  const worked = Math.max(0, Math.floor(day.workedSeconds || 0));
  const extra = day.extraStatus ?? 'none';
  const limit = workLimitSeconds(extra, config);
  const remaining = Math.max(0, limit - worked);
  const reached = worked >= limit;
  const inLastHour = worked >= config.dailySeconds - config.warnBeforeSeconds;
  return {
    workedSeconds: worked,
    limitSeconds: limit,
    remainingSeconds: remaining,
    reached,
    canRequestExtra: extra === 'none' && inLastHour,
    warnDue: !reached && remaining <= config.warnBeforeSeconds && !day.warnedAt,
  };
}

/** The standing a profile snapshot gives at `nowMs` (a new day starts empty). */
export function standingFromSnapshot(
  snapshot: WorkSnapshot | null | undefined,
  nowMs: number,
  config: WorkHoursConfig = WORK_HOURS_DEFAULT_CONFIG,
  tz: string = DEFAULT_WORK_TZ,
): WorkStanding {
  const today = workServiceDate(nowMs, tz);
  const extra = snapshot?.workDate === today ? snapshot?.workExtraStatus ?? 'none' : 'none';
  return workStanding({ workedSeconds: workedSecondsNow(snapshot, nowMs, tz), extraStatus: extra, warnedAt: null }, config);
}

/**
 * The gate term for phase C: may this driver get new work? Always yes while
 * the config is not enforced, and on a new day (the snapshot is yesterday's).
 */
export function workAllowsNewWork(
  snapshot: WorkSnapshot | null | undefined,
  config: WorkHoursConfig,
  nowMs: number,
  tz: string = DEFAULT_WORK_TZ,
): boolean {
  if (!config.enforced) return true;
  return !standingFromSnapshot(snapshot, nowMs, config, tz).reached;
}

/** Snapshot columns for `mover_profiles` from today's state and standing. */
export function workSnapshotPatch(today: WorkDayState, standing: WorkStanding, extraStatus: string | null | undefined): Required<WorkSnapshot> {
  return {
    workDate: today.serviceDate,
    workSecondsToday: today.workedSeconds,
    workOpenSince: today.openSince,
    workLimitSeconds: standing.limitSeconds,
    workLimitReached: standing.reached,
    workExtraStatus: extraStatus ?? 'none',
  };
}

/** `mover_work_days` row id: `<moverProfileId>_<YYYYMMDD>` (36 characters max). */
export function workDayRowId(moverProfileId: string, serviceDate: string): string {
  return `${moverProfileId}_${serviceDate.replace(/-/g, '')}`.slice(0, 36);
}
