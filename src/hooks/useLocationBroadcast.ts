'use client'

import { useEffect, useRef, useCallback } from 'react'

interface UseLocationBroadcastOptions {
  /** Whether broadcasting is enabled (e.g. user is a mover and online) */
  enabled: boolean
  /** Minimum interval between location updates in ms (default: 30000 = 30s) */
  intervalMs?: number
  /** Optional active moveId to associate with the location update */
  moveId?: string
}

/**
 * Hook that watches the mover's GPS position and periodically sends it
 * to our API so clients can see nearby movers in real-time.
 *
 * Uses `navigator.geolocation.watchPosition` for continuous tracking.
 * Throttles API calls to avoid excessive writes.
 */
export function useLocationBroadcast({
  enabled,
  intervalMs = 30_000,
  moveId,
}: UseLocationBroadcastOptions) {
  const lastSent = useRef<number>(0)
  const watchId = useRef<number | null>(null)

  const sendLocation = useCallback(
    async (position: GeolocationPosition) => {
      const now = Date.now()
      // Throttle: skip if last update was sent less than intervalMs ago
      if (now - lastSent.current < intervalMs) return

      lastSent.current = now

      try {
        await fetch('/api/mover/update-location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            heading: position.coords.heading,
            speed: position.coords.speed,
            moveId: moveId || undefined,
          }),
        })
      } catch (err) {
        console.error('[LocationBroadcast] Failed to send location:', err)
      }
    },
    [intervalMs, moveId]
  )

  useEffect(() => {
    if (!enabled) return
    if (typeof navigator === 'undefined' || !navigator.geolocation) return

    // Last fix from the watch; dropped when the watch reports an error, so the
    // heartbeat never keeps a lost position alive.
    let lastFix: GeolocationPosition | null = null

    watchId.current = navigator.geolocation.watchPosition(
      (position) => {
        lastFix = position
        sendLocation(position)
      },
      (err) => {
        lastFix = null
        console.warn('[LocationBroadcast] Geolocation error:', err.message)
      },
      {
        enableHighAccuracy: true,
        maximumAge: 10_000,
        timeout: 15_000,
      }
    )

    // watchPosition only fires when the position changes, so a mover standing
    // still (a laptop, a parked van) stopped sending and went stale after the
    // 3-minute window: online on the dashboard, invisible to clients (P6 pass
    // 2026-11-29). No callback means no movement, so re-send the last fix as a
    // heartbeat, at least 15 s apart (sendLocation still throttles).
    const heartbeat = setInterval(() => {
      if (lastFix) sendLocation(lastFix)
    }, Math.max(intervalMs, 15_000))

    return () => {
      clearInterval(heartbeat)
      if (watchId.current !== null) {
        navigator.geolocation.clearWatch(watchId.current)
        watchId.current = null
      }
    }
  }, [enabled, sendLocation, intervalMs])
}
