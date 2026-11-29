import { describe, expect, it } from 'vitest'

import { moverDetailsChanged, moverDetailsOf } from '../mover-details'
import type { MoverProfileDoc } from '../types'

// Plan pickltmobile/.agent/plans/migration/1 T2: the live profile subscription
// re-reads only when the row changes something the dashboard shows.
const row = {
  $id: 'mp_1',
  verificationStatus: 'pending_verification',
  isOnline: true,
  vehicleStatus: 'pending_review',
  currentVehicleId: 'veh_1',
  feeStanding: 'ok',
  languages: ['English'],
} as unknown as MoverProfileDoc

describe('moverDetailsChanged', () => {
  const current = moverDetailsOf(row)

  it('ignores the 15 s location write', () => {
    const located = { ...row, currentLatitude: 5.6, currentLongitude: -0.2 } as unknown as MoverProfileDoc
    expect(moverDetailsChanged(current, located)).toBe(false)
  })

  it.each([
    ['verificationStatus', 'verified'],
    ['vehicleStatus', 'verified'],
    ['feeStanding', 'restricted'],
    ['currentVehicleId', 'veh_2'],
    ['languages', ['English', 'German']],
  ])('sees a change of %s', (field, value) => {
    expect(moverDetailsChanged(current, { ...row, [field]: value } as unknown as MoverProfileDoc)).toBe(true)
  })
})
