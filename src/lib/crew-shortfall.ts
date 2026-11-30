/**
 * Extra helpers the chosen mover does not bring (BACKLOG 27, plan crew/2). The
 * price is billed for the mover's own crew: the client asked for some extra
 * helpers, the mover brings fewer, and the missing ones are not charged. The
 * engine records the asked-for count as `profile.extraHelpersRequested` only
 * when fewer are billed.
 *
 * Returns the counts when the mover brings fewer than asked, else null.
 */
export interface HelperShortfall {
  /** Extra helpers billed (the mover brings them). */
  billed: number
  /** Extra helpers the client asked for. */
  requested: number
  /** Asked for but not brought, and not charged. */
  missing: number
}

export function helperShortfall(
  profile: { extraHelpers?: unknown; extraHelpersRequested?: unknown } | null | undefined,
): HelperShortfall | null {
  const requested = profile?.extraHelpersRequested
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return null
  const billedRaw = profile?.extraHelpers
  const billed = typeof billedRaw === 'number' && Number.isFinite(billedRaw) ? Math.max(0, Math.floor(billedRaw)) : 0
  const asked = Math.floor(requested)
  return asked > billed ? { billed, requested: asked, missing: asked - billed } : null
}

/**
 * The i18n key and params of the client-facing line, or null. Keys:
 * booking:pricing.crewShortfall.partial (the mover brings some) and
 * booking:pricing.crewShortfall.none (the mover brings none).
 */
export function helperShortfallMessage(
  shortfall: HelperShortfall | null,
): { key: string; params: { count: number; billed: number; requested: number } } | null {
  if (!shortfall) return null
  if (shortfall.billed > 0) {
    return {
      key: 'booking:pricing.crewShortfall.partial',
      params: { count: shortfall.missing, billed: shortfall.billed, requested: shortfall.requested },
    }
  }
  return {
    key: 'booking:pricing.crewShortfall.none',
    params: { count: shortfall.requested, billed: 0, requested: shortfall.requested },
  }
}
