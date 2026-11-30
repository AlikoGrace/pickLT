import { describe, expect, it } from 'vitest'

import type { CrewNegotiationState } from '@/lib/pending-offer'
import {
  CREW_REQUEST_LOOKBACK_MS,
  canAskSmallerCrew,
  clientCrewNotice,
  clientCrewView,
  clientDeadlineAfterAnswer,
  crewAnswerPayload,
  crewAskPayload,
  crewOptionsPayload,
  crewRequestIdOf,
  crewRequestsUrl,
  crewRespondPayload,
  crewStatusPayload,
  effectiveNegotiation,
  laterDeadline,
  moverCanAnswer,
  newCrewRequestIds,
  promptDeadline,
  readCrewOptions,
  readMoverCrewStatus,
  readNegotiation,
  respondOutcome,
} from '@/lib/crew-negotiation-view'

const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const iso = (offsetS: number) => new Date(NOW + offsetS * 1000).toISOString()

const neg = (over: Partial<CrewNegotiationState> = {}): CrewNegotiationState => ({
  id: 'n1',
  status: 'pending',
  round: 1,
  requestedCrew: 2,
  requestedTotal: 120,
  expiresAt: iso(300),
  ...over,
})

describe('payload builders', () => {
  it('builds the client bodies', () => {
    expect(crewOptionsPayload('m1')).toEqual({ moveId: 'm1', action: 'options' })
    expect(crewAskPayload('m1', 2)).toEqual({ moveId: 'm1', action: 'ask', crew: 2 })
    expect(crewRespondPayload('m1', 'original')).toEqual({ moveId: 'm1', action: 'respond', decision: 'original' })
  })

  it('builds the mover bodies, with crew only on a counter', () => {
    expect(crewStatusPayload('n1')).toEqual({ negotiationId: 'n1', action: 'status' })
    expect(crewAnswerPayload('n1', 'counter', 3)).toEqual({ negotiationId: 'n1', action: 'answer', decision: 'counter', crew: 3 })
    expect(crewAnswerPayload('n1', 'accept', 3)).toEqual({ negotiationId: 'n1', action: 'answer', decision: 'accept' })
    expect(crewAnswerPayload('n1', 'decline')).toEqual({ negotiationId: 'n1', action: 'answer', decision: 'decline' })
  })
})

describe('readers', () => {
  it('reads options, dropping junk and sorting by crew', () => {
    expect(
      readCrewOptions({ options: [{ crew: 3, total: 150 }, { crew: 2, total: 120 }, { crew: 'x', total: 1 }, { crew: 1.5, total: 9 }, null] }),
    ).toEqual([
      { crew: 2, total: 120 },
      { crew: 3, total: 150 },
    ])
    expect(readCrewOptions({})).toEqual([])
    expect(readCrewOptions(null)).toEqual([])
  })

  it('reads a negotiation summary', () => {
    expect(readNegotiation({ id: 'n1', status: 'countered', round: 2, requestedCrew: 2, requestedTotal: 120, counterCrew: 3, counterTotal: 150, expiresAt: iso(10) })).toEqual(
      neg({ status: 'countered', round: 2, counterCrew: 3, counterTotal: 150, expiresAt: iso(10) }),
    )
    expect(readNegotiation(null)).toBeNull()
    expect(readNegotiation({ status: 'pending' })).toBeNull()
  })

  it('reads the mover status reply', () => {
    const s = readMoverCrewStatus({
      ok: true,
      moveId: 'm1',
      handle: 'H1',
      currency: 'PLN',
      negotiation: { id: 'n1', status: 'pending', round: 1, requestedCrew: 2, requestedTotal: 120, expiresAt: iso(300) },
      requestedPayout: 90,
      moverCrew: 4,
      counterOptions: [{ crew: 3, total: 150, payout: 110 }, { crew: 3 }],
    })
    expect(s).toEqual({
      moveId: 'm1',
      handle: 'H1',
      currency: 'PLN',
      negotiation: neg(),
      requestedPayout: 90,
      moverCrew: 4,
      counterOptions: [{ crew: 3, total: 150, payout: 110 }],
    })
    expect(readMoverCrewStatus({ ok: false, fnCode: 'crewNegotiation.notOpen' })).toBeNull()
    expect(readMoverCrewStatus({ ok: true, moveId: 'm1' })?.currency).toBe('EUR')
  })
})

