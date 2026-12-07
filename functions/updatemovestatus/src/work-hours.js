/**
 * Driver working hours (plan legal/9): the plain-JS port of
 * pickltmobile/lib/work-hours.ts, plus the database helpers that exist only
 * on the server (`loadWorkHoursConfig`, `touchWorkDay`).
 *
 * Carried byte-identically by every function that needs it
 * (`check-function-mirrors.sh` SHARED_FILES); `work-hours-parity.test.ts`
 * runs this port and the TS module over the same cases. Edit the TS module
 * first, then this file, then re-copy to every carrier.
 *
 * No imports on purpose: the caller hands in `databases`, `Query` and the
 * `isOnJob` rule (from `mover-position.js`), so this module also loads in a
 * test runner that has no `node-appwrite`.
 *
 * Phases A and B: hours are measured and shown, nothing is blocked
 * (`enforced: false` in the `work_hours` config row).
 */
export const DEFAULT_WORK_TZ = 'Europe/Berlin';
export const CONFIG_KEY_WORK_HOURS = 'work_hours';
export const EXTRA_STATUSES = ['none', 'requested', 'approved', 'declined', 'accepted'];
export const EXTRA_REASONS = ['on_move', 'more_work'];
export const WORK_HOURS_DEFAULT_CONFIG = {
    dailySeconds: 8 * 3600,
    extraSeconds: 4 * 3600,
    warnBeforeSeconds: 3600,
    enforced: false,
    extraTermsVersion: '1',
};
// ── Config ──────────────────────────────────────────────────────────────────
function positiveInt(value, fallback, max) {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
}
/**
 * The `work_hours` row of `platform_config` (value: a JSON object). A missing
 * or unreadable row gives the defaults, which never enforce anything.
 */
