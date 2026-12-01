/**
 * The words for a higher price the client has to confirm (plan pricing/8,
 * option B; device pass 2026-11-30): the reason the server computed (the
 * mover's drive, the crew, or both) and whether this is the mover the client
 * picked, so a crew rise is not explained as a longer drive and the picked
 * mover is not called "another mover". Pure.
 */
import { readPriceRiseReason, type PriceRiseReason } from '@/lib/pending-offer'

export interface ClientPriceRiseCopy {
  /** First sentence: who can take the move. */
  leadKey: string
  leadParams?: { name: string }
  /** Second sentence: why the price is higher. */
  reasonKey: string
  /** The mover's distance row: only when the drive is part of the reason. */
  showDistance: boolean
}

/** The client prompt's text for an offer (`parsePendingOffer` output, or the raw fields). */
export function clientPriceRiseCopy(offer: { moverName?: string; reason?: unknown; chosenMover?: unknown }): ClientPriceRiseCopy {
  // i18n-keys: web:priceConfirm.lead.named, web:priceConfirm.lead.chosen, web:priceConfirm.lead.other
  // i18n-keys: web:priceConfirm.reason.approach, web:priceConfirm.reason.crew, web:priceConfirm.reason.both
  const reason = readPriceRiseReason(offer.reason)
  const name = (offer.moverName ?? '').trim()
  const lead: Pick<ClientPriceRiseCopy, 'leadKey' | 'leadParams'> = name
    ? { leadKey: 'web:priceConfirm.lead.named', leadParams: { name } }
    : { leadKey: offer.chosenMover === true ? 'web:priceConfirm.lead.chosen' : 'web:priceConfirm.lead.other' }
  return { ...lead, reasonKey: `web:priceConfirm.reason.${reason}`, showDistance: reason !== 'crew' }
}

/** The mover's waiting text for why the client is asked. */
export function moverWaitingBodyKey(reason: unknown): string {
  // i18n-keys: web:mover.request.offer.waiting.body, web:mover.request.offer.waiting.crew.body, web:mover.request.offer.waiting.both.body
  const r: PriceRiseReason = readPriceRiseReason(reason)
  if (r === 'crew') return 'web:mover.request.offer.waiting.crew.body'
  if (r === 'both') return 'web:mover.request.offer.waiting.both.body'
  return 'web:mover.request.offer.waiting.body'
}
