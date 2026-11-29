/**
 * Offers of an unassigned move, read from its `move_requests` rows.
 *
 * Since create-instant leaves a web instant move `booked` and unassigned until
 * the mover accepts (P6 pass 2026-11-29), `/api/moves/[id]/full` cannot rely
 * on `moverProfileId` alone: the mover shown an offer needs the move's details
 * for the popup.
 */

export interface OfferRequestRow {
  status?: string | null
  moverProfileId?: unknown
  $createdAt?: string
}

const relId = (v: unknown): string | null => {
  if (typeof v === 'string') return v || null
  if (v && typeof v === 'object' && '$id' in v) {
    const id = (v as { $id?: unknown }).$id
    return typeof id === 'string' && id ? id : null
  }
  return null
}

/** True when this mover holds (or held) a request for the move. */
export function isOfferedMover(rows: readonly OfferRequestRow[], moverProfileId: string | null): boolean {
  if (!moverProfileId) return false
  return rows.some((r) => relId(r.moverProfileId) === moverProfileId)
}