describe('client view', () => {
  it('shows the price prompt, or the picker once asked for, with no negotiation', () => {
    expect(clientCrewView({ negotiation: null, picking: false, nowMs: NOW })).toBe('price')
    expect(clientCrewView({ negotiation: null, picking: true, nowMs: NOW })).toBe('picker')
  })

  it('waits while the ask is pending and open', () => {
    expect(clientCrewView({ negotiation: neg(), picking: false, nowMs: NOW })).toBe('waiting')
    expect(clientCrewView({ negotiation: neg({ expiresAt: iso(-1) }), picking: false, nowMs: NOW })).toBe('price')
  })

  it('shows the counter while it is open and priced', () => {
    const c = neg({ status: 'countered', round: 2, counterCrew: 3, counterTotal: 150 })
    expect(clientCrewView({ negotiation: c, picking: false, nowMs: NOW })).toBe('counter')
    expect(clientCrewView({ negotiation: { ...c, counterTotal: undefined }, picking: false, nowMs: NOW })).toBe('price')
    expect(clientCrewView({ negotiation: { ...c, expiresAt: iso(-5) }, picking: false, nowMs: NOW })).toBe('price')
  })

  it('back to the price prompt after a decline or expiry, with a line saying so', () => {
    expect(clientCrewView({ negotiation: neg({ status: 'declined' }), picking: true, nowMs: NOW })).toBe('price')
    expect(clientCrewNotice(neg({ status: 'declined' }), NOW)).toBe('declined')
    expect(clientCrewNotice(neg({ status: 'expired' }), NOW)).toBe('expired')
    expect(clientCrewNotice(neg({ expiresAt: iso(-1) }), NOW)).toBe('expired')
    expect(clientCrewNotice(neg(), NOW)).toBeNull()
    expect(clientCrewNotice(null, NOW)).toBeNull()
  })

  it('offers the ask once, only when a smaller crew is cheaper', () => {
    expect(canAskSmallerCrew([{ crew: 2, total: 100 }], null)).toBe(true)
    expect(canAskSmallerCrew([], null)).toBe(false)
    expect(canAskSmallerCrew([{ crew: 2, total: 100 }], neg({ status: 'declined' }))).toBe(false)
  })

  it('prefers the row negotiation over the local one', () => {
    const local = neg({ id: 'local' })
    expect(effectiveNegotiation(null, local)).toBe(local)
    expect(effectiveNegotiation(neg({ id: 'row' }), local)?.id).toBe('row')
    expect(effectiveNegotiation(undefined, null)).toBeNull()
  })

  it('moves the deadline to an open step that ends later', () => {
    expect(promptDeadline(iso(60), neg({ expiresAt: iso(300) }))).toBe(iso(300))
    expect(promptDeadline(iso(400), neg({ expiresAt: iso(300) }))).toBe(iso(400))
    expect(promptDeadline(iso(60), neg({ status: 'declined', expiresAt: iso(300) }))).toBe(iso(60))
    expect(promptDeadline(iso(60), null)).toBe(iso(60))
  })

  it('maps a respond to what the page hears', () => {
    expect(respondOutcome('accept')).toBe('accepted')
    expect(respondOutcome('original')).toBe('accepted')
    expect(respondOutcome('search')).toBe('declined')
  })
})

describe('mover view', () => {
  const status = (n: CrewNegotiationState | null) => ({
    moveId: 'm1',
    handle: null,
    currency: 'EUR',
    negotiation: n,
    requestedPayout: 90,
    moverCrew: 4,
    counterOptions: [],
  })

  it('answers only a pending, open ask', () => {
    expect(moverCanAnswer(status(neg()), NOW)).toBe(true)
    expect(moverCanAnswer(status(neg({ expiresAt: iso(-1) })), NOW)).toBe(false)
    expect(moverCanAnswer(status(neg({ status: 'countered' })), NOW)).toBe(false)
    expect(moverCanAnswer(status(null), NOW)).toBe(false)
    expect(moverCanAnswer(null, NOW)).toBe(false)
  })

  it('knows when the client answers next', () => {
    const args = { negotiation: neg({ status: 'countered', expiresAt: iso(300) }), nowMs: NOW, clientConfirmSeconds: 180 }
    expect(clientDeadlineAfterAnswer({ ...args, decision: 'counter' })).toBe(iso(300))
    expect(clientDeadlineAfterAnswer({ ...args, decision: 'decline' })).toBe(iso(180))
    expect(clientDeadlineAfterAnswer({ ...args, decision: 'accept' })).toBeNull()
  })

  it('picks the later deadline', () => {
    expect(laterDeadline(iso(10), iso(20))).toBe(iso(20))
    expect(laterDeadline(iso(30), 'junk')).toBe(iso(30))
    expect(laterDeadline(null, iso(5))).toBe(iso(5))
    expect(laterDeadline(null, undefined)).toBeNull()
  })
})

describe('finding the request in the notification feed', () => {
  const doc = (id: string, createdOffsetS: number, type: string, data: unknown) => ({
    $id: id,
    $createdAt: iso(createdOffsetS),
    type,
    data: typeof data === 'string' ? data : JSON.stringify(data),
  })

  it('reads the negotiation id from a crew_request or a system row with the request key', () => {
    expect(crewRequestIdOf(doc('a', 0, 'crew_request', { negotiationId: 'n1' }))).toBe('n1')
    expect(crewRequestIdOf(doc('b', 0, 'system', { negotiationId: 'n2', i18nKey: 'crewNegotiation.request' }))).toBe('n2')
    expect(crewRequestIdOf(doc('c', 0, 'system', { negotiationId: 'n3', i18nKey: 'crewNegotiation.declined' }))).toBeNull()
    expect(crewRequestIdOf(doc('d', 0, 'crew_answer', { negotiationId: 'n4' }))).toBeNull()
    expect(crewRequestIdOf(doc('e', 0, 'crew_request', 'not json'))).toBeNull()
    expect(crewRequestIdOf({ type: 'crew_request', data: { negotiationId: 'n5' } })).toBe('n5')
  })

  it('lists unseen requests from the lookback window, oldest first, once each', () => {
    const docs = [
      doc('a', -30, 'crew_request', { negotiationId: 'n2' }),
      doc('b', -60, 'crew_request', { negotiationId: 'n1' }),
      doc('c', -20, 'crew_request', { negotiationId: 'n1' }),
      doc('d', -10, 'crew_request', { negotiationId: 'seen' }),
      doc('e', -CREW_REQUEST_LOOKBACK_MS / 1000 - 1, 'crew_request', { negotiationId: 'old' }),
      doc('f', -5, 'move_cancelled', { moveId: 'm1' }),
    ]
    expect(newCrewRequestIds(docs, new Set(['seen']), NOW)).toEqual(['n1', 'n2'])
  })

  it('asks the feed for the lookback window', () => {
    const url = crewRequestsUrl(NOW)
    expect(url.startsWith('/api/notifications?limit=20&since=')).toBe(true)
    expect(decodeURIComponent(url.split('since=')[1])).toBe(new Date(NOW - CREW_REQUEST_LOOKBACK_MS).toISOString())
  })
})
