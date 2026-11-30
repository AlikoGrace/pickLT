'use client'

import { useState, useEffect, useCallback } from 'react'
import {
  MapIcon,
  ListBulletIcon,
  MapPinIcon,
  ClockIcon,
  TruckIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
  CubeIcon,
  UsersIcon,
} from '@heroicons/react/24/outline'
import MoverMapboxMap from '@/components/MoverMapboxMap'
import { Badge } from '@/shared/Badge'
import Image from 'next/image'
import Link from 'next/link'
import { formatDayMonth, formatDistanceKm, formatDistanceM, formatDurationHm, formatMoneyRounded, formatSeconds } from '@/lib/format'
import { moveCurrency } from '@/lib/currency'
import { AVAILABLE_MOVES_POLL_SECONDS, NEARBY_MOVES_RADIUS_KM } from '@/lib/service-limits'
import { homeTypeAndMoveTypeBadge, moveTypeLabel } from '@/lib/move-subtitle'
import { useTranslation } from 'react-i18next'
import { arrivalWindowLabel, floorLevelLabel, vehicleTypeLabel } from '@/lib/enum-labels'
import { moverPayoutEur } from '@/lib/moverPayout'
import { crewLabel, offerCrewLines } from '@/components/mover/crewLabel'
import { shortCrewJob, shortCrewJobLine, type ShortCrewOfferWire } from '@/lib/short-crew-display'
import { movePhotoUrl } from '@/lib/move-photo-url'

interface NearbyMove {
  id: string
  handle: string
  moveType: string | null
  moveCategory: string
  status: string
  pickupLocation: string | null
  pickupStreetAddress: string | null
  pickupLatitude: number | null
  pickupLongitude: number | null
  pickupFloorLevel: string | null
  pickupElevator: boolean
  dropoffLocation: string | null
  dropoffStreetAddress: string | null
  dropoffLatitude: number | null
  dropoffLongitude: number | null
  dropoffFloorLevel: string | null
  dropoffElevator: boolean
  homeType: string | null
  totalItemCount: number
  /** The customer's gross — not shown to the driver here. */
  estimatedPrice: number | null
  /** The move's own currency (plan currency/0). */
  currency?: string | null
  finalPrice?: number | null
  priceBreakdown?: string | null
  /** Server-computed driver payout (net after the platform fee). */
  payout?: number | null
  additionalServices: string[]
  /** Total charged crew (driver + helpers). */
  crewSize: string | number | null
  extraHelpers?: number | null
  /** The signed-in mover's own crew, driver included: `payout` is for it (BACKLOG 27). */
  moverCrewSize?: number | null
  /** A smaller crew's job (plan crew/3); `payout` is then the short-crew pay. */
  shortCrewOffer?: ShortCrewOfferWire | null
  vehicleType: string | null
  moveDate: string | null
  arrivalWindow: string | null
  routeDistanceMeters: number | null
  routeDurationSeconds: number | null
  coverPhotoId: string | null
  galleryPhotoIds: string[]
  packingServiceLevel: string | null
  /** Packing materials the client asked the mover to bring (BACKLOG 24). */
  packingMaterials?: string[]
  paymentMethod: string | null
  createdAt: string
  distanceFromMover: number
}

