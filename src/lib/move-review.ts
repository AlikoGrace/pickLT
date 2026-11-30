/**
 * The client's review of a move, read with the browser's own session (plan
 * legal/11, phase D). Review rows are readable by the reviewer and the
 * reviewed mover only, so this answers for the assigned mover and nobody else.
 * A review an administrator hid is treated as absent.
 */
import { isReviewHidden } from '@/lib/report-rules'

const DATABASE_ID = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID || ''
// An id, not a secret; the fallback is the project's (same on Cloud and self-hosted).
const REVIEWS_COLLECTION = process.env.NEXT_PUBLIC_COLLECTION_REVIEWS || '69920b03000c5440c29e'

export interface MoveReview {
  id: string
  rating: number
  comment: string | null
}

/** Pure: the visible review among the rows, or null. */
export function visibleMoveReview(rows: readonly Record<string, unknown>[]): MoveReview | null {
  const row = rows.find((r) => !isReviewHidden(r))
  if (!row || typeof row.$id !== 'string') return null
  const rating = Number(row.rating)
  return {
    id: row.$id,
    rating: Number.isFinite(rating) ? rating : 0,
    comment: typeof row.comment === 'string' && row.comment.trim() ? row.comment.trim() : null,
  }
}

/** Never throws: no access or no review is `null`. */
export async function fetchMoveReview(moveId: string): Promise<MoveReview | null> {
  try {
    // Imported here so the pure helper above loads without the browser SDK.
    const [{ Query }, { databases }] = await Promise.all([import('appwrite'), import('@/lib/appwrite')])
    const res = await databases.listDocuments(DATABASE_ID, REVIEWS_COLLECTION, [Query.equal('moveId', moveId), Query.limit(5)])
    return visibleMoveReview(res.documents as unknown as Record<string, unknown>[])
  } catch {
    return null
  }
}
