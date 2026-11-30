import { describe, expect, it } from 'vitest'
import { helperShortfall, helperShortfallMessage } from '../crew-shortfall'

describe('helperShortfall (BACKLOG 27, plan crew/2)', () => {
  it('a mover bringing 1 of 3 asked-for extra helpers', () => {
    const s = helperShortfall({ extraHelpers: 1, extraHelpersRequested: 3 })
    expect(s).toEqual({ billed: 1, requested: 3, missing: 2 })
    expect(helperShortfallMessage(s)).toEqual({
      key: 'booking:pricing.crewShortfall.partial',
      params: { count: 2, billed: 1, requested: 3 },
    })
  })
  it('a mover bringing none', () => {
    expect(helperShortfallMessage(helperShortfall({ extraHelpers: 0, extraHelpersRequested: 2 }))).toEqual({
      key: 'booking:pricing.crewShortfall.none',
      params: { count: 2, billed: 0, requested: 2 },
    })
  })
  it('nothing when every asked-for helper is billed or none was asked', () => {
    expect(helperShortfall({ extraHelpers: 2 })).toBeNull()
    expect(helperShortfall({ extraHelpers: 0 })).toBeNull()
    expect(helperShortfall(null)).toBeNull()
    expect(helperShortfallMessage(null)).toBeNull()
  })
})
