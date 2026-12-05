/**
 * Referral rules (plan `.agent/plans/referrals/3.codes-and-sign-up.md`, master
 * `0.master.md` §4). The source of truth: `functions/referrals/src/referral-rules.js`
 * is its hand port for the server functions (`referral-rules-parity.test.ts`).
 *
 * Import-free, so the web copy (`pickLT/src/lib/referral-rules.ts`) is this file.
 */

export type ReferralAudience = 'client' | 'mover';
export type CampaignPhase = 'draft' | 'scheduled' | 'live' | 'ended';
export type RejectReason = 'self' | 'device' | 'phone' | 'late' | 'cap';

export interface CampaignLike {
  audience: string;
  countryCode: string;
  status: string;
  startsAt: string;
  endsAt: string;
  currency?: string | null;
  name?: unknown;
  referrerRewardCents?: unknown;
  friendRewardCents?: unknown;
  qualifyMoves?: unknown;
  qualifyWithinDays?: unknown;
  capPerReferrer?: unknown;
  termsText?: unknown;
}

export interface CampaignTerms {
  name: string;
  currency: string;
  referrerRewardCents: number;
  friendRewardCents: number;
  qualifyMoves: number;
  qualifyWithinDays: number;
  capPerReferrer: number;
}

/** What the apps receive of a campaign. */
export interface CampaignView {
  currency: string;
  referrerRewardCents: number;
  friendRewardCents: number;
  qualifyMoves: number;
  qualifyWithinDays: number;
  termsText: string | null;
  endsAt: string | null;
}

export interface ReferralStats {
  joined: number;
  qualified: number;
  rewarded: number;
}

export interface ApplyInput {
  friend: {
    id: string;
    userType: string | null;
    phone: string | null;
    createdAt: string;
    /** A client who has booked a move, a mover who is verified (rule R1). */
    started: boolean;
    installHashes: readonly string[];
  };
  referrer: { id: string; phone: string | null; installHashes: readonly string[] };
  code: { audience: string };
  campaign: CampaignLike | null;
  nowMs: number;
  codeEntryDays: number;
  /** The referrer's pending + qualified + rewarded referrals in that campaign (rule R5). */
  count: number;
  alreadyReferred: boolean;
}

export type ApplyVerdict =
  | { ok: false; fnCode: 'referral.alreadyApplied' | 'referral.wrongApp' | 'referral.noCampaign' }
  | { ok: true; status: 'pending'; flags: null }
  | { ok: true; status: 'rejected'; reason: RejectReason; flags: { phone?: true; device?: true } | null };

/** A `referrals` row as the rules read it. */
export interface ReferralLike {
  audience: string;
  status: string;
  terms?: unknown;
  progressMoves?: unknown;
  qualifyBy?: unknown;
  /** Set by an admin's Reject or Approve anyway. */
  decidedBy?: unknown;
}

export interface ReferralFacts {
  /** The referrer's account exists and is neither deleted, blocked nor suspended. */
  referrerActive: boolean;
  /** The friend's completed moves: as the mover, or as the client. */
  completedMoves: number;
  /** Movers only: the friend's profile is verified. */
  friendVerified?: boolean;
  deviceMatch?: boolean;
  phoneMatch?: boolean;
}

export interface ReferralStep {
  patch: Record<string, string | number>;
  reward?: true;
}

export interface IdentityLike {
  phone: string | null | undefined;
  installHashes: readonly string[] | null | undefined;
}

