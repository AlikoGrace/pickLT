/**
 * An offer that waits for the client (plan `.agent/plans/pricing/8.approach-distance.md`,
 * option B).
 *
 * Every instant offer carries the price for the mover it is sent to. When a
 * mover accepts an offer that costs the client more than the price the client
 * agreed to, the move is not assigned yet: the client is asked first, and the
 * mover is told at once if the client declines or does not answer in time.
 *
 * Import-free and pure. Byte-identical in every function that carries it
 * (`SHARED_FILES` in scripts/check-function-mirrors.sh); the apps mirror the
 * reader in `lib/pending-offer.ts`.
 */

/** How long the client has to answer a higher price. */
export const CLIENT_CONFIRM_SECONDS = 180;
/** The request status while the client is being asked. */
export const AWAITING_CLIENT = 'awaiting_client';
/**
 * The request status when the client did not confirm the price in time (no
 * answer, or an answer after the time ran out). Unlike `expired` (an offer
 * nobody answered, which stays open to that mover), this mover is not offered
 * the move again: plan pricing/8 sends it "to the others" (P6 pass 2026-11-29).
 */
export const CLIENT_NO_ANSWER = 'unconfirmed';

/**
 * Mark a lapsed price prompt `unconfirmed`, or `expired` where the schema has
 * no `unconfirmed` yet (scripts/widen-request-status.ts). `update` writes the
 * request row's columns.
 */
export async function markUnconfirmed(update, respondedAt) {
  try {
    await update({ status: CLIENT_NO_ANSWER, respondedAt });
  } catch {
    await update({ status: 'expired', respondedAt });
  }
}

function cents(eur) {
  const n = Number(eur);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/**
 * Whether the client must confirm before this offer can be accepted: only when
 * it costs more than what they agreed to. The same price or a lower one goes
 * through, and the client pays the lower amount.
 */
export function offerNeedsClientConfirmation(agreedTotal, offerTotal) {
  return cents(offerTotal) > cents(agreedTotal);
}

/** The JSON kept in `moves.pendingOffer` while the client is being asked. */
export function buildPendingOffer({ requestId, moverProfileId, moverName, total, previousTotal, approachM, nowMs, extraHelpers, extraHelpersRequested }) {
  return JSON.stringify({
    requestId,
    moverProfileId,
    moverName: typeof moverName === 'string' ? moverName.slice(0, 80) : '',
    total: cents(total) / 100,
    previousTotal: cents(previousTotal) / 100,
    approachM: Math.max(0, Math.round(Number(approachM) || 0)),
    expiresAt: new Date(nowMs + CLIENT_CONFIRM_SECONDS * 1000).toISOString(),
    // Extra helpers this mover brings (billed) and, when fewer, the number the
    // client asked for (BACKLOG 27, plan crew/2), so the prompt can say so.
    ...helperFields(extraHelpers, extraHelpersRequested),
  });
}

function helperFields(billed, requested) {
  const b = typeof billed === 'number' && Number.isFinite(billed) ? Math.max(0, Math.floor(billed)) : null;
  const r = typeof requested === 'number' && Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : null;
  if (b === null) return {};
  return r !== null && r > b ? { extraHelpers: b, extraHelpersRequested: r } : { extraHelpers: b };
}

/** Tolerant reader: a string from the wire or an object; anything unusable is `null`. */
export function parsePendingOffer(raw) {
  let v = raw;
  if (typeof v === 'string') {
    if (!v.trim()) return null;
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (typeof v.requestId !== 'string' || !v.requestId) return null;
  if (typeof v.total !== 'number' || !Number.isFinite(v.total)) return null;
  const expiresMs = Date.parse(v.expiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  return {
    requestId: v.requestId,
    moverProfileId: typeof v.moverProfileId === 'string' ? v.moverProfileId : '',
    moverName: typeof v.moverName === 'string' ? v.moverName : '',
    total: v.total,
    previousTotal: typeof v.previousTotal === 'number' && Number.isFinite(v.previousTotal) ? v.previousTotal : 0,
    approachM: typeof v.approachM === 'number' && Number.isFinite(v.approachM) ? v.approachM : 0,
    expiresAt: new Date(expiresMs).toISOString(),
    ...helperFields(v.extraHelpers, v.extraHelpersRequested),
    ...negotiationField(v.negotiation),
  };
}

/**
 * The crew negotiation on a price prompt (plan crew/3), as the apps read it
 * from `moves.pendingOffer.negotiation`: `{ id, status, round, requestedCrew,
 * requestedTotal, counterCrew?, counterTotal?, expiresAt }`. Dropped when
 * malformed.
 */
function negotiationField(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.status !== 'string') return {};
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const n = {
    id: raw.id,
    status: raw.status,
    round: num(raw.round) ?? 1,
    requestedCrew: num(raw.requestedCrew),
    requestedTotal: num(raw.requestedTotal),
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
  };
  if (num(raw.counterCrew) !== null) n.counterCrew = num(raw.counterCrew);
  if (num(raw.counterTotal) !== null) n.counterTotal = num(raw.counterTotal);
  return { negotiation: n };
}

/**
 * The prompt JSON with a negotiation state laid on it and the prompt's
 * deadline moved to `expiresAt` (plan crew/3): the client keeps the higher
 * price on offer while a negotiation step is open, and gets a fresh window to
 * answer it when the negotiation ends without agreement.
 */
export function withNegotiation(pendingOfferRaw, negotiation, expiresAtIso) {
  const p = parsePendingOffer(pendingOfferRaw);
  if (!p) return null;
  return JSON.stringify({ ...p, expiresAt: expiresAtIso || p.expiresAt, negotiation });
}

export function pendingOfferExpired(offer, nowMs) {
  return !offer || Date.parse(offer.expiresAt) <= nowMs;
}

/**
 * Whether a write failed only because a column of this feature does not exist
 * yet (the schema script has not been applied). Callers retry without the new
 * columns, so a function deployed ahead of the schema keeps working as before.
 */
export function isUnknownAttributeError(e) {
  const msg = String((e && e.message) || '');
  return /unknown attribute|invalid document structure|attribute not found|unknown column/i.test(msg);
}
