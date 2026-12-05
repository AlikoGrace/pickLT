import type { Databases } from 'node-appwrite'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/constants', () => ({ APPWRITE: { DATABASE_ID: 'db', COLLECTIONS: { MOVES: 'moves' } } }))
vi.mock('node-appwrite', () => ({
  ID: { unique: () => 'unique' },
  Query: {
    equal: (k: string, v: unknown) => ({ op: 'equal', k, v }),
    orderAsc: (k: string) => ({ op: 'orderAsc', k }),
    limit: (v: number) => ({ op: 'limit', v }),
  },
}))

import {
  creditIds,
  creditUsable,
  heldCents,
  isReleasingStatus,
  peekCreditCents,
  pickCredit,
  releaseForMove,
  reserveCredit,
  settleForMove,
} from '@/lib/client-credits-server'

/**
 * The web port of the credit helper (referrals plan 5 T3). The same cases as
 * `pickltmobile/__tests__/client-credits-booking.test.ts`, over a small
 * in-memory Appwrite, with and without the atomic counters.
 */
type Row = Record<string, unknown> & { $id: string }
type Q = { op: string; k?: string; v?: unknown }
const state: { tables: Record<string, Row[]>; seq: number; atomic: boolean } = { tables: {}, seq: 0, atomic: true }

function fake(): Databases {
  const api: Record<string, unknown> = {
    listDocuments: async (_db: string, col: string, queries: Q[] = []) => {
      let rows = [...(state.tables[col] ?? [])]
      let limit = 25
      for (const q of queries) {
        if (q.op === 'equal') rows = rows.filter((r) => r[q.k!] === q.v)
        if (q.op === 'limit') limit = q.v as number
      }
      return { documents: rows.slice(0, limit), total: rows.length }
    },
    getDocument: async (_db: string, col: string, id: string) => ({ ...state.tables[col].find((r) => r.$id === id)! }),
    createDocument: async (_db: string, col: string, _id: string, data: Record<string, unknown>) => {
      const table = (state.tables[col] ??= [])
      if (col === 'client_credit_uses' && table.some((r) => r.creditId === data.creditId && r.moveId === data.moveId)) {
        throw Object.assign(new Error('duplicate'), { code: 409 })
      }
      state.seq += 1
      const row = { $id: `${col}_${state.seq}`, ...data } as Row
      table.push(row)
      return row
    },
    updateDocument: async (_db: string, col: string, id: string, patch: Record<string, unknown>) =>
      Object.assign(state.tables[col].find((r) => r.$id === id)!, patch),
  }
  if (state.atomic) {
    api.decrementDocumentAttribute = async (_db: string, col: string, id: string, attr: string, value: number, min: number) => {
      const row = state.tables[col].find((r) => r.$id === id)!
      if ((row[attr] as number) - value < min) throw Object.assign(new Error('below the min limit'), { code: 400 })
      row[attr] = (row[attr] as number) - value
      return row
    }
    api.incrementDocumentAttribute = async (_db: string, col: string, id: string, attr: string, value: number) => {
      const row = state.tables[col].find((r) => r.$id === id)!
      row[attr] = (row[attr] as number) + value
      return row
    }
  }
  return api as unknown as Databases
}

const credit = (over: Partial<Row> = {}): Row => ({
  $id: 'cr_1', userId: 'user_1', amountCents: 1000, remainingCents: 1000, currency: 'EUR', source: 'referral_referrer', status: 'available', ...over,
})
const ids = creditIds()
const t = () => state.tables

beforeEach(() => {
  Object.assign(state, { seq: 0, atomic: true })
  state.tables = { moves: [], client_credits: [credit()], client_credit_uses: [] }
})

