/**
 * Crew negotiation on a higher price, server half (plan crew/3, part 2). Web
 * port of the `crew*` actions of `functions/acceptmove/src/main.js`; the client
 * routes and the mover route call it. Only the crew size is negotiated: every
 * price is `priceForCrewSize` (the engine), never above the price the client
 * was shown. Agreement assigns the mover the way `/api/moves/offer-decision`
 * does. Expiry is the `expirepriorityrequests` function's.
 */
import { ID, Query, type Databases } from 'node-appwrite'

import { APPWRITE } from '@/lib/constants'
import { relId, writeNotification } from '@/lib/notify'
import {
  ASSIGNABLE_STATUSES,
  AWAITING_CLIENT,
  CLIENT_CONFIRM_SECONDS,
  assignMoveToMover,
  closeOtherOffers,
  floorCrewOfMove,
  loadPricingOverrides,
  movePriceColumns,
  offerNeedsClientConfirmation,
  parsePendingOffer,
  pendingOfferExpired,
  priceForCrewSize,
} from '@/lib/offer-pricing-server'
import type { PendingOffer } from '@/lib/pending-offer'
import type { PricingConfig } from '@/lib/pricing'
import {
  CREW_NOTIFICATION_TYPES,
  NEGOTIATION_STATUS,
  OPEN_NEGOTIATION_STATUSES,
  askableCrews,
  counterCrews,
  checkAnswer,
  checkRespond,
  negotiationSummary,
  stepDeadline,
  type NegotiationRow,
} from '@/lib/crew-negotiation'
import { touchWorkDay, type WorkHoursDb } from '@/lib/work-hours-server'

type Row = Record<string, unknown>
export interface CrewReply {
  status: number
  body: Row
}

const COLLECTION = () => APPWRITE.COLLECTIONS.CREW_NEGOTIATIONS
const ok = (body: Row): CrewReply => ({ status: 200, body: { ok: true, ...body } })
const fail = (status: number, fnCode: string): CrewReply => ({ status, body: { ok: false, fnCode } })

const moverCrewOf = (profile: Row): number | null =>
  typeof profile?.crewSize === 'number' && Number.isFinite(profile.crewSize) ? Math.floor(profile.crewSize) : null
const moneyOf = (move: Row): string => (typeof move.currency === 'string' && move.currency ? move.currency : 'EUR')

/** The newest negotiation of a price prompt. */
async function negotiationOf(databases: Databases, requestId: string): Promise<NegotiationRow | null> {
  const r = await databases.listDocuments(APPWRITE.DATABASE_ID, COLLECTION(), [
    Query.equal('requestId', requestId),
    Query.orderDesc('$createdAt'),
    Query.limit(1),
  ])
  return (r.documents[0] as unknown as NegotiationRow) ?? null
}

/** Close every open negotiation of a prompt (the client answered the price directly). Never throws. */
export async function closeOpenNegotiations(databases: Databases, requestId: string, status: string = NEGOTIATION_STATUS.declined) {
  try {
    const r = await databases.listDocuments(APPWRITE.DATABASE_ID, COLLECTION(), [
      Query.equal('requestId', requestId),
      Query.equal('status', OPEN_NEGOTIATION_STATUSES),
      Query.limit(10),
    ])
    for (const row of r.documents) {
      await databases.updateDocument(APPWRITE.DATABASE_ID, COLLECTION(), row.$id, { status, respondedAt: new Date().toISOString() })
    }
  } catch (e) {
    console.warn('[crew-negotiation] closing open negotiations failed:', e)
  }
}

/** The prompt JSON with the negotiation state laid on and its deadline moved (port of `withNegotiation`). */
function withNegotiation(pendingOfferRaw: unknown, row: NegotiationRow, expiresAtIso: string): string | null {
  const p = parsePendingOffer(pendingOfferRaw)
  if (!p) return null
  return JSON.stringify({ ...p, expiresAt: expiresAtIso, negotiation: negotiationSummary(row) })
}

interface Prompt {
  move: Row & { $id: string }
  pending: PendingOffer
  profile: Row & { $id: string }
  overrides: PricingConfig
}

