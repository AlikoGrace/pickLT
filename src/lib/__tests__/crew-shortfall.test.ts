import { describe, expect, it } from 'vitest'
import { crewShortfall } from '../crew-shortfall'

describe('crewShortfall (BACKLOG 27)', () => {
  it('a mover with driver + 1 against a price for driver + 2', () => {
    expect(crewShortfall(2, 3)).toEqual({ moverCrew: 2, pricedCrew: 3 })
  })
  it('nothing when the mover brings as many or more', () => {
    expect(crewShortfall(3, 3)).toBeNull()
    expect(crewShortfall(4, 2)).toBeNull()
  })
  it('nothing when either size is unknown', () => {
    expect(crewShortfall(undefined, 3)).toBeNull()
    expect(crewShortfall(NaN, 3)).toBeNull()
    expect(crewShortfall(0, 3)).toBeNull()
    expect(crewShortfall(2, null)).toBeNull()
  })
})
