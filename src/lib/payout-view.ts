/**
 * Mover payouts on the web: the wire shapes of the `payouts` function (plan
 * `pickltmobile/.agent/plans/payouts/0.master.md` §12 "Contract") and the
 * small pure rules the earnings page needs to show them. No I/O, no React.
 */

/** The actions a signed-in mover may ask of the `payouts` function. */
export const PAYOUT_ACTIONS = ['status', 'onboard', 'challenge', 'withdraw', 'dashboard', 'retry', 'list'] as const
export type PayoutAction = (typeof PAYOUT_ACTIONS)[number]

export function isPayoutAction(v: unknown): v is PayoutAction {
  return typeof v === 'string' && (PAYOUT_ACTIONS as readonly string[]).includes(v)
}

/**
 * The body fields each action takes, and nothing else: the proxy route copies
 * only these, so a browser cannot name the channel (`via`, `platform`) or
 * reach a field the contract does not list.
 */
export const PAYOUT_ACTION_FIELDS: Record<PayoutAction, readonly string[]> = {
  status: ['refresh'],
  onboard: [],
  challenge: ['purpose', 'amountCents'],
  withdraw: ['challengeId', 'code'],
  dashboard: ['challengeId', 'code'],
  retry: ['payoutId'],
  list: [],
}

export type PayoutSetupStatus = 'none' | 'pending' | 'restricted' | 'ready'
export type PayoutHoldReason = 'bank' | 'email' | 'phone' | 'password' | 'admin'
export type PayoutStatusValue = 'requested' | 'transferred' | 'in_transit' | 'paid' | 'bank_failed' | 'failed'
export type PayoutChallengePurpose = 'payout' | 'bank_dashboard'

export interface PayoutStatus {
  enabled: boolean
  setupStatus: PayoutSetupStatus
  payoutsEnabled: boolean
  bankLast4: string | null
  bankName: string | null
  holdUntil: string | null
  holdReason: PayoutHoldReason | null
  frozen: boolean
  currency: string
  balanceCents: number
  withdrawableCents: number
  pendingCents: number
  heldCents: number
  promoCreditCents: number
  minCents: number
  nextReleaseAt: string | null
  lastPayoutAt: string | null
  /** Why the full amount cannot be withdrawn now (a `payout.*` code), or null. */
  refusal: string | null
}

export interface PayoutRow {
  id: string
  amountCents: number
  currency: string
  status: PayoutStatusValue | string
  arrivalDate: string | null
  failureCode: string | null
  createdAt: string
}

export interface PayoutChallenge {
  challengeId: string
  expiresAt: string | null
  emailHint: string
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const cents = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0)

const SETUP: readonly string[] = ['none', 'pending', 'restricted', 'ready']
const HOLD_REASONS: readonly string[] = ['bank', 'email', 'phone', 'password', 'admin']

/** A `status` reply, with every field given a safe value. Null when it is not an object. */
export function toPayoutStatus(raw: unknown): PayoutStatus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  return {
    enabled: o.enabled === true,
    setupStatus: (SETUP.includes(o.setupStatus as string) ? o.setupStatus : 'none') as PayoutSetupStatus,
    payoutsEnabled: o.payoutsEnabled === true,
    bankLast4: str(o.bankLast4),
    bankName: str(o.bankName),
    holdUntil: str(o.holdUntil),
    holdReason: (HOLD_REASONS.includes(o.holdReason as string) ? o.holdReason : null) as PayoutHoldReason | null,
    frozen: o.frozen === true,
    currency: str(o.currency) ?? 'EUR',
    balanceCents: cents(o.balanceCents),
    withdrawableCents: Math.max(0, cents(o.withdrawableCents)),
    pendingCents: Math.max(0, cents(o.pendingCents)),
    heldCents: Math.max(0, cents(o.heldCents)),
    promoCreditCents: Math.max(0, cents(o.promoCreditCents)),
    minCents: Math.max(0, cents(o.minCents)),
    nextReleaseAt: str(o.nextReleaseAt),
    lastPayoutAt: str(o.lastPayoutAt),
    refusal: str(o.refusal),
  }
}