async function promptForClient(databases: Databases, userId: string, moveId: unknown): Promise<Prompt | CrewReply> {
  if (!moveId || typeof moveId !== 'string') return fail(400, 'generic.badRequest')
  const move = (await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId)) as unknown as Row & { $id: string }
  if (relId(move.clientId) !== userId) return fail(403, 'api.forbidden')
  const pending = parsePendingOffer(move.pendingOffer)
  if (!pending) return fail(409, 'offer.notPending')
  const request = await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, pending.requestId)
  if (request.status !== AWAITING_CLIENT) return fail(409, 'offer.notPending')
  if (pendingOfferExpired(pending, Date.now())) return fail(409, 'offer.expired')
  const profile = (await databases.getDocument(
    APPWRITE.DATABASE_ID,
    APPWRITE.COLLECTIONS.MOVER_PROFILES,
    pending.moverProfileId,
  )) as unknown as Row & { $id: string }
  const overrides = await loadPricingOverrides(databases, move.countryCode)
  return { move, pending, profile, overrides }
}

function askOptions({ move, pending, profile, overrides }: Prompt): { crew: number; total: number }[] {
  const moverCrew = moverCrewOf(profile)
  const floor = floorCrewOfMove(move)
  if (moverCrew === null || floor === null) return []
  const own = priceForCrewSize({ move, mover: profile, crew: moverCrew, config: overrides, approachM: pending.approachM })
  const reference = own ? Math.min(own.total, pending.total) : pending.total
  const out: { crew: number; total: number }[] = []
  for (const crew of askableCrews(floor, moverCrew)) {
    const offer = priceForCrewSize({ move, mover: profile, crew, config: overrides, approachM: pending.approachM })
    if (offer && offerNeedsClientConfirmation(offer.total, reference)) out.push({ crew, total: offer.total })
  }
  return out
}

/** Agreement on `crew`: the engine's price for it, assigned like the client's price confirmation. */
async function assignAtCrew(
  databases: Databases,
  prompt: Prompt,
  row: NegotiationRow,
  crew: number,
  shownTotal: number,
): Promise<CrewReply | { total: number }> {
  const { move, pending, profile, overrides } = prompt
  const nowIso = new Date().toISOString()
  const close = async (fnCode: string) => {
    await databases
      .updateDocument(APPWRITE.DATABASE_ID, COLLECTION(), row.$id, { status: NEGOTIATION_STATUS.expired, respondedAt: nowIso })
      .catch(() => {})
    return fail(409, fnCode)
  }
  const offer = priceForCrewSize({ move, mover: profile, crew, config: overrides, approachM: pending.approachM })
  if (!offer || offerNeedsClientConfirmation(shownTotal, offer.total) || offerNeedsClientConfirmation(pending.total, offer.total)) {
    return close('offer.expired')
  }
  const existingMover = relId(move.moverProfileId)
  if ((existingMover && existingMover !== pending.moverProfileId) || !ASSIGNABLE_STATUSES.has(move.status)) return close('offer.notPending')

  await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, pending.requestId, {
    status: 'accepted',
    respondedAt: nowIso,
  })
  await assignMoveToMover({ databases, moveId: move.$id, moverProfile: profile, priceColumns: movePriceColumns(offer), tag: 'crew-negotiation' })
  await touchWorkDay(databases as unknown as WorkHoursDb, profile.$id)
  await closeOtherOffers({ databases, moveId: move.$id, acceptedRequestId: pending.requestId })
  await databases.updateDocument(APPWRITE.DATABASE_ID, COLLECTION(), row.$id, {
    status: NEGOTIATION_STATUS.accepted,
    agreedCrew: crew,
    respondedAt: nowIso,
  })
  return { total: offer.total }
}

async function notify(userId: string | null, type: keyof typeof CREW_NOTIFICATION_TYPES, title: string, body: string, data: Row, key: string, params: Row) {
  if (!userId) return
  await writeNotification({
    userId,
    type: CREW_NOTIFICATION_TYPES[type],
    title,
    body,
    data,
    i18n: { key, params: params as Record<string, string | number> },
  }).catch((e) => console.warn('[crew-negotiation] notification failed:', e))
}

/**
 * Client actions: `options` (the sizes they may ask for, each priced),
 * `ask` (`crew`), `respond` (`decision`: accept the counter; `original` and
 * `search` are answered by `/api/moves/offer-decision`, which the route calls).
 */
