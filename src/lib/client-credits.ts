/**
 * Client credits on the web (pickltmobile plan referrals/5 T4): what the
 * account page lists and what a price preview takes off. Port of
 * `pickltmobile/lib/client-credits.ts`; the server decides and holds the credit
 * (`client-credits-server.ts`), these rules only mirror it for display.
 */

export type ClientCreditSource = 'referral_referrer' | 'referral_friend' | 'admin'
export type ClientCreditStatus = 'available' | 'used' | 'expired'

export interface ClientCredit {
  id: string
  amountCents: number
  remainingCents: number
  currency: string
  source: ClientCreditSource
  status: ClientCreditStatus
  expiresAt: string | null
  createdAt: string
}

/** A friend's sign-up credit is for the first move only. */
export const FIRST_MOVE_ONLY_SOURCE: ClientCreditSource = 'referral_friend'

const wholeCents = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0)
const currencyOf = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z]{3}$/.test(v.trim()) ? v.trim().toUpperCase() : 'EUR')

export function toClientCredit(doc: Record<string, unknown>): ClientCredit {
  const source = doc.source === 'referral_friend' || doc.source === 'admin' ? doc.source : 'referral_referrer'
  const status = doc.status === 'used' || doc.status === 'expired' ? doc.status : 'available'
  return {
    id: String(doc.$id ?? ''),
    amountCents: wholeCents(doc.amountCents),
    remainingCents: wholeCents(doc.remainingCents),
    currency: currencyOf(doc.currency),
    source,
    status,
    expiresAt: typeof doc.expiresAt === 'string' && doc.expiresAt ? doc.expiresAt : null,
    createdAt: typeof doc.$createdAt === 'string' ? doc.$createdAt : '',
  }
}

/** May this credit pay for a move in `currency` now? Mirrors the server's `creditUsable`. */
export function creditUsable(
  credit: ClientCredit,
  ctx: { currency: string | null | undefined; isFirstMove: boolean; nowMs: number },
): boolean {
  if (credit.status !== 'available' || credit.remainingCents <= 0) return false
  if (credit.currency !== currencyOf(ctx.currency)) return false
  if (credit.source === FIRST_MOVE_ONLY_SOURCE && !ctx.isFirstMove) return false
  const expires = credit.expiresAt ? Date.parse(credit.expiresAt) : NaN
  return !(Number.isFinite(expires) && expires <= ctx.nowMs)
}

/**
 * What the next booking in `currency` would be offered, in cents: the whole of
 * the oldest usable credit (one credit per move), 0 when there is none.
 */
export function usableCreditCents(
  credits: readonly ClientCredit[],
  ctx: { currency: string | null | undefined; isFirstMove: boolean; nowMs: number },
): number {
  const oldestFirst = [...credits].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  return oldestFirst.find((c) => creditUsable(c, ctx))?.remainingCents ?? 0
}

/** The copy key segment for a credit's source (`referrals:credits.source.*`). */
export function creditSourceKey(source: ClientCreditSource): 'referrer' | 'friend' | 'admin' {
  if (source === 'referral_friend') return 'friend'
  return source === 'admin' ? 'admin' : 'referrer'
}

export type CreditDisplayState = 'available' | 'firstMoveOnly' | 'inUse' | 'used' | 'expired'

/** How a credit is shown in the list. `inUse`: all of it is held by a booked move. */
export function creditDisplayState(credit: ClientCredit, ctx: { isFirstMove: boolean; nowMs: number }): CreditDisplayState {
  if (credit.status === 'used') return 'used'
  const expires = credit.expiresAt ? Date.parse(credit.expiresAt) : NaN
  if (credit.status === 'expired' || (Number.isFinite(expires) && expires <= ctx.nowMs)) return 'expired'
  if (credit.remainingCents <= 0) return 'inUse'
  if (credit.source === FIRST_MOVE_ONLY_SOURCE && !ctx.isFirstMove) return 'firstMoveOnly'
  return 'available'
}

export interface ClientCreditsSnapshot {
  credits: ClientCredit[]
  /** True while the client has no completed move (a friend's credit can still be used). */
  isFirstMove: boolean
}

export const NO_CREDITS: ClientCreditsSnapshot = { credits: [], isFirstMove: true }

/** `GET /api/user/credits`, read defensively. */
export function toCreditsSnapshot(raw: unknown): ClientCreditsSnapshot {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rows = Array.isArray(obj.credits) ? obj.credits : []
  return {
    credits: rows.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object').map(toClientCredit),
    isFirstMove: obj.isFirstMove !== false,
  }
}