export const GLOBAL_SCOPE = 'GLOBAL';
export const REFERRAL_AUDIENCES: readonly ReferralAudience[] = ['client', 'mover'];
/** No 0/O/1/I: a code is read aloud and typed by hand. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;
export const DEFAULT_CODE_ENTRY_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const ms = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0);

// ── Campaigns ───────────────────────────────────────────────────────────────

/** Draft, scheduled, live or ended at `nowMs`. A live row with unreadable dates counts as ended. */
export function campaignStatus(c: Pick<CampaignLike, 'status' | 'startsAt' | 'endsAt'>, nowMs: number): CampaignPhase {
  if (c.status === 'draft') return 'draft';
  if (c.status !== 'live') return 'ended';
  const start = ms(c.startsAt);
  const end = ms(c.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'ended';
  if (nowMs >= end) return 'ended';
  return nowMs < start ? 'scheduled' : 'live';
}

/**
 * The campaign a new sign-up falls under at `nowMs`: the one for the friend's
 * country first, then GLOBAL (rule R7). A GLOBAL campaign pays in its own
 * currency, so when `currency` (the friend's market currency) is given, a
 * GLOBAL campaign in another currency does not apply.
 */
export function liveCampaignFor<T extends CampaignLike>(
  audience: string,
  countryCode: string | null | undefined,
  nowMs: number,
  list: readonly T[],
  currency?: string | null,
): T | null {
  const cc = (countryCode ?? '').trim().toUpperCase();
  const running = list.filter((c) => c.audience === audience && campaignStatus(c, nowMs) === 'live');
  const own = cc ? running.find((c) => c.countryCode === cc) : undefined;
  if (own) return own;
  return running.find((c) => c.countryCode === GLOBAL_SCOPE && (!currency || !c.currency || c.currency === currency)) ?? null;
}

/** The terms a referral freezes when it is created (rule R3). */
export function campaignTerms(c: CampaignLike): CampaignTerms {
  return {
    name: typeof c.name === 'string' ? c.name : '',
    currency: typeof c.currency === 'string' && c.currency ? c.currency : 'EUR',
    referrerRewardCents: Math.max(0, int(c.referrerRewardCents)),
    friendRewardCents: c.audience === 'client' ? Math.max(0, int(c.friendRewardCents)) : 0,
    qualifyMoves: Math.max(1, int(c.qualifyMoves) || 1),
    qualifyWithinDays: Math.max(1, int(c.qualifyWithinDays) || 60),
    capPerReferrer: Math.max(1, int(c.capPerReferrer) || 10),
  };
}

/** What an app shows of a campaign: the terms, the text and the end date. Nothing internal. */
export function campaignView(c: CampaignLike | null | undefined): CampaignView | null {
  if (!c) return null;
  const t = campaignTerms(c);
  return {
    currency: t.currency,
    referrerRewardCents: t.referrerRewardCents,
    friendRewardCents: t.friendRewardCents,
    qualifyMoves: t.qualifyMoves,
    qualifyWithinDays: t.qualifyWithinDays,
    termsText: typeof c.termsText === 'string' && c.termsText.trim() ? c.termsText.trim() : null,
    endsAt: typeof c.endsAt === 'string' ? c.endsAt : null,
  };
}

/** The date a referral made at `nowMs` must qualify by (rule R4). */
export function qualifyByIso(terms: Pick<CampaignTerms, 'qualifyWithinDays'>, nowMs: number): string {
  return new Date(nowMs + terms.qualifyWithinDays * DAY_MS).toISOString();
}

// ── Codes ───────────────────────────────────────────────────────────────────

/** A new code. `random` returns a number in [0, 1); pass a seeded one in tests. */
export function makeCode(random: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[Math.min(CODE_ALPHABET.length - 1, Math.floor(random() * CODE_ALPHABET.length))];
  }
  return out;
}

/** What someone typed or pasted, as a code: upper case, no spaces or dashes. '' when it cannot be one. */
export function normalizeCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH) return '';
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return '';
  return code;
}

// ── Settings ────────────────────────────────────────────────────────────────

/** The `platform_config.referrals` value (JSON string or object). Unreadable is off. */
export function referralsConfig(raw: unknown): { enabled: boolean; codeEntryDays: number } {
  let v: unknown = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      v = null;
    }
  }
  const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const days = int(o.codeEntryDays);
  return { enabled: o.enabled === true, codeEntryDays: days >= 1 && days <= 90 ? days : DEFAULT_CODE_ENTRY_DAYS };
}

// ── Applying a code ─────────────────────────────────────────────────────────

/** Digits only, so `+49 151 234` and `0049151234` compare equal on their last digits. */
export function phoneKey(phone: unknown): string {
  const digits = typeof phone === 'string' ? phone.replace(/\D/g, '').replace(/^0+/, '') : '';
  return digits.length >= 7 ? digits : '';
}

