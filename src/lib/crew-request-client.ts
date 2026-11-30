/**
 * In-page signal to open the mover's crew request panel (plan crew/3): the
 * bell row of a `crew_request` notification calls `openCrewRequest`, the
 * panel host in `MoveRequestPopup` listens with `onCrewRequestOpen`.
 */
const EVENT = 'picklt:crew-request-open'

export function openCrewRequest(negotiationId: string): void {
  if (typeof window === 'undefined' || !negotiationId) return
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: negotiationId }))
}

/** Subscribe; returns the unsubscribe. */
export function onCrewRequestOpen(listener: (negotiationId: string) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (e: Event) => {
    const id = (e as CustomEvent<unknown>).detail
    if (typeof id === 'string' && id) listener(id)
  }
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}
