/**
 * Offer state of an unassigned move, read from its `move_requests` rows.
 *
 * Since create-instant leaves a web instant move `booked` and unassigned until
 * the mover accepts (P6 pass 2026-11-29), `/api/moves/[id]/full` cannot rely
 * on `moverProfileId` alone: the mover shown an offer needs the move's details
 * for the popup, and the client's page has to know whether anyone still holds
 * an open offer.
 */

export interface OfferRequestRow {
  status?: string | null
  moverProfileId?: unknown
  $createdAt?: string
}

export interface OfferState {
  /** At least one request is still pending (chosen mover or a rebroadcast). */
  open: boolean
  /** Status of the newest request, or null when the move has none. */
  lastStatus: string | null
  /** Mover of the newest request (mover_profiles $id), or null. */
  lastMoverProfileId: string | null
}

const relId = (v: unknown): string | null => {
  if (typeof v === 'string') return v || null
  if (v && typeof v === 'object' && '$id' in v) {
    const id = (v as { $id?: unknown }).$id
    return typeof id === 'string' && id ? id : null
  }
  return null
}

/** Rows in any order; the newest one by `$createdAt` decides `last*`. */
export function offerStateOf(rows: readonly OfferRequestRow[]): OfferState {
  if (rows.length === 0) return { open: false, lastStatus: null, lastMoverProfileId: null }
  const newest = [...rows].sort((a, b) => (b.$createdAt ?? '').localeCompare(a.$createdAt ?? ''))[0]
  return {
    open: rows.some((r) => r.status === 'pending'),
    lastStatus: newest.status ?? null,
    lastMoverProfileId: relId(newest.moverProfileId),
  }
}

/** True when this mover holds (or held) a request for the move. */
export function isOfferedMover(rows: readonly OfferRequestRow[], moverProfileId: string | null): boolean {
  if (!moverProfileId) return false
  return rows.some((r) => relId(r.moverProfileId) === moverProfileId)
}

/**
 * The client should pick another mover: the move is still waiting for a mover
 * and nobody holds an open offer, because the last one was declined or ran out.
 */
export function shouldChooseAnotherMover(moveStatus: string | null | undefined, offer: OfferState | null | undefined): boolean {
  if (!offer || offer.open) return false
  if (moveStatus !== 'booked' && moveStatus !== 'pending') return false
  return offer.lastStatus === 'declined' || offer.lastStatus === 'expired'
}
