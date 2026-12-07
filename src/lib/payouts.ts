/**
 * Mover payouts: what a mover may withdraw, and when (plan
 * `.agent/plans/payouts/0.master.md` §3, owner decisions P1 to P3, 2026-12-06).
 *
 *   withdrawable = balance − promo credit − pending − held   (never below 0)
 *
 * - balance: the sum of the mover's ledger rows (`lib/fee-ledger.ts`). Card
 *   moves add what the mover earned, cash moves subtract the platform fee, so
 *   unpaid fees come off first.
 * - promo credit: unused `fee_credit` (advance or referral credit). It pays
 *   fees only and is never paid out.
 * - pending: card earnings of moves completed at or after the last weekly
 *   cut-off (Monday 00:00 in the market's time zone). Released at the next one.
 * - held: card earnings of moves that are now disputed.
 *
 * Pure: no I/O. Web port of `pickltmobile/lib/payouts.ts` (same arithmetic,
 * this repo's module names; tests ported in `__tests__/payouts.test.ts`). Edit
 * the mobile file first and keep the two in step.
 */

import { computeFeeStanding, type LedgerEntryLike } from '@/lib/feeLedger'

export interface PayoutPolicy {
  /** Payouts through Stripe are offered in this market. */
  enabled: boolean
  /** Smallest payout (cents). */
  minCents: number
  /** IANA zone whose Monday 00:00 is the weekly cut-off. */
  timeZone: string
  /** Payouts are refused this long after a bank or account change. */
  bankChangeHoldHours: number
  /** At most one payout per this many hours. */
  minIntervalHours: number
}

/** Off unless a market turns it on (`platform_config.payout_policy`). */
export const DEFAULT_PAYOUT_POLICY: PayoutPolicy = {
  enabled: false,
  minCents: 1000,
  timeZone: 'Europe/Berlin',
  bankChangeHoldHours: 72,
  minIntervalHours: 24,
}

export const PAYOUT_POLICY_KEY = 'payout_policy'
/** What `scripts/create-payout-schema.ts` seeds: Germany on, everything else off. */
export const DEFAULT_PAYOUT_POLICY_DOC = {
  GLOBAL: { ...DEFAULT_PAYOUT_POLICY },
  DE: { ...DEFAULT_PAYOUT_POLICY, enabled: true },
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function isNum(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

function validZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/**
 * `platform_config.payout_policy`: `{ "GLOBAL": {...}, "DE": {...} }`. A market
 * row overrides GLOBAL field by field; unknown or malformed fields keep the
 * default. Anything unreadable means payouts are off.
 */
export function parsePayoutPolicy(raw: unknown, countryCode?: string | null): PayoutPolicy {
  let doc: unknown = raw
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc)
    } catch {
      doc = null
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ...DEFAULT_PAYOUT_POLICY }
  const table = doc as Record<string, unknown>
  const global = (table.GLOBAL ?? {}) as Record<string, unknown>
  const code = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : ''
  const market = ((code && table[code]) || {}) as Record<string, unknown>
  const num = (key: 'minCents' | 'bankChangeHoldHours' | 'minIntervalHours'): number => {
    for (const v of [market[key], global[key]]) if (isNum(v) && v >= 0) return Math.round(v)
    return DEFAULT_PAYOUT_POLICY[key]
  }
  const enabled =
    typeof market.enabled === 'boolean'
      ? market.enabled
      : typeof global.enabled === 'boolean'
        ? global.enabled
        : DEFAULT_PAYOUT_POLICY.enabled
  const timeZone = validZone(market.timeZone)
    ? market.timeZone
    : validZone(global.timeZone)
      ? global.timeZone
      : DEFAULT_PAYOUT_POLICY.timeZone
  return {
    enabled,
    minCents: num('minCents'),
    timeZone,
    bankChangeHoldHours: num('bankChangeHoldHours'),
    minIntervalHours: num('minIntervalHours'),
  }
}

/** Wall-clock fields of an instant in a zone, as a UTC timestamp of the same digits. */
function wallClockMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms))
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
}

/** The instant at which the zone's clock shows the given wall time (as UTC digits). */
function instantOfWallClock(wallMs: number, timeZone: string): number {
  // Two rounds settle the offset across a daylight-saving change.
  let guess = wallMs
  for (let i = 0; i < 3; i += 1) {
    const offset = wallClockMs(guess, timeZone) - guess
    const next = wallMs - offset
    if (next === guess) break
    guess = next
  }
  return guess
}

/** The latest Monday 00:00 (in `timeZone`) at or before `nowMs`. */
export function lastWeeklyCutoffMs(nowMs: number, timeZone: string = DEFAULT_PAYOUT_POLICY.timeZone): number {
  const zone = validZone(timeZone) ? timeZone : DEFAULT_PAYOUT_POLICY.timeZone
  const wall = wallClockMs(nowMs, zone)
  const day = new Date(wall).getUTCDay(); // 0 = Sunday
  const sinceMonday = (day + 6) % 7
  const midnight = Math.floor(wall / DAY_MS) * DAY_MS
  return instantOfWallClock(midnight - sinceMonday * DAY_MS, zone)
}