export function parseWorkHoursConfig(rows) {
    const config = { ...WORK_HOURS_DEFAULT_CONFIG };
    for (const row of rows ?? []) {
        if (!row || row.key !== CONFIG_KEY_WORK_HOURS)
            continue;
        let value = null;
        if (typeof row.value === 'string') {
            try {
                const parsed = JSON.parse(row.value);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                    value = parsed;
            }
            catch {
                value = null;
            }
        }
        else if (row.value && typeof row.value === 'object' && !Array.isArray(row.value)) {
            value = row.value;
        }
        if (!value)
            continue;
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
export function workServiceDate(nowMs, tz = DEFAULT_WORK_TZ) {
    let parts;
    try {
        parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(new Date(nowMs));
    }
    catch {
        return new Date(nowMs).toISOString().slice(0, 10);
    }
    const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
    const y = get('year');
    const m = get('month');
    const d = get('day');
    if (y.length !== 4 || m.length !== 2 || d.length !== 2)
        return new Date(nowMs).toISOString().slice(0, 10);
    return `${y}-${m}-${d}`;
}
/** The zone's offset from UTC at an instant, in ms (0 on a bad zone). */
function zoneOffsetMs(tz, utcMs) {
    let parts;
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
    }
    catch {
        return 0;
    }
    const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? '0');
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    return asUtc - Math.floor(utcMs / 1000) * 1000;
}
/** The instant the service day `YYYY-MM-DD` begins in the zone (local midnight). */
export function serviceDayStartMs(serviceDate, tz = DEFAULT_WORK_TZ) {
    const [y, m, d] = serviceDate.split('-').map(Number);
    const wall = Date.UTC(y, m - 1, d);
    // Two passes settle the offset across a DST change.
    let guess = wall - zoneOffsetMs(tz, wall);
    guess = wall - zoneOffsetMs(tz, guess);
    return guess;
}
/** The instant the service day after the one containing `ms` begins. */
export function nextServiceDayStartMs(ms, tz = DEFAULT_WORK_TZ) {
    const [y, m, d] = workServiceDate(ms, tz).split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    return serviceDayStartMs(next, tz);
}
/** Splits `[fromMs, toMs)` at local midnights: whole seconds per service day. */
export function splitByServiceDay(fromMs, toMs, tz = DEFAULT_WORK_TZ) {
    const out = [];
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs)
        return out;
    let cursor = fromMs;
    // A guard against a runaway loop on a broken zone: no segment spans 60 days.
    for (let i = 0; i < 60 && cursor < toMs; i += 1) {
        const boundary = nextServiceDayStartMs(cursor, tz);
        const end = boundary > cursor && boundary < toMs ? boundary : toMs;
        const seconds = Math.floor(end / 1000) - Math.floor(cursor / 1000);
        if (seconds > 0)
            out.push({ serviceDate: workServiceDate(cursor, tz), seconds });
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
export function isWorking(input) {
    return !!input && input.onJob === true;
}
function parseMs(value) {
    if (typeof value !== 'string' || value.trim() === '')
        return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}
/** The day state a snapshot describes (an empty day when there is none). */
export function stateFromSnapshot(snapshot, nowMs, tz = DEFAULT_WORK_TZ) {
    const date = typeof snapshot?.workDate === 'string' && snapshot.workDate ? snapshot.workDate : workServiceDate(nowMs, tz);
    const worked = typeof snapshot?.workSecondsToday === 'number' && snapshot.workSecondsToday > 0 ? Math.floor(snapshot.workSecondsToday) : 0;
    const open = parseMs(snapshot?.workOpenSince);
    return { serviceDate: date, workedSeconds: worked, openSince: open == null ? null : new Date(open).toISOString() };
}
/**
 * Brings a driver's time up to `nowMs`. `working` is whether they are working
 * NOW (after whatever just happened). A running segment is closed when they
 * stopped, kept open when they did not, and split at every local midnight it
 * crossed; a new one opens when they start. A segment that starts in the
 * future (a clock skew) is treated as starting now.
 */
export function accrue(state, working, nowMs, tz = DEFAULT_WORK_TZ) {
    const today = workServiceDate(nowMs, tz);
    const openMs = parseMs(state.openSince);
    const start = openMs == null ? null : Math.min(openMs, nowMs);
    const sameDay = state.serviceDate === today;
    if (start == null) {
        const base = sameDay ? state.workedSeconds : 0;
        const opened = working ? new Date(nowMs).toISOString() : null;
        const days = [];
        if (!sameDay && state.workedSeconds > 0)
            days.push({ serviceDate: state.serviceDate, workedSeconds: state.workedSeconds, openSince: null });
        days.push({ serviceDate: today, workedSeconds: base, openSince: opened });
        return { days, changed: working || !sameDay };
    }
    const pieces = splitByServiceDay(start, nowMs, tz);
    const totals = new Map();
    totals.set(state.serviceDate, state.workedSeconds);
    for (const p of pieces) {
        if (p.serviceDate === today && working)
            continue; // still running: stays open
        totals.set(p.serviceDate, (totals.get(p.serviceDate) ?? 0) + p.seconds);
    }
    if (!totals.has(today))
        totals.set(today, 0);
    const days = [...totals.entries()]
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
export function accrueUntil(state, working, nowMs, closeAtMs, tz = DEFAULT_WORK_TZ) {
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
/**
 * The job estimate of a move in seconds: `priceBreakdown.profile.billableHours`
 * (pricing v3; the column holds JSON text or, already parsed, an object).
 * Null when it is missing or not a positive number.
 */
export function estimatedJobSeconds(move) {
    let breakdown = move ? move.priceBreakdown : null;
    if (typeof breakdown === 'string') {
        try {
            breakdown = JSON.parse(breakdown);
        }
        catch {
            return null;
        }
    }
    if (!breakdown || typeof breakdown !== 'object')
        return null;
    const profile = breakdown.profile;
    if (!profile || typeof profile !== 'object')
        return null;
    const hours = profile.billableHours;
    return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? Math.round(hours * 3600) : null;
}
/**
 * How long one stage of the move may run before it is overdue:
 * max(2 x estimate, estimate + 2 h), kept within 3 h and 12 h; 6 h without an
 * estimate.
 */
export function stageAllowanceSeconds(move) {
    const estimate = estimatedJobSeconds(move);
    if (estimate == null)
        return STALE_STAGE_DEFAULT_SECONDS;
    const wanted = Math.max(2 * estimate, estimate + STALE_STAGE_SLACK_SECONDS);
    return Math.min(STALE_STAGE_MAX_SECONDS, Math.max(STALE_STAGE_MIN_SECONDS, wanted));
}
/**
 * When the move's current stage stops counting as working time: its last
 * write (`$updatedAt`, which every status change sets) plus the allowance.
 * Null when the move has no readable `$updatedAt` (then it is never stale).
 */
export function moveStageCutoffMs(move) {
    const since = parseMs(move ? move.$updatedAt : null);
    return since == null ? null : since + stageAllowanceSeconds(move) * 1000;
}
/** True when the move has sat in its current stage past its allowance. */
export function isMoveStageStale(move, nowMs) {
    const cutoff = moveStageCutoffMs(move);
    return cutoff != null && nowMs >= cutoff;
}
/** The driver's seconds today, the running segment included. */
export function workedSecondsNow(snapshot, nowMs, tz = DEFAULT_WORK_TZ) {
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
export function workLimitSeconds(extraStatus, config = WORK_HOURS_DEFAULT_CONFIG) {
    return extraStatus === 'accepted' ? config.dailySeconds + config.extraSeconds : config.dailySeconds;
}
export function workStanding(day, config = WORK_HOURS_DEFAULT_CONFIG) {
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
export function standingFromSnapshot(snapshot, nowMs, config = WORK_HOURS_DEFAULT_CONFIG, tz = DEFAULT_WORK_TZ) {
    const today = workServiceDate(nowMs, tz);
    const extra = snapshot?.workDate === today ? snapshot?.workExtraStatus ?? 'none' : 'none';
    return workStanding({ workedSeconds: workedSecondsNow(snapshot, nowMs, tz), extraStatus: extra, warnedAt: null }, config);
}
/**
 * The gate term for phase C: may this driver get new work? Always yes while
 * the config is not enforced, and on a new day (the snapshot is yesterday's).
 */
export function workAllowsNewWork(snapshot, config, nowMs, tz = DEFAULT_WORK_TZ) {
    if (!config.enforced)
        return true;
    return !standingFromSnapshot(snapshot, nowMs, config, tz).reached;
}
/** Snapshot columns for `mover_profiles` from today's state and standing. */
export function workSnapshotPatch(today, standing, extraStatus) {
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
export function workDayRowId(moverProfileId, serviceDate) {
    return `${moverProfileId}_${serviceDate.replace(/-/g, '')}`.slice(0, 36);
}

// ── Server helpers (not in the TS module) ───────────────────────────────────

/**
 * Statuses in which a mover is assigned to a move that has not ended. Equal to
 * `TRACKED_STATUSES` of mover-position.js (the parity test pins it); callers
 * may pass their own list as `ctx.trackedStatuses`.
 */
export const WORK_TRACKED_STATUSES = [
    'mover_accepted',
    'mover_en_route',
    'mover_arrived',
    'loading',
    'in_transit',
    'arrived_destination',
    'unloading',
    'awaiting_payment',
    'paid',
];

/**
 * Statuses in which a move is under way and its time is working time: from
 * starting the route to the end of unloading. Not `mover_accepted` (not yet
 * started) and not `awaiting_payment` / `paid` (the work is done).
 */
export const WORK_ACTIVE_STATUSES = [
    'mover_en_route',
    'mover_arrived',
    'loading',
    'in_transit',
    'arrived_destination',
    'unloading',
];

/** The `work_hours` config row; defaults (never enforcing) when it cannot be read. */
export async function loadWorkHoursConfig({ databases, Query, databaseId, collectionId, error }) {
    try {
        const res = await databases.listDocuments(databaseId, collectionId || 'platform_config', [
            Query.equal('key', [CONFIG_KEY_WORK_HOURS]),
            Query.limit(1),
        ]);
        return parseWorkHoursConfig(res.documents);
    }
    catch (e) {
        if (typeof error === 'function') error(`work-hours config unavailable (defaults apply): ${e && e.message ? e.message : e}`);
        return { ...WORK_HOURS_DEFAULT_CONFIG };
    }
}

function isNotFound(e) {
    return !!e && (e.code === 404 || /not.?found/i.test(String(e.type || e.message || '')));
}

function isConflict(e) {
    return !!e && (e.code === 409 || /already.?exists/i.test(String(e.type || e.message || '')));
}

/** The user id on a profile row (a plain string, or an expanded relation). */
function profileUserId(profile) {
    if (!profile) return null;
    if (typeof profile.userId === 'string') return profile.userId;
    return profile.userId && profile.userId.$id ? profile.userId.$id : null;
}

/**
 * Brings one driver's working time up to now and writes what changed: the
 * `mover_work_days` rows of every day touched and the snapshot on
 * `mover_profiles`. Call it after anything that may start or stop work
 * (going online or offline, accepting, a status change, completion,
 * cancellation), and from the minute sweep.
 *
 * ctx: { databases, Query, databaseId, profilesCollection, movesCollection,
 *        workDaysCollection, isOnJob, trackedStatuses?, tz?, config?,
 *        configCollection?, error? }
 * opts: { nowMs?, profile? (the row, saves a read), isOnline? (the value
 *        just written), excludeMoveId? (a move that just ended) }
 *
 * Writes only when something changed: a segment opened or closed, the day
 * turned over, or the limit was crossed. A driver still working within the
 * same day, or idle, costs reads only. A day with no time at all gets no row.
 *
 * Never throws: the caller's own work has already succeeded and must not be
 * undone by a failed count. Returns { ok, changed, standing, today, todayRow,
 * config, staleMoves } or { ok: false, reason: 'misconfigured' | 'error' }.
 * `todayRow` is the row as written, or null when nothing was written.
 * `staleMoves` lists the live moves past their stage allowance
 * ({ $id, handle, status, cutoffAt }); they no longer count as work.
 */
export async function touchWorkDay(ctx, moverProfileId, opts) {
    const options = opts || {};
    const report = typeof ctx.error === 'function' ? ctx.error : () => { };
    const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
    const tz = ctx.tz || DEFAULT_WORK_TZ;
    if (!moverProfileId || !ctx.databases || !ctx.databaseId || !ctx.profilesCollection || !ctx.workDaysCollection) {
        return { ok: false, reason: 'misconfigured' };
    }
    try {
        const profile = options.profile && options.profile.$id === moverProfileId
            ? options.profile
            : await ctx.databases.getDocument(ctx.databaseId, ctx.profilesCollection, moverProfileId);
        const state = stateFromSnapshot(profile, nowMs, tz);

        // Always looked up: being online says nothing about working any more.
        // A move left in one stage past its allowance stops counting at its
        // cut-off (plan legal/9.1); it is reported back as `staleMoves`.
        let onJob = false;
        let closeAtMs = null;
        const staleMoves = [];
        if (ctx.movesCollection && ctx.Query) {
            const live = await ctx.databases.listDocuments(ctx.databaseId, ctx.movesCollection, [
                ctx.Query.equal('moverProfileId', moverProfileId),
                ctx.Query.equal('status', WORK_ACTIVE_STATUSES),
                ctx.Query.limit(10),
            ]);
            for (const m of live.documents) {
                if (m.$id === options.excludeMoveId) continue;
                if (isMoveStageStale(m, nowMs)) {
                    const cutoff = moveStageCutoffMs(m);
                    staleMoves.push({ $id: m.$id, handle: m.handle || null, status: m.status, cutoffAt: new Date(cutoff).toISOString() });
                    closeAtMs = closeAtMs == null ? cutoff : Math.max(closeAtMs, cutoff);
                }
                else {
                    onJob = true;
                }
            }
        }
        else {
            // Cannot tell: keep a running segment running rather than lose time.
            onJob = state.openSince != null;
            report('work-hours: moves unreadable, running segment kept');
        }
        const working = isWorking({ onJob });
        const config = ctx.config || (await loadWorkHoursConfig({
            databases: ctx.databases,
            Query: ctx.Query,
            databaseId: ctx.databaseId,
            collectionId: ctx.configCollection,
            error: report,
        }));
        const result = accrueUntil(state, working, nowMs, closeAtMs, tz);
        const today = result.days[result.days.length - 1];
        const extraStatus = profile.workDate === today.serviceDate && profile.workExtraStatus ? profile.workExtraStatus : 'none';
        const standing = standingFromSnapshot({ workDate: today.serviceDate, workSecondsToday: today.workedSeconds, workOpenSince: today.openSince, workExtraStatus: extraStatus }, nowMs, config, tz);
        const limitFlipped = (profile.workLimitReached === true) !== standing.reached;
        let todayRow = null;
        if (result.changed || limitFlipped) {
            const driverUserId = profileUserId(profile);
            for (const day of result.days) {
                const isToday = day === today;
                if (day.workedSeconds === 0 && !day.openSince && !isToday) continue;
                if (day.workedSeconds === 0 && !day.openSince && isToday && !limitFlipped) continue;
                const id = workDayRowId(moverProfileId, day.serviceDate);
                const patch = { workedSeconds: day.workedSeconds, openSince: day.openSince };
                if (isToday) patch.limitSeconds = standing.limitSeconds;
                let row;
                try {
                    row = await ctx.databases.updateDocument(ctx.databaseId, ctx.workDaysCollection, id, patch);
                }
                catch (e) {
                    if (!isNotFound(e)) throw e;
                    try {
                        row = await ctx.databases.createDocument(ctx.databaseId, ctx.workDaysCollection, id, {
                            moverProfileId,
                            driverUserId,
                            serviceDate: day.serviceDate,
                            workedSeconds: day.workedSeconds,
                            openSince: day.openSince,
                            limitSeconds: isToday ? standing.limitSeconds : workLimitSeconds('none', config),
                            extraStatus: 'none',
                        });
                    }
                    catch (e2) {
                        // Another writer created it a moment ago: update theirs.
                        if (!isConflict(e2)) throw e2;
                        row = await ctx.databases.updateDocument(ctx.databaseId, ctx.workDaysCollection, id, patch);
                    }
                }
                if (isToday) todayRow = row;
            }
            await ctx.databases.updateDocument(ctx.databaseId, ctx.profilesCollection, moverProfileId, workSnapshotPatch(today, standing, extraStatus));
        }
        return { ok: true, changed: result.changed || limitFlipped, standing, today, todayRow, config, staleMoves };
    }
    catch (e) {
        report(`work-hours: touch for ${moverProfileId} failed: ${e && e.message ? e.message : e}`);
        return { ok: false, reason: 'error' };
    }
}