function sharesDevice(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const mine = new Set((a ?? []).filter((h) => typeof h === 'string' && h));
  return (b ?? []).some((h) => mine.has(h));
}

/**
 * May `friend` use the code of `referrer`? One of:
 *   { ok: false, fnCode }                      refused, nothing is stored
 *   { ok: true, status: 'pending', flags: null }
 *   { ok: true, status: 'rejected', reason, flags }   stored so admin sees the attempt
 *
 * `friend`:   { id, userType, phone, createdAt, started, installHashes }
 *             `started` = a client who has booked a move, a mover who is verified (rule R1)
 * `referrer`: { id, phone, installHashes }
 * `code`:     { audience }  the audience the code was made for
 * `campaign`: the live campaign for that audience and the friend's market, or null
 * `count`:    the referrer's pending + qualified + rewarded referrals in that campaign (rule R5)
 */
export function checkApply({ friend, referrer, code, campaign, nowMs, codeEntryDays, count, alreadyReferred }: ApplyInput): ApplyVerdict {
  if (alreadyReferred) return { ok: false, fnCode: 'referral.alreadyApplied' };
  // Rule R6: a client code is for a client account, a mover code for a mover account.
  const friendType = friend.userType === 'mover' ? 'mover' : friend.userType === 'admin' ? 'admin' : 'client';
  if (friendType !== code.audience) return { ok: false, fnCode: 'referral.wrongApp' };
  // Rule R7 lives in `liveCampaignFor`: no campaign for this market means nothing to join.
  if (!campaign) return { ok: false, fnCode: 'referral.noCampaign' };

  const reject = (reason: RejectReason, flags: { phone?: true; device?: true } | null = null): ApplyVerdict => ({
    ok: true,
    status: 'rejected',
    reason,
    flags,
  });
  if (friend.id === referrer.id) return reject('self');

  const flags: { phone?: true; device?: true } = {};
  const friendPhone = phoneKey(friend.phone);
  if (friendPhone && friendPhone === phoneKey(referrer.phone)) flags.phone = true;
  if (sharesDevice(friend.installHashes, referrer.installHashes)) flags.device = true;
  // Rule R2. The device is named first: it is the stronger sign of one person.
  if (flags.device) return reject('device', flags);
  if (flags.phone) return reject('phone', flags);

  // Rule R1: within the entry window, and before the first booking or verification.
  const created = ms(friend.createdAt);
  const days = codeEntryDays >= 1 ? codeEntryDays : DEFAULT_CODE_ENTRY_DAYS;
  if (!Number.isFinite(created) || nowMs - created > days * DAY_MS || friend.started) return reject('late');

  if (count >= campaignTerms(campaign).capPerReferrer) return reject('cap');
  return { ok: true, status: 'pending', flags: null };
}

/** Counts for the referrer's own screen, from their referral rows. */
export function referralStats(rows: readonly { status?: unknown }[] | null | undefined): ReferralStats {
  let joined = 0;
  let qualified = 0;
  let rewarded = 0;
  for (const r of rows ?? []) {
    if (r.status === 'rejected') continue;
    joined += 1;
    if (r.status === 'qualified' || r.status === 'rewarded') qualified += 1;
    if (r.status === 'rewarded') rewarded += 1;
  }
  return { joined, qualified, rewarded };
}

/** Statuses that count against a referrer's cap (rule R5). */
export const CAP_STATUSES = ['pending', 'qualified', 'rewarded'];

// ── Qualifying and paying (plan referrals/4) ────────────────────────────────

/** The terms frozen on a referral row (`terms` JSON), read defensively. */
export function referralTerms(raw: unknown): CampaignTerms {
  let v: unknown = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      v = null;
    }
  }
  const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  return {
    name: typeof o.name === 'string' ? o.name : '',
    currency: typeof o.currency === 'string' && o.currency ? o.currency : 'EUR',
    referrerRewardCents: Math.max(0, int(o.referrerRewardCents)),
    friendRewardCents: Math.max(0, int(o.friendRewardCents)),
    qualifyMoves: Math.max(1, int(o.qualifyMoves) || 1),
    qualifyWithinDays: Math.max(1, int(o.qualifyWithinDays) || 60),
    capPerReferrer: Math.max(1, int(o.capPerReferrer) || 10),
  };
}