/** The next Monday 00:00 (in `timeZone`) after `nowMs`: when pending earnings are released. */
export function nextWeeklyCutoffMs(nowMs: number, timeZone: string = DEFAULT_PAYOUT_POLICY.timeZone): number {
  const zone = validZone(timeZone) ? timeZone : DEFAULT_PAYOUT_POLICY.timeZone
  const lastWall = wallClockMs(lastWeeklyCutoffMs(nowMs, zone), zone)
  return instantOfWallClock(lastWall + 7 * DAY_MS, zone)
}

export interface PayoutLedgerEntry extends LedgerEntryLike {
  moveId?: string | null
}

export interface PayoutMoveState {
  status?: string | null
  completedAt?: string | null
}

export interface WithdrawableResult {
  /** Ledger balance (signed). */
  balanceCents: number
  /** Unused promotional fee credit, never paid out. */
  promoCreditCents: number
  /** Card earnings waiting for the next weekly cut-off. */
  pendingCents: number
  /** Card earnings of disputed moves. */
  heldCents: number
  /** What the mover may withdraw now (≥ 0). */
  withdrawableCents: number
}

/**
 * What a mover may withdraw. `moves` maps a move id to its current status and
 * completion time; a card earning whose move is unknown is timed by its ledger
 * row instead (posted within minutes of completion).
 */
export function computeWithdrawable(
  entries: readonly PayoutLedgerEntry[],
  moves: Readonly<Record<string, PayoutMoveState | undefined>>,
  cutoffMs: number,
  nowMs: number = cutoffMs,
): WithdrawableResult {
  const standing = computeFeeStanding(entries, nowMs)
  let pendingCents = 0
  let heldCents = 0
  for (const e of entries) {
    if (e.kind !== 'card_earning') continue
    const amount = isNum(e.amountCents) ? Math.round(e.amountCents) : 0
    if (amount <= 0) continue
    const move = e.moveId ? moves[e.moveId] : undefined
    if (move?.status === 'disputed') {
      heldCents += amount
      continue
    }
    const earned = Date.parse(move?.completedAt ?? '')
    const earnedMs = Number.isFinite(earned) ? earned : Date.parse(e.createdAt)
    // An unreadable time counts as pending: never release what cannot be dated.
    if (!Number.isFinite(earnedMs) || earnedMs >= cutoffMs) pendingCents += amount
  }
  const promoCreditCents = standing.unusedCreditCents
  const withdrawableCents = Math.max(0, standing.balanceCents - promoCreditCents - pendingCents - heldCents)
  return { balanceCents: standing.balanceCents, promoCreditCents, pendingCents, heldCents, withdrawableCents }
}

export type PayoutRefusal =
  | 'payout.notEnabled'
  | 'payout.setupIncomplete'
  | 'payout.frozen'
  | 'payout.onHold'
  | 'payout.tooSoon'
  | 'payout.belowMinimum'
  | 'payout.aboveAvailable'
  | 'payout.invalidAmount'

export interface PayoutAccountState {
  /** Stripe reports the connected account can receive payouts. */
  payoutsEnabled?: boolean | null
  /** Set by an admin. */
  payoutFrozen?: boolean | null
  /** Set after a bank or account change. */
  payoutHoldUntil?: string | null
  /** When the mover's last payout was requested. */
  lastPayoutAt?: string | null
}

/**
 * Why a payout of `amountCents` is refused, or null when it may go ahead. The
 * server runs this with numbers it computed itself; the apps run it only to
 * explain the state before asking.
 */
export function payoutRefusal(
  amountCents: unknown,
  withdrawableCents: number,
  account: PayoutAccountState,
  policy: PayoutPolicy,
  nowMs: number,
): PayoutRefusal | null {
  if (!policy.enabled) return 'payout.notEnabled'
  if (!account.payoutsEnabled) return 'payout.setupIncomplete'
  if (account.payoutFrozen) return 'payout.frozen'
  const hold = Date.parse(account.payoutHoldUntil ?? '')
  if (Number.isFinite(hold) && nowMs < hold) return 'payout.onHold'
  const last = Date.parse(account.lastPayoutAt ?? '')
  if (Number.isFinite(last) && nowMs - last < policy.minIntervalHours * HOUR_MS) return 'payout.tooSoon'
  if (!isNum(amountCents) || !Number.isInteger(amountCents) || amountCents <= 0) return 'payout.invalidAmount'
  if (amountCents < policy.minCents) return 'payout.belowMinimum'
  if (amountCents > withdrawableCents) return 'payout.aboveAvailable'
  return null
}
