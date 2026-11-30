/**
 * Reporting, review moderation, complaints and appeals (plan
 * `.agent/plans/legal/11.reporting-moderation-and-appeals.md`, section 2.2).
 *
 * Pure rules shared by every surface: the apps (what the report sheet offers),
 * the `submitreport` function (what it accepts, through its JS port
 * `functions/submitreport/src/report-rules.js`, pinned by a parity test), the
 * admin server (what an administrator may do) and the web.
 *
 * Owned here; byte-identical copies live in `pickltmover/lib` and
 * `pickltadmin/src/lib` (`scripts/check-lib-mirrors.sh`), the web carries a
 * copy in `pickLT/src/lib`. No imports, so every copy compiles anywhere.
 *
 * Enum values are camelCase on purpose: they are i18n key segments
 * (`legal:report.reason.<reason>.label`), and `_` is reserved there.
 */

export const REPORT_TARGET_TYPES = ['user', 'review', 'message', 'move'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_REASONS = [
  'spam',
  'harassment',
  'fraud',
  'unsafe',
  'illegal',
  'inappropriate',
  'fakeReview',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_STATUSES = ['open', 'actioned', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** What an administrator decided. `dismissed` is the only one that leaves the report `dismissed`. */
export const REPORT_OUTCOMES = ['dismissed', 'reviewHidden', 'warned', 'suspended', 'resolved'] as const;
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];

/** The admin actions on a report, one per outcome. */
export const REPORT_ACTIONS = ['dismiss', 'hideReview', 'warn', 'suspend', 'resolve'] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];

export const REPORTER_ROLES = ['client', 'mover', 'unknown'] as const;
export type ReporterRole = (typeof REPORTER_ROLES)[number];

export const SUPPORT_TYPES = ['complaint', 'appeal', 'other'] as const;
export type SupportType = (typeof SUPPORT_TYPES)[number];

export const SUPPORT_REF_TYPES = ['none', 'move', 'report', 'adminAction', 'account'] as const;
export type SupportRefType = (typeof SUPPORT_REF_TYPES)[number];

export const SUPPORT_STATUSES = ['open', 'resolved'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export const REPORT_TEXT_MAX = 1000;
/** "Other" says nothing by itself, so it needs a sentence. */
export const REPORT_OTHER_TEXT_MIN = 10;
export const REPORT_SNAPSHOT_MAX = 2000;
export const SUPPORT_TEXT_MIN = 10;
export const SUPPORT_TEXT_MAX = 2000;
export const SUPPORT_REFERENCE_MAX = 128;
/** The statement of reasons an administrator must give for every decision. */
export const MODERATION_NOTE_MIN = 5;
export const MODERATION_NOTE_MAX = 1000;
export const REPORT_DAILY_LIMIT = 10;
export const SUPPORT_DAILY_LIMIT = 5;
export const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const ID_MAX = 64;

export type ReportInput = {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  text: string | null;
};

export type SupportInput = {
  type: SupportType;
  refType: SupportRefType;
  refId: string | null;
  reference: string | null;
  text: string;
};

export type Validation<T> = { ok: true; value: T } | { ok: false; fnCode: string };

function includes<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === 'string' && (list as readonly string[]).includes(v);
}

function cleanId(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > ID_MAX || !/^[A-Za-z0-9._-]+$/.test(s)) return null;
  return s;
}

function optionalText(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  return s ? s : null;
}

/** Body of `{ action: 'report' }`. The reporter is never in the body. */
export function validateReportInput(body: unknown): Validation<ReportInput> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!includes(REPORT_TARGET_TYPES, b.targetType)) return { ok: false, fnCode: 'report.invalidTarget' };
  const targetId = cleanId(b.targetId);
  if (!targetId) return { ok: false, fnCode: 'report.invalidTarget' };
  if (!includes(REPORT_REASONS, b.reason)) return { ok: false, fnCode: 'report.invalidReason' };
  const text = optionalText(b.text);
  if (text === undefined) return { ok: false, fnCode: 'report.textRequired' };
  if (text && text.length > REPORT_TEXT_MAX) return { ok: false, fnCode: 'report.textTooLong' };
  if (b.reason === 'other' && (!text || text.length < REPORT_OTHER_TEXT_MIN)) {
    return { ok: false, fnCode: 'report.textRequired' };
  }
  return { ok: true, value: { targetType: b.targetType, targetId, reason: b.reason, text } };
}

/** Body of `{ action: 'support' }`. */
export function validateSupportInput(body: unknown): Validation<SupportInput> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!includes(SUPPORT_TYPES, b.type)) return { ok: false, fnCode: 'support.invalidType' };
  const refType = b.refType === undefined || b.refType === null ? 'none' : b.refType;
  if (!includes(SUPPORT_REF_TYPES, refType)) return { ok: false, fnCode: 'support.invalidReference' };
  let refId: string | null = null;
  if (refType !== 'none') {
    refId = cleanId(b.refId);
    if (!refId) return { ok: false, fnCode: 'support.invalidReference' };
  }
  const reference = optionalText(b.reference);
  if (reference === undefined || (reference && reference.length > SUPPORT_REFERENCE_MAX)) {
    return { ok: false, fnCode: 'support.invalidReference' };
  }
  const text = optionalText(b.text);
  if (!text || text.length < SUPPORT_TEXT_MIN) return { ok: false, fnCode: 'support.textRequired' };
  if (text.length > SUPPORT_TEXT_MAX) return { ok: false, fnCode: 'support.textTooLong' };
  return { ok: true, value: { type: b.type, refType, refId, reference, text } };
}

/** One open report per reporter and target. */
export function reportDedupeKey(reporterId: string, targetType: string, targetId: string): string {
  return `${reporterId}:${targetType}:${targetId}`.slice(0, 200);
}

/** `users.userType` → the role stored on a report or a support request. */
export function reporterRoleOf(userType: unknown): ReporterRole {
  return userType === 'client' || userType === 'mover' ? userType : 'unknown';
}

/** The statement of reasons an administrator typed, or null when it is too short. */
export function cleanModerationNote(note: unknown): string | null {
  if (typeof note !== 'string') return null;
  const s = note.trim();
  if (s.length < MODERATION_NOTE_MIN) return null;
  return s.slice(0, MODERATION_NOTE_MAX);
}

export function reportOutcomeForAction(action: ReportAction): ReportOutcome {
  switch (action) {
    case 'dismiss':
      return 'dismissed';
    case 'hideReview':
      return 'reviewHidden';
    case 'warn':
      return 'warned';
    case 'suspend':
      return 'suspended';
    case 'resolve':
      return 'resolved';
  }
}

export function reportStatusForOutcome(outcome: ReportOutcome): ReportStatus {
  return outcome === 'dismissed' ? 'dismissed' : 'actioned';
}

/** A row written before the `hidden` column existed is visible. */
export function isReviewHidden(review: { hidden?: unknown } | null | undefined): boolean {
  return review?.hidden === true;
}

export function visibleReviews<T extends { hidden?: unknown }>(reviews: readonly T[]): T[] {
  return reviews.filter((r) => !isReviewHidden(r));
}

/**
 * The mover's public rating: the mean of the visible reviews, one decimal,
 * 0 when there are none. `Number()` guards legacy string ratings.
 */
export function averageRating(reviews: readonly { rating?: unknown; hidden?: unknown }[]): number {
  const shown = visibleReviews(reviews)
    .map((r) => Number(r.rating))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (shown.length === 0) return 0;
  const total = shown.reduce((sum, n) => sum + n, 0);
  return Math.round((total / shown.length) * 10) / 10;
}