export function toPayoutRow(raw: unknown): PayoutRow | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const id = str(o.id)
  if (!id) return null
  return {
    id,
    amountCents: cents(o.amountCents),
    currency: str(o.currency) ?? 'EUR',
    status: str(o.status) ?? 'requested',
    arrivalDate: str(o.arrivalDate),
    failureCode: str(o.failureCode),
    createdAt: str(o.createdAt) ?? '',
  }
}

export function toPayoutRows(raw: unknown): PayoutRow[] {
  return Array.isArray(raw) ? raw.map(toPayoutRow).filter((r): r is PayoutRow => r !== null) : []
}

export function toPayoutChallenge(raw: unknown): PayoutChallenge | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const challengeId = str(o.challengeId)
  if (!challengeId) return null
  return { challengeId, expiresAt: str(o.expiresAt), emailHint: str(o.emailHint) ?? '' }
}

/** True while a hold set after a bank or account change is still running. */
export function holdActive(holdUntil: string | null | undefined, nowMs: number): boolean {
  const until = Date.parse(holdUntil ?? '')
  return Number.isFinite(until) && nowMs < until
}

// ── Amount entry ────────────────────────────────────────────────────────────

/**
 * What the mover typed, in cents: "187,01", "187.01", "187" and "1.234,56" /
 * "1,234.56" all read as expected. Null for anything that is not a positive
 * amount with at most two decimals.
 */