describe('which credit', () => {
  it('reads the ids and the held cents', () => {
    expect(ids).toEqual({ databaseId: 'db', moves: 'moves', credits: 'client_credits', uses: 'client_credit_uses' })
    expect(heldCents({ discountCents: 1000 })).toBe(1000)
    expect(heldCents({ discountCents: '1000' })).toBe(0)
    expect(heldCents(null)).toBe(0)
  })

  it('usable: available, something left, same currency, not expired', () => {
    const ctx = { currency: 'EUR', isFirstMove: true, nowMs: Date.parse('2026-12-05T00:00:00.000Z') }
    expect(creditUsable(credit(), ctx)).toBe(true)
    expect(creditUsable(credit({ status: 'used' }), ctx)).toBe(false)
    expect(creditUsable(credit({ remainingCents: 0 }), ctx)).toBe(false)
    expect(creditUsable(credit({ currency: 'GBP' }), ctx)).toBe(false)
    expect(creditUsable(credit({ expiresAt: '2026-12-01T00:00:00.000Z' }), ctx)).toBe(false)
    expect(creditUsable(credit({ source: 'referral_friend' }), { ...ctx, isFirstMove: false })).toBe(false)
  })

  it('a friend`s sign-up credit is for the first move only; a peek never throws', async () => {
    t().client_credits = [credit({ source: 'referral_friend' })]
    expect(await peekCreditCents(fake(), ids, { userId: 'user_1', currency: 'EUR' })).toBe(1000)
    t().moves.push({ $id: 'done', clientId: 'user_1', status: 'completed' })
    expect(await pickCredit(fake(), ids, { userId: 'user_1', currency: 'EUR' })).toBeNull()
    expect(await peekCreditCents(fake(), ids, { userId: 'user_2', currency: 'EUR' })).toBe(0)
    const broken = { listDocuments: async () => { throw new Error('down') } } as unknown as Databases
    expect(await peekCreditCents(broken, ids, { userId: 'user_1', currency: 'EUR' })).toBe(0)
  })
})

describe.each([[true], [false]])('reserve, release, settle (atomic counters: %s)', (atomic) => {
  beforeEach(() => { state.atomic = atomic })

  it('reserving twice for one move is one reservation; two moves cannot hold the same cents', async () => {
    const a = await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm1', currency: 'EUR' })
    expect(a).toEqual({ creditId: 'cr_1', cents: 1000, source: 'client_credit:cr_1' })
    expect(await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm1', currency: 'EUR' })).toEqual(a)
    expect(t().client_credit_uses).toHaveLength(1)
    expect(t().client_credits[0].remainingCents).toBe(0)
    expect(await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm2', currency: 'EUR' })).toBeNull()
  })

  it('release gives the cents back once; the same move can hold the credit again', async () => {
    await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm1', currency: 'EUR' })
    expect(await releaseForMove(fake(), ids, 'm1')).toBe(1000)
    expect(await releaseForMove(fake(), ids, 'm1')).toBe(0)
    expect(t().client_credits[0].remainingCents).toBe(1000)
    await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm1', currency: 'EUR' })
    expect(t().client_credit_uses).toEqual([expect.objectContaining({ status: 'reserved', amountCents: 1000 })])
  })

  it('settle: what the quote took is used, the rest stays; a replay moves nothing', async () => {
    await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm1', currency: 'EUR' })
    expect(await settleForMove(fake(), ids, 'm1', 640)).toBe(640)
    expect(t().client_credit_uses[0]).toMatchObject({ status: 'used', amountCents: 640 })
    expect(t().client_credits[0]).toMatchObject({ remainingCents: 360, status: 'available' })
    expect(await settleForMove(fake(), ids, 'm1', 640)).toBe(0)
    expect(await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm1', currency: 'EUR' })).toBeNull()
  })

  it('a first-move credit is closed at settlement whatever is left', async () => {
    t().client_credits = [credit({ source: 'referral_friend' })]
    await reserveCredit(fake(), ids, { userId: 'user_1', moveId: 'm2', currency: 'EUR' })
    await settleForMove(fake(), ids, 'm2', 400)
    expect(t().client_credits[0]).toMatchObject({ remainingCents: 0, status: 'used' })
  })
})

it('statuses that release a held credit', () => {
  for (const s of ['cancelled_by_client', 'cancelled_by_mover', 'expired']) expect(isReleasingStatus(s)).toBe(true)
  for (const s of ['draft', 'booked', 'completed', null]) expect(isReleasingStatus(s)).toBe(false)
})
