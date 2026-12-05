import { NextResponse } from 'next/server'
import { Query } from 'node-appwrite'

import { createAdminClient, withRetry } from '@/lib/appwrite-server'
import { getSessionUserId } from '@/lib/auth-session'
import { creditIds } from '@/lib/client-credits-server'
import { getTranslations } from '@/lib/i18n-server'

/**
 * GET /api/user/credits
 *
 * The signed-in client's own credits (pickltmobile plan referrals/5 T4), newest
 * first, and whether their first move is still ahead (a friend's sign-up
 * credit is for the first move only). Only the fields the page shows leave the
 * server. A table that is not there yet reads as "no credits".
 */
export async function GET() {
  const { t } = await getTranslations()
  const userId = await getSessionUserId()
  if (!userId) {
    return NextResponse.json({ error: t('errors:auth.unauthorized'), fnCode: 'api.unauthorized' }, { status: 401 })
  }
  const ids = creditIds()
  try {
    const { databases } = createAdminClient()
    const [rows, done] = await Promise.all([
      withRetry(() =>
        databases.listDocuments(ids.databaseId, ids.credits, [
          Query.equal('userId', userId),
          Query.orderDesc('$createdAt'),
          Query.limit(50),
        ]),
      ),
      withRetry(() =>
        databases.listDocuments(ids.databaseId, ids.moves, [
          Query.equal('clientId', userId),
          Query.equal('status', 'completed'),
          Query.limit(1),
        ]),
      ),
    ])
    return NextResponse.json({
      credits: rows.documents.map((d) => ({
        $id: d.$id,
        $createdAt: d.$createdAt,
        amountCents: d.amountCents,
        remainingCents: d.remainingCents,
        currency: d.currency,
        source: d.source,
        status: d.status,
        expiresAt: d.expiresAt ?? null,
      })),
      isFirstMove: done.documents.length === 0,
    })
  } catch (err) {
    console.error('GET /api/user/credits error:', err)
    return NextResponse.json({ credits: [], isFirstMove: true })
  }
}