const AvailableMovesPage = () => {
  const { t } = useTranslation()

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return t('common:value.notSelected.empty')
    try {
      return formatDayMonth(dateStr)
    } catch {
      return dateStr
    }
  }
  const [viewMode, setViewMode] = useState<'map' | 'list'>('map')
  const [selectedMove, setSelectedMove] = useState<NearbyMove | null>(null)
  const [moves, setMoves] = useState<NearbyMove[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [moverCoords, setMoverCoords] = useState<{ latitude: number; longitude: number; heading?: number } | null>(null)
  const [hasBrowserGeo, setHasBrowserGeo] = useState(false)
  const [profileCoordsLoaded, setProfileCoordsLoaded] = useState(false)

  // What the driver earns (plan 7): the API computes it; fall back to the
  // same arithmetic client-side if an older response lacks the field.
  const earnings = (m: NearbyMove): number =>
    typeof m.payout === 'number' && Number.isFinite(m.payout) ? m.payout : moverPayoutEur(m)
  // The crew the mover must bring and the client's extra helpers (BACKLOG 27);
  // without a quote, the charged crew as before.
  // A smaller crew's job (plan crew/3) says so instead of asking for the
  // minimum crew; its payout already carries the workload premium.
  const crewText = (m: NearbyMove): string => {
    const short = shortCrewJob(m, m.moverCrewSize)
    if (short) return shortCrewJobLine(t, short, moveCurrency(m))
    const lines = offerCrewLines(t, m)
    return lines.length > 0 ? lines.join('. ') : (crewLabel(t, m) ?? '-')
  }
  const earnsAtCrew = (m: NearbyMove): string | null =>
    typeof m.moverCrewSize === 'number' && (shortCrewJob(m, m.moverCrewSize) !== null || offerCrewLines(t, m).length > 0)
      ? t('booking:pricing.moverCrew.netAtYourCrew', {
          amount: formatMoneyRounded(earnings(m), { currency: moveCurrency(m) }),
          crew: m.moverCrewSize,
        })
      : null

  // 1. Fetch the mover's stored profile coordinates as an immediate fallback
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/mover/dashboard')
        if (!res.ok) return
        const data = await res.json()
        const profile = data.moverProfile
        if (
          !cancelled &&
          profile?.currentLatitude &&
          profile?.currentLongitude
        ) {
          setMoverCoords((prev) =>
            prev ? prev : { latitude: profile.currentLatitude, longitude: profile.currentLongitude }
          )
        }
      } catch {
        // Silently fail — browser geo may still succeed
      } finally {
        if (!cancelled) setProfileCoordsLoaded(true)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // 2. Also try browser geolocation for fresher position
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setMoverCoords({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        })
        setHasBrowserGeo(true)
      },
      () => {
        // Browser geo failed — we'll rely on profile coords
      },
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 10_000 }
    )

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setMoverCoords({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          // null when stationary / unavailable.
          heading: pos.coords.heading ?? undefined,
        })
        setHasBrowserGeo(true)
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 15_000 }
    )
    return () => navigator.geolocation.clearWatch(watchId)
  }, [])

  const fetchMoves = useCallback(async () => {
    try {
      setIsLoading(true)
      setError(null)
      // Pass coords if we have them; the API will fall back to profile coords if missing
      const params = moverCoords
        ? `?lat=${moverCoords.latitude}&lng=${moverCoords.longitude}`
        : ''
      const res = await fetch(`/api/mover/nearby-moves${params}`)
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || t('errors:moves.fetchFailed'))
      }
      const data = await res.json()
      setMoves(data.moves || [])
    } catch (err) {
      console.error('Failed to fetch nearby moves:', err)
      setError(err instanceof Error ? err.message : t('errors:moves.loadFailed'))
    } finally {
      setIsLoading(false)
    }
  }, [moverCoords, t])

  // Fetch once profile coords are loaded or browser geo arrives, then poll every 30s
  useEffect(() => {
    if (!profileCoordsLoaded && !hasBrowserGeo) return
    fetchMoves()
    const interval = setInterval(fetchMoves, AVAILABLE_MOVES_POLL_SECONDS * 1000)
    return () => clearInterval(interval)
  }, [fetchMoves, profileCoordsLoaded, hasBrowserGeo])

  const mapMarkers = moves
    .filter((m) => m.pickupLatitude != null && m.pickupLongitude != null)
    .map((m) => ({
      id: m.id,
      lat: m.pickupLatitude!,
      lng: m.pickupLongitude!,
      price: earnings(m),
      currency: moveCurrency(m),
      isSelected: selectedMove?.id === m.id,
    }))

  const pickupDisplay = (m: NearbyMove) =>
    m.pickupStreetAddress || m.pickupLocation || t('booking:field.pickup.label')
  const dropoffDisplay = (m: NearbyMove) =>
    m.dropoffStreetAddress || m.dropoffLocation || t('booking:field.dropoff.label')

  // Loading state
  if (isLoading && moves.length === 0) {
    return (
      <div className="h-screen flex flex-col items-center justify-center">
        <ArrowPathIcon className="w-8 h-8 text-primary-500 animate-spin mb-4" />
        <p className="text-neutral-600 dark:text-neutral-400 font-medium">
          {t('web:mover.availableMoves.loading.label')}
        </p>
      </div>
    )
  }

  // Error state
  if (error && moves.length === 0) {
    return (
      <div className="h-screen flex flex-col items-center justify-center p-6">
        <ExclamationTriangleIcon className="w-12 h-12 text-amber-500 mb-4" />
        <p className="text-neutral-900 dark:text-neutral-100 font-semibold mb-2">
          {t('web:mover.availableMoves.error.title')}
        </p>
        <p className="text-neutral-500 dark:text-neutral-400 text-sm text-center mb-4">
          {error}
        </p>
        <button
          onClick={fetchMoves}
          className="px-4 py-2 bg-primary-600 text-white rounded-full text-sm font-medium hover:bg-primary-700 transition-colors"
        >
          {t('common:action.tryAgain.cta')}
        </button>
      </div>
    )
  }

  return (
    <div className="h-screen flex flex-col">
      {/* Header */}
      <div className="p-4 bg-white dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-700">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-neutral-900 dark:text-neutral-100">
              {t('web:moverNav.availableMoves.label')}
            </h1>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {t('moves:available.withinRadiusCount', {
                count: moves.length,
                radius: formatDistanceKm(NEARBY_MOVES_RADIUS_KM, { maximumFractionDigits: 0 }),
              })}
              {isLoading && (
                <ArrowPathIcon className="w-3 h-3 inline ml-1 animate-spin" />
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchMoves}
              disabled={isLoading}
              className="p-2 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-500 hover:text-neutral-900 dark:hover:text-white transition-colors disabled:opacity-50"
              title={t('common:action.refresh.a11y')}
            >
              <ArrowPathIcon
                className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`}
              />
            </button>
            <div className="flex items-center bg-neutral-100 dark:bg-neutral-800 rounded-full p-1">
              <button
                onClick={() => setViewMode('map')}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                  viewMode === 'map'
                    ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-500 dark:text-neutral-400'
                }`}
              >
                <MapIcon className="w-4 h-4" />
                {t('common:view.map.label')}
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                  viewMode === 'list'
                    ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-500 dark:text-neutral-400'
                }`}
              >
                <ListBulletIcon className="w-4 h-4" />
                {t('common:view.list.label')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Empty state */}
      {moves.length === 0 && !isLoading && (
        <div className="flex-1 flex flex-col items-center justify-center p-6">
          <TruckIcon className="w-16 h-16 text-neutral-300 dark:text-neutral-600 mb-4" />
          <p className="text-neutral-900 dark:text-neutral-100 font-semibold mb-1">
            {t('web:mover.availableMoves.empty.title')}
          </p>
          <p className="text-neutral-500 dark:text-neutral-400 text-sm text-center">
            {t('web:mover.availableMoves.empty.subtitle', {
              radius: formatDistanceKm(NEARBY_MOVES_RADIUS_KM, { maximumFractionDigits: 0 }),
              interval: formatSeconds(AVAILABLE_MOVES_POLL_SECONDS, { unitDisplay: 'long' }),
            })}
          </p>
        </div>
      )}

      {/* Content */}
      {moves.length > 0 && (
        <div className="flex-1 relative overflow-hidden">
          {viewMode === 'map' ? (
            <div className="h-full relative">
              <MoverMapboxMap
                markers={mapMarkers}
                selectedMarkerId={selectedMove?.id}
                onMarkerClick={(id) => {
                  const move = moves.find((m) => m.id === id)
                  setSelectedMove((prev) =>
                    prev?.id === id ? null : move || null
                  )
                }}
                defaultCenter={
                  moverCoords
                    ? { lat: moverCoords.latitude, lng: moverCoords.longitude }
                    : { lat: 52.52, lng: 13.405 }
                }
                defaultZoom={12}
                moverCoordinates={moverCoords || undefined}
              />

              {/* Floating MoveCard tooltip when a marker is tapped */}
              {selectedMove && (
                <div className="absolute bottom-4 left-4 right-4 z-40 max-w-md mx-auto">
                  <Link
                    href={`/job-details/${selectedMove.handle}`}
                    className="block bg-white dark:bg-neutral-800 rounded-2xl shadow-xl overflow-hidden border border-neutral-200 dark:border-neutral-700 hover:shadow-2xl transition-shadow"
                  >
                    {/* Photo strip */}
                    <div className="relative h-32 bg-neutral-100 dark:bg-neutral-700 flex items-center justify-center">
                      {movePhotoUrl(selectedMove.coverPhotoId, selectedMove.handle) ? (
                        <Image
                          src={movePhotoUrl(selectedMove.coverPhotoId, selectedMove.handle) ?? ''}
                          alt={t('booking:photos.item.a11y')}
                          fill
                          className="object-cover"
                          unoptimized
                        />
                      ) : (
                        <TruckIcon className="h-12 w-12 text-neutral-400" />
                      )}
                      <Badge color="yellow" className="absolute top-2 left-2 text-xs">
                        {moveTypeLabel(t, selectedMove.moveType)}
                      </Badge>
                      <span className="absolute top-2 right-2 bg-black/60 text-white text-xs px-2 py-0.5 rounded-full">
                        {t('track:eta.distanceAway.label', { distance: formatDistanceKm(selectedMove.distanceFromMover) })}
                      </span>
                    </div>
                    {/* Content */}
                    <div className="p-4">
                      <div className="flex items-start justify-between mb-2">
                        <div className="min-w-0 flex-1">
                          <h3 className="font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                            {pickupDisplay(selectedMove).split(',')[0]} &rarr;{' '}
                            {dropoffDisplay(selectedMove).split(',')[0]}
                          </h3>
                          <p className="text-sm text-neutral-500 dark:text-neutral-400">
                            {formatDate(selectedMove.moveDate)} &middot;{' '}
                            {arrivalWindowLabel(t, selectedMove.arrivalWindow)}
                          </p>
                        </div>
                        <span className="text-xl font-bold text-neutral-900 dark:text-neutral-100 ml-3 shrink-0">
                          {formatMoneyRounded(earnings(selectedMove), { currency: moveCurrency(selectedMove) })}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <span className="text-xs px-2 py-0.5 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full">
                          {t('moves:itemCount', { count: selectedMove.totalItemCount })}
                        </span>
                        <span className="text-xs px-2 py-0.5 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full">
                          {crewText(selectedMove)}
                        </span>
                        {earnsAtCrew(selectedMove) && (
                          <span className="text-xs px-2 py-0.5 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 rounded-full">
                            {earnsAtCrew(selectedMove)}
                          </span>
                        )}
                        {selectedMove.vehicleType && (
                          <span className="text-xs px-2 py-0.5 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full">
                            {vehicleTypeLabel(t, selectedMove.vehicleType)}
                          </span>
                        )}
                        {selectedMove.pickupElevator && (
                          <span className="text-xs px-2 py-0.5 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 rounded-full">
                            {t('moves:detail.elevator.label')}
                          </span>
                        )}
                        {(selectedMove.packingMaterials?.length ?? 0) > 0 && (
                          <span className="text-xs px-2 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 rounded-full">
                            {t('booking:packingMaterials.label')}
                          </span>
                        )}
                      </div>
                      <p className="mt-2 text-xs text-primary-600 dark:text-primary-400 font-medium">
                        {t('web:mover.tapForDetails.helper')} &rarr;
                      </p>
                    </div>
                  </Link>
                </div>
              )}
            </div>
          ) : (
            /* List View */
            <div className="h-full overflow-y-auto p-4 pb-24 lg:pb-4 space-y-4">
              {moves.map((move) => (
                <Link
                  key={move.id}
                  href={`/job-details/${move.handle}`}
                  className="block bg-white dark:bg-neutral-800 rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow"
                >
                  {/* Card Header */}
                  <div className="relative h-32 bg-neutral-100 dark:bg-neutral-700 flex items-center justify-center overflow-hidden">
                    {movePhotoUrl(move.coverPhotoId, move.handle) ? (
                      <Image
                        src={movePhotoUrl(move.coverPhotoId, move.handle) ?? ''}
                        alt={t('booking:photos.item.a11y')}
                        fill
                        className="object-cover"
                        unoptimized
                      />
                    ) : (
                      <TruckIcon className="h-16 w-16 text-neutral-400" />
                    )}
                    <Badge color="yellow" className="absolute top-3 left-3 z-10">
                      {homeTypeAndMoveTypeBadge(t, move.homeType, move.moveType)}
                    </Badge>
                    <span className="absolute top-3 right-3 bg-black/60 text-white text-xs px-2 py-0.5 rounded-full z-10">
                      {t('track:eta.distanceAway.label', { distance: formatDistanceKm(move.distanceFromMover) })}
                    </span>
                  </div>

                  <div className="p-4">
                    {/* Header row */}
                    <div className="flex items-start justify-between mb-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-1">
                          {formatDate(move.moveDate)} &middot;{' '}
                          {arrivalWindowLabel(t, move.arrivalWindow)}
                        </p>
                        <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                          {pickupDisplay(move).split(',')[0]} &rarr;{' '}
                          {dropoffDisplay(move).split(',')[0]}
                        </h3>
                      </div>
                      <p className="text-2xl font-bold text-neutral-900 dark:text-neutral-100 ml-3 shrink-0">
                        {formatMoneyRounded(earnings(move), { currency: moveCurrency(move) })}
                      </p>
                    </div>

                    {/* Route details */}
                    <div className="space-y-2 mb-4">
                      <div className="flex items-start gap-2">
                        <div className="w-2.5 h-2.5 rounded-full bg-green-500 mt-1.5 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100 truncate">
                            {pickupDisplay(move)}
                          </p>
                          {move.pickupFloorLevel && (
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              {move.pickupElevator
                                ? t('track:address.floorWithElevator.label', { floor: floorLevelLabel(t, move.pickupFloorLevel) })
                                : t('track:address.floor.label', { floor: floorLevelLabel(t, move.pickupFloorLevel) })}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="w-px h-3 bg-neutral-300 dark:bg-neutral-600 ml-1" />
                      <div className="flex items-start gap-2">
                        <div className="w-2.5 h-2.5 rounded-full bg-red-500 mt-1.5 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100 truncate">
                            {dropoffDisplay(move)}
                          </p>
                          {move.dropoffFloorLevel && (
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              {move.dropoffElevator
                                ? t('track:address.floorWithElevator.label', { floor: floorLevelLabel(t, move.dropoffFloorLevel) })
                                : t('track:address.floor.label', { floor: floorLevelLabel(t, move.dropoffFloorLevel) })}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Info pills */}
                    <div className="flex flex-wrap gap-2 mb-3">
                      <span className="text-xs px-2.5 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full flex items-center gap-1">
                        <CubeIcon className="w-3 h-3" />
                        {t('moves:itemCount', { count: move.totalItemCount })}
                      </span>
                      <span className="text-xs px-2.5 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full flex items-center gap-1">
                        <UsersIcon className="w-3 h-3" />
                        {crewText(move)}
                      </span>
                      {earnsAtCrew(move) && (
                        <span className="text-xs px-2.5 py-1 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 rounded-full">
                          {earnsAtCrew(move)}
                        </span>
                      )}
                      {move.vehicleType && (
                        <span className="text-xs px-2.5 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full flex items-center gap-1">
                          <TruckIcon className="w-3 h-3" />
                          {vehicleTypeLabel(t, move.vehicleType)}
                        </span>
                      )}
                      {move.pickupElevator && (
                        <span className="text-xs px-2.5 py-1 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 rounded-full">
                          {t('moves:detail.elevator.label')}
                        </span>
                      )}
                      {move.additionalServices.length > 0 && (
                        <span className="text-xs px-2.5 py-1 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 rounded-full">
                          {t('web:mover.additionalServicesCount', { count: move.additionalServices.length })}
                        </span>
                      )}
                      {(move.packingMaterials?.length ?? 0) > 0 && (
                        <span className="text-xs px-2.5 py-1 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 rounded-full">
                          {t('booking:packingMaterials.label')}
                        </span>
                      )}
                    </div>

                    {/* Footer */}
                    <div className="flex items-center justify-between pt-3 border-t border-neutral-100 dark:border-neutral-700">
                      <div className="flex items-center gap-4 text-sm text-neutral-500 dark:text-neutral-400">
                        {move.routeDistanceMeters != null && (
                          <span className="flex items-center gap-1">
                            <MapPinIcon className="w-4 h-4" />
                            {move.routeDistanceMeters >= 1000
                              ? formatDistanceKm(move.routeDistanceMeters / 1000)
                              : formatDistanceM(move.routeDistanceMeters)}
                          </span>
                        )}
                        {move.routeDurationSeconds != null && (
                          <span className="flex items-center gap-1">
                            <ClockIcon className="w-4 h-4" />
                            {formatDurationHm(move.routeDurationSeconds)}
                          </span>
                        )}
                      </div>
                      <span className="text-sm font-medium text-primary-600 dark:text-primary-400">
                        {t('web:mover.viewDetails.cta')} &rarr;
                      </span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default AvailableMovesPage
