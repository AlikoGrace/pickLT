'use client'

import { useEffect, useState } from 'react'

import { NO_CREDITS, toCreditsSnapshot, usableCreditCents, type ClientCreditsSnapshot } from '@/lib/client-credits'

/**
 * The signed-in client's credits (pickltmobile plan referrals/5 T4), read once
 * per page. A failed read, or nobody signed in, is "no credits": a price
 * preview never fails on them and the server prices the booking anyway.
 */
export function useClientCredits(): ClientCreditsSnapshot & { loaded: boolean } {
  const [state, setState] = useState<ClientCreditsSnapshot & { loaded: boolean }>({ ...NO_CREDITS, loaded: false })
  useEffect(() => {
    let alive = true
    fetch('/api/user/credits', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (alive) setState({ ...(body ? toCreditsSnapshot(body) : NO_CREDITS), loaded: true })
      })
      .catch(() => {
        if (alive) setState({ ...NO_CREDITS, loaded: true })
      })
    return () => {
      alive = false
    }
  }, [])
  return state
}

/** The discount a quote in `currency` should preview, in units of that currency; 0 when none. */
export function useCreditDiscount(currency: string | null | undefined): number {
  const { credits, isFirstMove } = useClientCredits()
  return usableCreditCents(credits, { currency, isFirstMove, nowMs: Date.now() }) / 100
}