export async function clientCrewAction(databases: Databases, userId: string, body: Row): Promise<CrewReply> {
  const got = await promptForClient(databases, userId, body.moveId)
  if ('status' in got && 'body' in got) return got as CrewReply
  const prompt = got as Prompt
  const { move, pending, profile } = prompt
  const nowMs = Date.now()
  const row = await negotiationOf(databases, pending.requestId)

  if (body.action === 'options') {
    return ok({
      moveId: move.$id,
      original: pending.total,
      moverCrew: moverCrewOf(profile),
      floorCrew: floorCrewOfMove(move),
      options: row ? [] : askOptions(prompt),
      negotiation: negotiationSummary(row),
    })
  }

  if (body.action === 'ask') {
    if (row) return fail(409, 'crewNegotiation.notOpen')
    const crew = typeof body.crew === 'number' ? body.crew : Number(body.crew)
    if (!askableCrews(floorCrewOfMove(move), moverCrewOf(profile)).includes(crew)) return fail(400, 'crewNegotiation.outOfRange')
    const option = askOptions(prompt).find((o) => o.crew === crew)
    if (!option) return fail(400, 'crewNegotiation.outOfRange')
    const created = (await databases.createDocument(
      APPWRITE.DATABASE_ID,
      COLLECTION(),
      ID.unique(),
      {
        moveId: move.$id,
        requestId: pending.requestId,
        moverProfileId: pending.moverProfileId,
        clientId: userId,
        round: 1,
        status: NEGOTIATION_STATUS.pending,
        requestedCrew: crew,
        requestedTotalCents: Math.round(option.total * 100),
        originalTotalCents: Math.round(pending.total * 100),
        currency: moneyOf(move).slice(0, 3),
        expiresAt: stepDeadline(nowMs),
      },
      [],
    )) as unknown as NegotiationRow
    const pendingOffer = withNegotiation(move.pendingOffer, created, String(created.expiresAt))
    if (pendingOffer) await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, move.$id, { pendingOffer })
    await notify(
      relId(profile.userId),
      'request',
      'Smaller crew requested',
      'The client asks for a smaller crew. Open the move to answer.',
      { moveId: move.$id, handle: move.handle ?? null, requestId: pending.requestId, negotiationId: created.$id },
      'crewNegotiation.request',
      { handle: String(move.handle ?? ''), crew, amount: option.total.toFixed(2), currency: moneyOf(move) },
    )
    return ok({ action: 'ask', negotiation: negotiationSummary(created) })
  }

  // respond: accept the counter (original / search are the route's to forward)
  const bad = checkRespond({ row, decision: body.decision, nowMs })
  if (bad) return fail(bad === 'generic.badRequest' ? 400 : 409, bad)
  if (body.decision !== 'accept' || !row) return fail(400, 'generic.badRequest')
  const crew = Number(row.counterCrew)
  const done = await assignAtCrew(databases, prompt, row, crew, (Number(row.counterTotalCents) || 0) / 100)
  if ('status' in done) return done
  await notify(
    relId(profile.userId),
    'answer',
    'Crew size agreed',
    'The client agreed to your crew size.',
    { moveId: move.$id, handle: move.handle ?? null, negotiationId: row.$id },
    'crewNegotiation.clientAccepted',
    { handle: String(move.handle ?? ''), crew },
  )
  return ok({ action: 'respond', decision: 'accept', moveId: move.$id, handle: move.handle ?? null, total: done.total, crew })
}

