import { NextResponse } from 'next/server'

import { createAdminClient } from '@/lib/appwrite-server'
import { PLATFORM_TZ } from '@/lib/constants'
import { getTranslations } from '@/lib/i18n-server'
import { isErrorResponse, requireMoverProfile } from '@/lib/mover-auth'
import { loadWorkHoursConfig } from '@/lib/work-hours-server'
import { workSnapshotFromProfile, type WorkHoursPayload } from '@/lib/work-hours-view'

/**
 * GET /api/mover/work-hours (plan legal/9, phase B).
 *
 * The driver's own working-hours snapshot off `mover_profiles` and the
 * settings, for the dashboard card: `{ snapshot, config, tz }`. Read only;
 * the browser adds the running segment with its own clock, so the counter
 * moves without polling.
 */
export async function GET() {
  const { t } = await getTranslations()
  try {
    const auth = await requireMoverProfile()
    if (isErrorResponse(auth)) return auth
    const { databases } = createAdminClient()
    const config = await loadWorkHoursConfig(databases)
    const body: WorkHoursPayload = {
      snapshot: workSnapshotFromProfile(auth.moverProfile as unknown as Record<string, unknown>),
      config,
      tz: PLATFORM_TZ,
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('GET /api/mover/work-hours error:', err)
    return NextResponse.json({ error: t('errors:generic.internal') }, { status: 500 })
  }
}