export function parseAmountToCents(input: string): number | null {
  const s = input.replace(/[\s\u00a0\u202f']/g, '')
  if (!/^\d[\d.,]*$/.test(s)) return null
  const lastSep = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'))
  let whole = s
  let frac = ''
  if (lastSep >= 0) {
    const tail = s.slice(lastSep + 1)
    if (tail.length === 1 || tail.length === 2) {
      // The last mark is the decimal one.
      whole = s.slice(0, lastSep)
      frac = tail
    } else if (tail.length !== 3) {
      return null
    }
    // Otherwise three digits follow it: a thousands mark ("1.234"), checked below.
  }
  // Grouping marks, where present, must sit every three digits, be one and the
  // same mark, and not the decimal one ("12,345,6" is not an amount).
  if (!/^\d+$/.test(whole)) {
    const grouped = /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.exec(whole)
    if (!grouped || (frac && grouped[1] === s[lastSep])) return null
  }
  const value = Number(whole.replace(/[.,]/g, '')) * 100 + Number(frac.padEnd(2, '0') || '0')
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

/** Cents as a plain decimal for an input field ("187.01"). */
export function centsToInput(amountCents: number): string {
  return (Math.max(0, Math.round(amountCents)) / 100).toFixed(2)
}

/**
 * Why this amount cannot be asked for, before bothering the server (which
 * decides again with its own numbers), or null.
 */
export function amountRefusal(
  amountCents: number | null,
  status: Pick<PayoutStatus, 'withdrawableCents' | 'minCents'>,
): 'payout.invalidAmount' | 'payout.belowMinimum' | 'payout.aboveAvailable' | null {
  if (amountCents == null || !Number.isInteger(amountCents) || amountCents <= 0) return 'payout.invalidAmount'
  if (amountCents < status.minCents) return 'payout.belowMinimum'
  if (amountCents > status.withdrawableCents) return 'payout.aboveAvailable'
  return null
}

// ── Codes ───────────────────────────────────────────────────────────────────

/** A new code may be asked for once per this many seconds (plan §5). */
export const RESEND_COOLDOWN_SECONDS = 60

/** The digits of what was typed or pasted, six at most. */
export function cleanCode(input: string): string {
  return input.replace(/\D/g, '').slice(0, 6)
}

export function isCompleteCode(code: string): boolean {
  return /^\d{6}$/.test(code)
}

/** Whole seconds until a new code may be asked for (0: now). */
export function resendSecondsLeft(sentAtMs: number, nowMs: number, cooldownSeconds = RESEND_COOLDOWN_SECONDS): number {
  return Math.max(0, Math.ceil((sentAtMs + cooldownSeconds * 1000 - nowMs) / 1000))
}

// ── Labels and messages ─────────────────────────────────────────────────────

// i18n-keys: web:mover.payout.status.requested.label, web:mover.payout.status.transferred.label
// i18n-keys: web:mover.payout.status.inTransit.label, web:mover.payout.status.paid.label
// i18n-keys: web:mover.payout.status.bankFailed.label, web:mover.payout.status.failed.label
const STATUS_KEYS: Record<string, string> = {
  requested: 'requested',
  transferred: 'transferred',
  in_transit: 'inTransit',
  paid: 'paid',
  bank_failed: 'bankFailed',
  failed: 'failed',
}

/** The catalog key of a payout's status; an unknown status reads as "requested". */
export function payoutStatusKey(status: string): string {
  return `web:mover.payout.status.${STATUS_KEYS[status] ?? 'requested'}.label`
}

export type PayoutTone = 'green' | 'blue' | 'red'

export function payoutStatusTone(status: string): PayoutTone {
  if (status === 'paid') return 'green'
  if (status === 'failed' || status === 'bank_failed') return 'red'
  return 'blue'
}

const PAYOUT_CODES: readonly string[] = [
  'payout.notEnabled',
  'payout.setupIncomplete',
  'payout.frozen',
  'payout.onHold',
  'payout.tooSoon',
  'payout.belowMinimum',
  'payout.aboveAvailable',
  'payout.invalidAmount',
  'payout.notVerified',
  'payout.transferFailed',
  'payout.tryLater',
  'payout.notFound',
]

/** The function's code names on the left, this catalog's on the right. */
const OTHER_CODES: Record<string, string> = {
  'otp.invalid': 'errors:otp.invalid',
  'otp.expired': 'errors:otp.expired',
  'otp.tooManyAttempts': 'errors:otp.tooManyAttempts',
  'otp.cooldown': 'errors:otp.cooldown',
  'mover.notAMover': 'errors:mover.profileNotFound',
  'api.unauthorized': 'errors:api.unauthorized',
  'device.notTrusted': 'errors:device.notTrusted',
}

export const PAYOUT_ERROR_FALLBACK = 'web:mover.payout.error.generic'

// i18n-keys: errors:payout.notEnabled, errors:payout.setupIncomplete, errors:payout.frozen, errors:payout.onHold
// i18n-keys: errors:payout.tooSoon, errors:payout.belowMinimum, errors:payout.aboveAvailable, errors:payout.invalidAmount
// i18n-keys: errors:payout.notVerified, errors:payout.transferFailed, errors:payout.tryLater, errors:payout.notFound
/** `fnCode` of a refused `payouts` call → the catalog key of its sentence. */
export function payoutErrorKey(fnCode: string | null | undefined, fallback: string = PAYOUT_ERROR_FALLBACK): string {
  if (!fnCode) return fallback
  if (PAYOUT_CODES.includes(fnCode)) return `errors:${fnCode}`
  return OTHER_CODES[fnCode] ?? fallback
}

/** Stripe's pages only: never follow a link that is not https. */
export function isSafeExternalUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/[^\s/]+/i.test(url)
}

// ── Return from Stripe ──────────────────────────────────────────────────────

/** Where the mover app listens for the way back from Stripe's setup pages. */
export const PAYOUT_APP_RETURN_URL = 'pickltemover://payout-return'

export type PayoutReturnKind = 'return' | 'refresh'

/** `?payout=return` (setup left normally) or `?payout=refresh` (the link expired). */
export function payoutReturnKind(value: string | null | undefined): PayoutReturnKind | null {
  return value === 'return' || value === 'refresh' ? value : null
}

type Params = { get(name: string): string | null }

function paramsOf(search: string | Params | null | undefined): Params {
  if (!search) return new URLSearchParams()
  return typeof search === 'string' ? new URLSearchParams(search) : search
}

/**
 * The page Stripe sends a mover back to when the setup was started in the
 * mover app: `/earnings?payout=return|refresh&app=1`. The browser that opens
 * it usually holds no web session, so this one address is shown signed out
 * (nothing but the way back to the app) instead of being sent to the login.
 */
export function isPayoutAppReturn(pathname: string, search: string | Params | null | undefined): boolean {
  if (pathname !== '/earnings') return false
  const params = paramsOf(search)
  return params.get('app') === '1' && payoutReturnKind(params.get('payout')) !== null
}
