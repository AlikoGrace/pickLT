/**
 * Select-mover crew hint (BACKLOG 27). The price a client sees is computed for
 * the crew the move needs (the tier's crew or what the items need, plus any
 * extra helpers the client asked for). A listed mover can bring fewer people:
 * the card then says so, so the client is not told "driver + 2 helpers" by the
 * price while the mover lists one helper.
 *
 * Returns the two crew sizes (driver included) when the mover's crew is known
 * and smaller than the priced crew, else null.
 */
export function crewShortfall(
  moverCrew: number | null | undefined,
  pricedCrew: number | null | undefined,
): { moverCrew: number; pricedCrew: number } | null {
  if (typeof moverCrew !== 'number' || !Number.isFinite(moverCrew) || moverCrew < 1) return null
  if (typeof pricedCrew !== 'number' || !Number.isFinite(pricedCrew)) return null
  const mover = Math.floor(moverCrew)
  const priced = Math.floor(pricedCrew)
  return mover < priced ? { moverCrew: mover, pricedCrew: priced } : null
}