/** Mover actions: `status` (the ask and the sizes they may counter with) and `answer` (`decision`, `crew`). */
export async function moverCrewAction(databases: Databases, moverProfile: Row & { $id: string }, body: Row): Promise<CrewReply> {
  if (!body.negotiationId || typeof body.negotiationId !== 'string') return fail(400, 'generic.badRequest')
  let row: NegotiationRow
  try {
    row = (await databases.getDocument(APPWRITE.DATABASE_ID, COLLECTION(), body.negotiationId)) as unknown as NegotiationRow
  } catch {
    return fail(404, 'crewNegotiation.notOpen')
  }
  if (row.moverProfileId !== moverProfile.$id) return fail(403, 'request.notOwned')
  const moveId = String(row.moveId)
  const move = (await databases.getDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId)) as unknown as Row & { $id: string }
  const pending = parsePendingOffer(move.pendingOffer)
  const overrides = await loadPricingOverrides(databases, move.countryCode)
  const moverCrew = moverCrewOf(moverProfile)
  const priceFor = (crew: number) =>
    priceForCrewSize({ move, mover: moverProfile, crew, config: overrides, approachM: pending ? pending.approachM : null })

  if (body.action === 'status') {
    const asked = typeof row.requestedCrew === 'number' ? priceFor(row.requestedCrew) : null
    return ok({
      moveId,
      handle: move.handle ?? null,
      currency: moneyOf(move),
      negotiation: negotiationSummary(row),
      requestedPayout: asked ? asked.payout : null,
      moverCrew,
      counterOptions:
        row.status === NEGOTIATION_STATUS.pending && (Number(row.round) || 1) < 2
          ? counterCrews(row.requestedCrew, moverCrew)
              .map((crew) => ({ crew, offer: priceFor(crew) }))
              .filter((o) => o.offer)
              .map((o) => ({ crew: o.crew, total: o.offer!.total, payout: o.offer!.payout }))
          : [],
    })
  }

  if (!pending || pending.requestId !== row.requestId) {
    await databases
      .updateDocument(APPWRITE.DATABASE_ID, COLLECTION(), row.$id, { status: NEGOTIATION_STATUS.expired, respondedAt: new Date().toISOString() })
      .catch(() => {})
    return fail(409, 'crewNegotiation.notOpen')
  }
  const nowMs = Date.now()
  const crew = body.crew === undefined ? undefined : typeof body.crew === 'number' ? body.crew : Number(body.crew)
  const bad = checkAnswer({ row, moverCrew, decision: body.decision, crew, nowMs })
  if (bad) return fail(bad === 'generic.badRequest' || bad === 'crewNegotiation.outOfRange' ? 400 : 409, bad)
  const clientAuthId = relId(move.clientId)
  const nowIso = new Date(nowMs).toISOString()
  const prompt: Prompt = { move, pending, profile: moverProfile, overrides }

  if (body.decision === 'accept') {
    const asked = Number(row.requestedCrew)
    const done = await assignAtCrew(databases, prompt, row, asked, (Number(row.requestedTotalCents) || 0) / 100)
    if ('status' in done) return done
    await notify(
      clientAuthId,
      'answer',
      'Smaller crew accepted',
      'Your mover accepted the smaller crew.',
      { moveId, handle: move.handle ?? null, negotiationId: row.$id },
      'crewNegotiation.accepted',
      { crew: asked, amount: done.total.toFixed(2), currency: moneyOf(move) },
    )
    return ok({ action: 'answer', decision: 'accept', moveId, handle: move.handle ?? null, total: done.total, crew: asked })
  }

  if (body.decision === 'counter') {
    const offer = priceFor(crew as number)
    if (!offer || offerNeedsClientConfirmation(pending.total, offer.total)) return fail(400, 'crewNegotiation.outOfRange')
    const updated = (await databases.updateDocument(APPWRITE.DATABASE_ID, COLLECTION(), row.$id, {
      status: NEGOTIATION_STATUS.countered,
      round: 2,
      counterCrew: crew,
      counterTotalCents: Math.round(offer.total * 100),
      expiresAt: stepDeadline(nowMs),
      respondedAt: nowIso,
    })) as unknown as NegotiationRow
    const pendingOffer = withNegotiation(move.pendingOffer, updated, String(updated.expiresAt))
    if (pendingOffer) await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId, { pendingOffer })
    await notify(
      clientAuthId,
      'counter',
      'New crew size offered',
      'Your mover offers another crew size. Open the move to answer.',
      { moveId, handle: move.handle ?? null, negotiationId: row.$id },
      'crewNegotiation.counter',
      { crew: crew as number, amount: offer.total.toFixed(2), currency: moneyOf(move) },
    )
    return ok({ action: 'answer', decision: 'counter', negotiation: negotiationSummary(updated) })
  }

  // decline: the higher price is back with the client with a fresh window.
  const declined = (await databases.updateDocument(APPWRITE.DATABASE_ID, COLLECTION(), row.$id, {
    status: NEGOTIATION_STATUS.declined,
    respondedAt: nowIso,
  })) as unknown as NegotiationRow
  await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVE_REQUESTS, pending.requestId, { respondedAt: nowIso })
  const pendingOffer = withNegotiation(move.pendingOffer, declined, new Date(nowMs + CLIENT_CONFIRM_SECONDS * 1000).toISOString())
  if (pendingOffer) await databases.updateDocument(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, moveId, { pendingOffer })
  await notify(
    clientAuthId,
    'answer',
    'Smaller crew declined',
    'Your mover declined the smaller crew.',
    { moveId, handle: move.handle ?? null, negotiationId: row.$id },
    'crewNegotiation.declined',
    { handle: String(move.handle ?? '') },
  )
  return ok({ action: 'answer', decision: 'decline', negotiation: negotiationSummary(declined) })
}
