import { getTranslations } from '@/lib/i18n-server'
import { moveCurrency } from '@/lib/currency'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/appwrite-server'
import { APPWRITE } from '@/lib/constants'
import { Query } from 'node-appwrite'
import { getSessionUserId } from '@/lib/auth-session'
import { loadPricingConfig } from '@/lib/pricing-server'
import { moverPayoutEur } from '@/lib/moverPayout'

/** As many as the mover app's history loads (`useMoverMoves`). */
const HISTORY_LIMIT = 100

/**
 * GET /api/mover/my-moves: the signed-in mover's moves, newest first (BACKLOG
 * 14, web twin of the mover app's My moves). Only this mover's own rows, and
 * only what the list shows: no client contact details.
 */
export async function GET() {
  const { t } = await getTranslations()
  try {
    const userId = await getSessionUserId()
    if (!userId) {
      return NextResponse.json({ error: t('errors:auth.unauthorized') }, { status: 401 })
    }
    const { databases } = createAdminClient()
    const profiles = await databases.listDocuments(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVER_PROFILES, [
      Query.equal('userId', userId),
      Query.limit(1),
    ])
    const profile = profiles.documents[0]
    if (!profile) {
      return NextResponse.json({ error: t('errors:mover.profileNotFound') }, { status: 404 })
    }
    const res = await databases.listDocuments(APPWRITE.DATABASE_ID, APPWRITE.COLLECTIONS.MOVES, [
      Query.equal('moverProfileId', profile.$id),
      Query.orderDesc('$createdAt'),
      Query.limit(HISTORY_LIMIT),
    ])
    // Rates for rows booked before the pricing engine (no stored breakdown).
    const pricingConfig = res.documents.some((m) => !m.priceBreakdown) ? await loadPricingConfig(databases) : null
    const moves = res.documents.map((doc) => ({
      $id: doc.$id,
      $createdAt: doc.$createdAt,
      handle: doc.handle || null,
      status: doc.status,
      moveCategory: doc.moveCategory || null,
      moveDate: doc.moveDate || null,
      pickupLocation: doc.pickupLocation || '',
      dropoffLocation: doc.dropoffLocation || '',
      totalItems: doc.totalItemCount || 0,
      currency: moveCurrency(doc as { currency?: unknown }),
      // What the driver earns: net after the platform fee (plan pricing/7).
      payout: moverPayoutEur(
        {
          estimatedPrice: doc.estimatedPrice as number | null,
          finalPrice: doc.finalPrice as number | null,
          priceBreakdown: doc.priceBreakdown as string | null,
        },
        pricingConfig,
      ),
    }))
    return NextResponse.json({ moves })
  } catch (err) {
    console.error('GET /api/mover/my-moves error:', err)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