/** Completed moves a referral needs: the campaign's number for movers, one for clients. */
export function movesNeeded(referral: Pick<ReferralLike, 'audience' | 'terms'>): number {
  return referral.audience === 'mover' ? referralTerms(referral.terms).qualifyMoves : 1;
}

/**
 * Has the friend done what the campaign asks? A mover must also be verified.
 * `facts`: `{ completedMoves, friendVerified }`.
 */
export function meetsQualification(
  referral: Pick<ReferralLike, 'audience' | 'terms'>,
  facts: Pick<ReferralFacts, 'completedMoves' | 'friendVerified'>,
): boolean {
  if (int(facts.completedMoves) < movesNeeded(referral)) return false;
  return referral.audience === 'mover' ? facts.friendVerified === true : true;
}

/**
 * The next state of one referral, or null when nothing changes.
 *
 *   { patch }                 write these columns
 *   { patch, reward: true }   pay the referrer first (idempotent), then write the patch
 *
 * `facts`: `{ referrerActive, completedMoves, friendVerified, deviceMatch, phoneMatch }`.
 * Order (master §4): a referrer who is gone gets nothing; a referral that ran
 * out of time expires (R4); the same person behind both accounts is rejected
 * at the moment it would pay (R2), unless an admin approved it; then it
 * qualifies; a qualified one is paid.
 */
export function stepReferral(referral: ReferralLike, facts: ReferralFacts, nowMs: number): ReferralStep | null {
  const nowIso = new Date(nowMs).toISOString();
  if (referral.status === 'qualified') {
    if (!facts.referrerActive) return { patch: { status: 'rejected', rejectReason: 'referrerInactive' } };
    return { patch: { status: 'rewarded', rewardedAt: nowIso }, reward: true };
  }
  if (referral.status !== 'pending') return null;
  if (!facts.referrerActive) return { patch: { status: 'rejected', rejectReason: 'referrerInactive' } };

  const done = Math.max(0, int(facts.completedMoves));
  const progress = Math.min(done, movesNeeded(referral));
  const by = ms(referral.qualifyBy);
  if (Number.isFinite(by) && nowMs > by) {
    return { patch: { status: 'expired', progressMoves: progress } };
  }
  if (meetsQualification(referral, facts)) {
    // An admin's "Approve anyway" (pending again, `decidedBy` set) settles the
    // identity question: the match is not held against the referral twice.
    const approved = typeof referral.decidedBy === 'string' && referral.decidedBy !== '';
    if (!approved && (facts.deviceMatch || facts.phoneMatch)) {
      const flags: { phone?: true; device?: true } = {};
      if (facts.phoneMatch) flags.phone = true;
      if (facts.deviceMatch) flags.device = true;
      return {
        patch: {
          status: 'rejected',
          rejectReason: facts.deviceMatch ? 'device' : 'phone',
          flags: JSON.stringify(flags),
          progressMoves: progress,
        },
      };
    }
    return { patch: { status: 'qualified', qualifiedAt: nowIso, progressMoves: progress } };
  }
  return progress === int(referral.progressMoves) ? null : { patch: { progressMoves: progress } };
}

/** Do the two accounts share a phone or a device? Same test as `checkApply` (R2). */
export function sameIdentity(a: IdentityLike, b: IdentityLike): { phoneMatch: boolean; deviceMatch: boolean } {
  const phone = phoneKey(a.phone);
  return {
    phoneMatch: !!phone && phone === phoneKey(b.phone),
    deviceMatch: sharesDevice(a.installHashes, b.installHashes),
  };
}

/** A referrer's referrals still on the way, for their own screen. No names, no ids. */
export function referralProgress(rows: readonly ReferralLike[] | null | undefined): { done: number; needed: number }[] {
  return (rows ?? [])
    .filter((r) => r.status === 'pending')
    .map((r) => ({ done: Math.min(Math.max(0, int(r.progressMoves)), movesNeeded(r)), needed: movesNeeded(r) }));
}
