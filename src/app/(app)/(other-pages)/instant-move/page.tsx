'use client'

import { crewLabel } from '@/components/mover/crewLabel'
import MapboxMap, { RouteInfo } from '@/components/MapboxMap'
import MapLocationPicker, { PickedLocation } from '@/components/MapLocationPicker'
import { useMoveSearch, Coordinates } from '@/context/moveSearch'
import { useMoverLocationPolling } from '@/hooks/useMoverLocationPolling'
import { client } from '@/lib/appwrite'
import type { RealtimeResponseEvent, Models } from 'appwrite'
import ButtonPrimary from '@/shared/ButtonPrimary'
import ButtonSecondary from '@/shared/ButtonSecondary'
import Logo from '@/shared/Logo'
import Avatar from '@/shared/Avatar'
import {
  Call02Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  DeliveryTruck01Icon,
  Message01Icon,
  StarIcon,
  UserMultiple02Icon,
} from '@hugeicons/core-free-icons'
import { ChevronDownIcon } from '@heroicons/react/24/outline'
import { HugeiconsIcon } from '@hugeicons/react'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { getMapboxDirections } from '@/utils/mapbox-directions'
import { formatDistanceKm, formatMoney } from '@/lib/format'
import PriceBreakdown from '@/components/PriceBreakdown'
import PendingOfferPrompt from '@/components/PendingOfferPrompt'
import { moveCurrency } from '@/lib/currency'
import { parsePendingOffer } from '@/lib/pending-offer'
import CallInAppButton from '@/components/calls/CallInAppButton'
import MoveChatButton from '@/components/chat/MoveChatButton'
import { isPhoneFallbackOpen } from '@/lib/call-state'
import { parseBreakdown } from '@/lib/pricingEngine'
import { useTranslation } from 'react-i18next'
import { claimMoveCancellation, markMoveCancellationExplained } from '@/lib/cancellation-alerts'
import { shouldChooseAnotherMover, type OfferState } from '@/lib/move-offer'

// ─── Types ──────────────────────────────────────────────
interface MoverInfo {
  id: string
  name: string
  phone: string | null
  profilePhoto: string | null
  rating: number
  totalMoves: number
  vehicleType: string
  vehicleBrand: string
  vehicleModel: string
  vehicleName: string
  vehiclePlate: string
  crewSize: number
  maxWeight: number
  yearsExperience: number
  languages: string[]
  isVerified: boolean
  currentLatitude: number | null
  currentLongitude: number | null
}

interface MoveData {
  $id: string
  handle: string | null
  status: string
  pickupLocation: string | null
  pickupLatitude: number | null
  pickupLongitude: number | null
  dropoffLocation: string | null
  dropoffLatitude: number | null
  dropoffLongitude: number | null
  estimatedPrice: number | null
  /** The move's own currency (plan currency/0); absent on older rows. */
  currency?: string | null
  paymentMethod?: string | null
  finalPrice: number | null
  totalItemCount: number | null
  coverPhotoId: string | null
  galleryPhotoIds: string[]
  routeDistanceMeters: number | null
  routeDurationSeconds: number | null
  moverProfileId: string | null
  /** `moves.priceBreakdown` — the v3 estimate the server stored on create. */
  priceBreakdown?: string | null
  /** A mover's higher price waiting for the client's answer (plan pricing/8); JSON. */
  pendingOffer?: unknown
  /** Straight-line metres from the mover to the pickup the price includes. */
  approachM?: number | null
}

type MovePhase =
  | 'mover_arriving'
  | 'mover_arrived'
  | 'loading'
  | 'in_transit'
  | 'arrived_destination'
  | 'unloading'
  | 'awaiting_payment'
  | 'completed'

// ─── Helpers ────────────────────────────────────────────
const formatDistance = (meters: number): string => {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`
  return `${Math.round(meters)} m`
}

const formatDuration = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.ceil((seconds % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}min`
  return `${minutes} min`
}

const InstantMovePage = () => {
  const { t } = useTranslation()
  const router = useRouter()
  const { reset } = useMoveSearch()

  // ─── State: move & mover data from DB ─────────────────
  const [moveData, setMoveData] = useState<MoveData | null>(null)
  const [mover, setMover] = useState<MoverInfo | null>(null)
  const [isLoadingData, setIsLoadingData] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const moveIdRef = useRef<string | null>(null)
  // Requests that reached the client as a price prompt (plan pricing/8). They
  // come from a mover other than the chosen one, so their closing is not the
  // chosen mover turning the move down.
  const promptRequestIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const prompt = parsePendingOffer(moveData?.pendingOffer)
    if (prompt) promptRequestIdsRef.current.add(prompt.requestId)
  }, [moveData?.pendingOffer])

  /** Reload the move and its mover after the client answered a price prompt. */
  const refreshMove = useCallback(() => {
    const id = moveIdRef.current
    if (!id) return
    fetch(`/api/moves/${id}/full`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.move) setMoveData(data.move as MoveData)
        if (data?.mover) setMover(data.mover as MoverInfo)
      })
      .catch(() => {})
  }, [])

  // ─── Fetch move + mover from database on mount ───────
  useEffect(() => {
    const activeMoveId = sessionStorage.getItem('activeMoveId')
    if (!activeMoveId) {
      router.push('/instant-move/select-mover')
      return
    }
    moveIdRef.current = activeMoveId

    const fetchMoveData = async () => {
      try {
        const res = await fetch(`/api/moves/${activeMoveId}/full`)
        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          throw new Error(err.error || t('errors:move.loadFailed'))
        }
        const data = await res.json()
        // The offer ended while this page was closed (declined or ran out):
        // same as the live event below, pick another mover.
        const offer = data.offer as OfferState | null
        if (shouldChooseAnotherMover(data.move?.status, offer)) {
          if (offer?.lastMoverProfileId) {
            const existing = JSON.parse(sessionStorage.getItem('declinedMoverIds') || '[]') as string[]
            if (!existing.includes(offer.lastMoverProfileId)) {
              existing.push(offer.lastMoverProfileId)
              sessionStorage.setItem('declinedMoverIds', JSON.stringify(existing))
            }
          }
          sessionStorage.removeItem('activeMoveId')
          sessionStorage.removeItem('activeMoveRequestId')
          router.push('/instant-move/select-mover')
          return
        }
        setMoveData(data.move as MoveData)
        setMover((data.mover as MoverInfo | null) ?? null)
      } catch (err) {
        console.error('Failed to fetch move data:', err)
        setLoadError(err instanceof Error ? err.message : t('errors:move.loadFailed'))
      } finally {
        setIsLoadingData(false)
      }
    }

    fetchMoveData()
  }, [router])

  // Derive coordinates from the move data (from DB) — memoized to prevent
  // new object references from triggering MapboxMap re-renders
  const pickupCoordinates = useMemo<Coordinates | null>(() => {
    if (moveData?.pickupLatitude && moveData?.pickupLongitude) {
      return { latitude: moveData.pickupLatitude, longitude: moveData.pickupLongitude }
    }
    return null
  }, [moveData?.pickupLatitude, moveData?.pickupLongitude])

  const dropoffCoordinates = useMemo<Coordinates | null>(() => {
    if (moveData?.dropoffLatitude && moveData?.dropoffLongitude) {
      return { latitude: moveData.dropoffLatitude, longitude: moveData.dropoffLongitude }
    }
    return null
  }, [moveData?.dropoffLatitude, moveData?.dropoffLongitude])

  // ─── Location picker state ────────────────────────────
  const [locationPickerOpen, setLocationPickerOpen] = useState(false)
  const [editingLocationType, setEditingLocationType] = useState<'pickup' | 'dropoff'>('pickup')

  const handleEditLocation = useCallback((type: 'pickup' | 'dropoff') => {
    setEditingLocationType(type)
    setLocationPickerOpen(true)
  }, [])

  const handleLocationPicked = useCallback((location: { fullAddress: string; coordinates: Coordinates }) => {
    setLocationPickerOpen(false)
  }, [])

  // ─── Phase / route / ETA state ────────────────────────
  const [phase, setPhase] = useState<MovePhase>('mover_arriving')
  const [routeInfo, setRouteInfo] = useState<RouteInfo | null>(null)
  const [moverEtaMinutes, setMoverEtaMinutes] = useState(0)
  const [moverDistanceKm, setMoverDistanceKm] = useState(0)
  const [moverCoords, setMoverCoords] = useState<{ latitude: number; longitude: number; heading?: number } | null>(null)

  // ─── Waiting for mover acceptance ─────────────────────
  const waitingForAcceptance = moveData
    ? ['pending', 'booked', 'mover_assigned'].includes(moveData.status)
    : false

  // Initialize mover position from their profile data (currentLatitude/currentLongitude)
  // so the marker appears immediately while polling catches up
  useEffect(() => {
    if (mover?.currentLatitude && mover?.currentLongitude && !moverCoords) {
      setMoverCoords({
        latitude: mover.currentLatitude,
        longitude: mover.currentLongitude,
      })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mover?.currentLatitude, mover?.currentLongitude])

  // Map initial status from DB move to phase
  useEffect(() => {
    if (!moveData) return
    const status = moveData.status
    switch (status) {
      case 'booked':
      case 'mover_assigned':
      case 'pending':
        // Still waiting - don't change phase
        break
      case 'accepted':
      case 'mover_accepted':
      case 'mover_en_route':
        setPhase('mover_arriving')
        break
      case 'mover_arrived':
        setPhase('mover_arrived')
        break
      case 'loading':
        setPhase('loading')
        break
      case 'in_transit':
        setPhase('in_transit')
        break
      case 'arrived_destination':
        setPhase('arrived_destination')
        break
      case 'unloading':
        setPhase('unloading')
        break
      case 'awaiting_payment':
        setPhase('awaiting_payment')
        break
      case 'completed':
        setPhase('completed')
        break
    }
  }, [moveData])

  // ─── Poll mover GPS every 3 seconds from DB ──────────
  // Only poll once mover has accepted (not while waiting)
  const { lastLocation } = useMoverLocationPolling({
    moverProfileId: mover?.id || null,
    enabled: !!mover && !waitingForAcceptance,
    intervalMs: 3000,
    onLocationUpdate: useCallback((location: { latitude: number; longitude: number; heading?: number }) => {
      setMoverCoords({
        latitude: location.latitude,
        longitude: location.longitude,
        heading: location.heading,
      })
    }, []),
  })

  // ─── Real ETA via Mapbox Directions ───────────────────
  const lastDirectionsCalc = useRef<number>(0)

  useEffect(() => {
    if (!lastLocation || !pickupCoordinates || phase !== 'mover_arriving') return
    const now = Date.now()
    if (now - lastDirectionsCalc.current < 15_000) return // Throttle to 15 seconds
    lastDirectionsCalc.current = now

    getMapboxDirections(
      lastLocation.latitude,
      lastLocation.longitude,
      pickupCoordinates.latitude,
      pickupCoordinates.longitude
    ).then((result) => {
      if (result) {
        setMoverDistanceKm(result.distanceMeters / 1000)
        setMoverEtaMinutes(Math.max(1, Math.ceil(result.durationSeconds / 60)))
      }
    })
  }, [lastLocation, pickupCoordinates, phase])

  const handleRouteCalculated = useCallback((info: RouteInfo) => {
    setRouteInfo(info)
  }, [])

  // This page explains a mover cancel for its own move (below), so the
  // site-wide cancellation popup holds off for the move on screen.
  const claimedMoveId = moveData?.$id ?? null
  useEffect(() => (claimedMoveId ? claimMoveCancellation(claimedMoveId) : undefined), [claimedMoveId])

  // ─── Realtime subscription for move status changes ────
  useEffect(() => {
    const moveId = moveIdRef.current
    const dbId = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID
    const movesColl = process.env.NEXT_PUBLIC_COLLECTION_MOVES
    const moveReqColl = process.env.NEXT_PUBLIC_COLLECTION_MOVE_REQUESTS

    if (!moveId || !dbId) return

    // Keep explicit channel strings so we can match them in the callback — Appwrite may
    // not populate $collectionId on the realtime payload depending on server version.
    const moveDocChannel = movesColl
      ? `databases.${dbId}.collections.${movesColl}.documents.${moveId}`
      : null
    const moveReqChannel = moveReqColl
      ? `databases.${dbId}.collections.${moveReqColl}.documents`
      : null

    const channels: string[] = []
    if (moveDocChannel) channels.push(moveDocChannel)
    if (moveReqChannel) channels.push(moveReqChannel)

    if (channels.length === 0) return

    const unsubscribe = client.subscribe<Models.Document>(
      channels,
      (response: RealtimeResponseEvent<Models.Document>) => {
        const doc = response.payload as Models.Document & Record<string, unknown>
        if (!doc) return

        // Determine source using $collectionId (may be absent on some Appwrite server
        // versions) with response.channels as a reliable fallback.
        const isMoveDoc =
          doc.$collectionId === movesColl ||
          (moveDocChannel != null && response.channels.includes(moveDocChannel))
        const isMoveRequestDoc =
          doc.$collectionId === moveReqColl ||
          (moveReqChannel != null && response.channels.includes(moveReqChannel))

        if (isMoveDoc) {
          // Extract moverProfileId — may arrive as a string or a relationship object
          const newMoverProfileId =
            typeof doc.moverProfileId === 'string'
              ? doc.moverProfileId
              : (doc.moverProfileId as Record<string, string>)?.$id ?? null

          setMoveData((prev) => {
            if (!prev) {
              // Initial fetch still in flight when this event fired — bootstrap from the
              // realtime doc so the acceptance is never silently dropped.
              return {
                $id: doc.$id,
                handle: (doc.handle as string) ?? null,
                status: (doc.status as string) ?? '',
                pickupLocation: (doc.pickupLocation as string) ?? null,
                pickupLatitude: (doc.pickupLatitude as number) ?? null,
                pickupLongitude: (doc.pickupLongitude as number) ?? null,
                dropoffLocation: (doc.dropoffLocation as string) ?? null,
                dropoffLatitude: (doc.dropoffLatitude as number) ?? null,
                dropoffLongitude: (doc.dropoffLongitude as number) ?? null,
                estimatedPrice: (doc.estimatedPrice as number) ?? null,
                currency: (doc.currency as string) ?? null,
                paymentMethod: (doc.paymentMethod as string) ?? null,
                finalPrice: (doc.finalPrice as number) ?? null,
                totalItemCount: (doc.totalItemCount as number) ?? null,
                coverPhotoId: (doc.coverPhotoId as string) ?? null,
                galleryPhotoIds: (doc.galleryPhotoIds as string[]) ?? [],
                routeDistanceMeters: (doc.routeDistanceMeters as number) ?? null,
                routeDurationSeconds: (doc.routeDurationSeconds as number) ?? null,
                moverProfileId: newMoverProfileId,
                priceBreakdown: (doc.priceBreakdown as string) ?? null,
                pendingOffer: doc.pendingOffer ?? null,
                approachM: (doc.approachM as number) ?? null,
              }
            }
            return {
              ...prev,
              ...doc,
              moverProfileId: newMoverProfileId ?? prev.moverProfileId,
            } as MoveData
          })

          const status = doc.status as string
          switch (status) {
            case 'accepted':
            case 'mover_accepted':
            case 'mover_en_route':
              setPhase('mover_arriving')
              // Re-fetch to get full mover profile now that a mover has accepted
              if (moveId) {
                fetch(`/api/moves/${moveId}/full`)
                  .then((res) => res.json())
                  .then((data) => {
                    if (data.mover) setMover(data.mover as MoverInfo)
                    if (data.move) setMoveData(data.move as MoveData)
                  })
                  .catch(() => {})
              }
              break
            case 'mover_arrived':
              setPhase('mover_arrived')
              break
            case 'loading':
              setPhase('loading')
              break
            case 'in_transit':
              setPhase('in_transit')
              break
            case 'arrived_destination':
              setPhase('arrived_destination')
              break
            case 'unloading':
              setPhase('unloading')
              break
            case 'awaiting_payment':
              setPhase('awaiting_payment')
              break
            case 'completed':
              setPhase('completed')
              break
            case 'cancelled_by_mover':
              markMoveCancellationExplained(moveId)
              alert(t('track:mover.cancelled.searching'))
              router.push('/instant-move/select-mover')
              break
            case 'cancelled_by_client':
              // Our own cancel came back via realtime — clean up and go home
              sessionStorage.removeItem('selectedMover')
              sessionStorage.removeItem('activeMoveId')
              sessionStorage.removeItem('activeMoveRequestId')
              reset()
              router.push('/')
              break
          }
        }

        if (isMoveRequestDoc) {
          const docMoveId = typeof doc.moveId === 'string' ? doc.moveId : (doc.moveId as Record<string, string>)?.$id
          if (docMoveId === moveId) {
            const status = doc.status as string
            if ((status === 'declined' || status === 'expired') && !promptRequestIdsRef.current.has(doc.$id)) {
              // Store the declined mover ID to exclude from future selections
              const declinedMoverId = typeof doc.moverProfileId === 'string'
                ? doc.moverProfileId
                : (doc.moverProfileId as Record<string, string>)?.$id || ''
              if (declinedMoverId) {
                const existing = JSON.parse(sessionStorage.getItem('declinedMoverIds') || '[]') as string[]
                if (!existing.includes(declinedMoverId)) {
                  existing.push(declinedMoverId)
                  sessionStorage.setItem('declinedMoverIds', JSON.stringify(existing))
                }
              }
              sessionStorage.removeItem('activeMoveId')
              sessionStorage.removeItem('activeMoveRequestId')
              router.push('/instant-move/select-mover')
            }
          }
        }
      }
    )

    return () => unsubscribe()
  }, [router, reset])

  // Set mover at pickup when arrived
  useEffect(() => {
    if (phase === 'mover_arrived' && pickupCoordinates) {
      setMoverCoords(pickupCoordinates)
    }
  }, [phase, pickupCoordinates])

  // ─── Cancel confirmation ──────────────────────────────
  const [showCancelConfirm, setShowCancelConfirm] = useState(false)
  const confirmCancel = () => setShowCancelConfirm(true)

  const [isCancelling, setIsCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)

  const handleCancel = async () => {
    const moveId = moveIdRef.current || moveData?.$id
    if (!moveId) {
      // No move to cancel — just clean up and redirect
      sessionStorage.removeItem('selectedMover')
      sessionStorage.removeItem('activeMoveId')
      sessionStorage.removeItem('activeMoveRequestId')
      reset()
      router.push('/')
      return
    }

    setIsCancelling(true)
    setCancelError(null)
    try {
      const res = await fetch('/api/moves/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moveId }),
      })

      if (!res.ok) {
        // Backend refused (e.g. items already in transit). Surface the reason
        // and keep the user on the tracking screen — never fake a cancel.
        const data = await res.json().catch(() => ({}))
        setCancelError(data.error || t('errors:move.cancelFailed'))
        return
      }

      // Real success — tear down local state and head home.
      sessionStorage.removeItem('selectedMover')
      sessionStorage.removeItem('activeMoveId')
      sessionStorage.removeItem('activeMoveRequestId')
      setShowCancelConfirm(false)
      reset()
      router.push('/')
    } catch (err) {
      console.error('Cancel move error:', err)
      setCancelError(t('errors:network.unreachable'))
    } finally {
      setIsCancelling(false)
    }
  }

  const [showPhoneFallback, setShowPhoneFallback] = useState(false)
  const handleCallMover = () => {
    if (mover?.phone) {
      window.open(`tel:${mover.phone}`)
    } else {
      alert(t('track:mover.noPhone.error'))
    }
  }

  // ─── Payment confirmation state ───────────────────────
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false)
  const [paymentConfirmed, setPaymentConfirmed] = useState(false)
  const [paymentAmount, setPaymentAmount] = useState(0)

  // Fetch payment status when entering awaiting_payment phase
  useEffect(() => {
    if (phase !== 'awaiting_payment' || !moveData?.$id) return
    fetch(`/api/moves/payment-status?moveId=${moveData.$id}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.payment) {
          setPaymentAmount(data.payment.amount || 0)
          if (data.payment.clientConfirmedAt) setPaymentConfirmed(true)
        }
      })
      .catch(() => {})
  }, [phase, moveData?.$id])

  const handleConfirmPayment = async () => {
    if (!moveData?.$id) return
    setIsConfirmingPayment(true)
    try {
      const res = await fetch('/api/moves/confirm-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moveId: moveData.$id }),
      })
      const data = await res.json()
      if (res.ok) {
        setPaymentConfirmed(true)
        if (data.moveStatus === 'completed') {
          setPhase('completed')
        }
      } else {
        alert(data.error || t('errors:payment.confirmFailed'))
      }
    } catch {
      alert(t('errors:payment.confirmFailed'))
    } finally {
      setIsConfirmingPayment(false)
    }
  }

  // ─── Review state ─────────────────────────────────────
  const [reviewRating, setReviewRating] = useState(0)
  const [reviewComment, setReviewComment] = useState('')
  const [isSubmittingReview, setIsSubmittingReview] = useState(false)
  const [reviewSubmitted, setReviewSubmitted] = useState(false)

  const handleSubmitReview = async () => {
    if (!moveData?.$id || reviewRating === 0) return
    setIsSubmittingReview(true)
    try {
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moveId: moveData.$id,
          rating: reviewRating,
          comment: reviewComment,
        }),
      })
      if (res.ok) {
        setReviewSubmitted(true)
      } else {
        const data = await res.json()
        // NOT a t() call on purpose: this compares the server's response body,
        // which is emitted in English by the API route. Translating it here
        // would silently break the branch in seven locales.
        if (data.error === 'Review already submitted for this move') {
          setReviewSubmitted(true)
        } else {
          alert(data.error || t('errors:review.submitFailed'))
        }
      }
    } catch {
      alert(t('errors:review.submitFailed'))
    } finally {
      setIsSubmittingReview(false)
    }
  }

  const handleGoHome = () => {
    sessionStorage.removeItem('selectedMover')
    sessionStorage.removeItem('activeMoveId')
    sessionStorage.removeItem('activeMoveRequestId')
    reset()
    router.push('/')
  }

  const initials = mover?.name
    ? mover.name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2)
    : '?'

  const estimatedPrice = moveData?.estimatedPrice || 0
  // Itemised estimate stored by `create-instant` (pricing master D13/D15).
  const breakdown = parseBreakdown(moveData?.priceBreakdown)
  // Every amount of this move is in the move's own currency (plan currency/0).
  const currency = moveCurrency({ currency: moveData?.currency ?? breakdown?.currency })
  const itemCount = moveData?.totalItemCount || 0
  const pickupDisplay = moveData?.pickupLocation || t('booking:pickup.label')
  const dropoffDisplay = moveData?.dropoffLocation || t('booking:dropoff.label')

  const renderMoverCard = () => {
    // Show waiting state while mover hasn't accepted yet
    if (waitingForAcceptance) {
      return (
        <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 overflow-hidden shadow-lg">
          <div className="p-6 flex flex-col items-center text-center gap-3">
            <div className="w-12 h-12 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center">
              <div className="w-6 h-6 border-2 border-primary-600 border-t-transparent rounded-full animate-spin" />
            </div>
            <div>
              <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.awaitingAccept.title')}</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                {t('track:phase.awaitingAccept.subtitle')}
              </p>
            </div>
          </div>
        </div>
      )
    }

    if (!mover) return null
    return (
      <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 overflow-hidden shadow-lg">
        <div className="p-4 border-b border-neutral-200 dark:border-neutral-700">
          <div className="flex items-start gap-3">
            <div className="relative shrink-0">
              <div className="w-12 h-12 rounded-full bg-neutral-200 dark:bg-neutral-700 overflow-hidden">
                <Avatar
                  src={mover.profilePhoto || undefined}
                  initials={!mover.profilePhoto ? initials : undefined}
                  className="size-12 bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300"
                />
              </div>
              {mover.isVerified && (
                <div className="absolute -bottom-0.5 -right-0.5 bg-white dark:bg-neutral-800 rounded-full p-0.5">
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} size={14} strokeWidth={1.5} className="text-green-500" />
                </div>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-white">{mover.name}</h3>
              <div className="flex items-center gap-1.5 mt-0.5">
                <HugeiconsIcon icon={StarIcon} size={12} strokeWidth={1.5} className="text-amber-500 fill-current" />
                <span className="text-xs font-medium text-neutral-900 dark:text-white">{mover.rating}</span>
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                  · {t('moves:moveCount', { count: mover.totalMoves })}
                </span>
              </div>
            </div>
            {phase === 'mover_arriving' && (
              <div className="text-right shrink-0">
                <p className="text-lg font-semibold text-neutral-900 dark:text-white">
                  {t('track:eta.minutes.label', { count: moverEtaMinutes })}
                </p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {t('track:eta.distanceAway.label', { distance: formatDistanceKm(moverDistanceKm) })}
                </p>
              </div>
            )}
            {phase === 'mover_arrived' && (
              <div className="text-right shrink-0">
                <p className="text-lg font-semibold text-primary-600">{formatMoney(estimatedPrice, { compact: true, currency })}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('booking:price.estimated.label')}</p>
              </div>
            )}
            {phase === 'loading' && (
              <div className="text-right shrink-0">
                <div className="w-5 h-5 border-2 border-primary-600 border-t-transparent rounded-full animate-spin" />
              </div>
            )}
            {phase === 'in_transit' && (
              <div className="text-right shrink-0">
                <p className="text-lg font-semibold text-primary-600">{t('moves:status.inTransit.label')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.inTransit.subtitle')}</p>
              </div>
            )}
            {(phase === 'arrived_destination' || phase === 'unloading' || phase === 'awaiting_payment') && (
              <div className="text-right shrink-0">
                <p className="text-lg font-semibold text-primary-600">{formatMoney(moveData?.finalPrice || estimatedPrice, { compact: true, currency })}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('booking:price.final.label')}</p>
              </div>
            )}
          </div>
        </div>

        {phase === 'mover_arrived' && (
          <div className="px-4 py-3 bg-neutral-50 dark:bg-neutral-800/50 border-b border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center gap-2">
              <HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} strokeWidth={1.5} className="text-green-500 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.arrived.title')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.arrived.subtitle')}</p>
              </div>
            </div>
          </div>
        )}

        {phase === 'loading' && (
          <div className="px-4 py-3 bg-blue-50 dark:bg-blue-900/20 border-b border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center gap-2">
              <div className="w-5 h-5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin shrink-0" />
              <div>
                <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.loading.title')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.loading.subtitle')}</p>
              </div>
            </div>
          </div>
        )}

        {phase === 'in_transit' && (
          <div className="px-4 py-3 bg-primary-50 dark:bg-primary-900/20 border-b border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center gap-2">
              <HugeiconsIcon icon={DeliveryTruck01Icon} size={20} strokeWidth={1.5} className="text-primary-600 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.inTransit.title')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.inTransit.body')}</p>
              </div>
            </div>
          </div>
        )}

        {phase === 'arrived_destination' && (
          <div className="px-4 py-3 bg-green-50 dark:bg-green-900/20 border-b border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center gap-2">
              <HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} strokeWidth={1.5} className="text-green-500 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.arrivedDestination.title')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.arrivedDestination.subtitle')}</p>
              </div>
            </div>
          </div>
        )}

        {phase === 'unloading' && (
          <div className="px-4 py-3 bg-amber-50 dark:bg-amber-900/20 border-b border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center gap-2">
              <div className="w-5 h-5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin shrink-0" />
              <div>
                <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.unloading.title')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.unloading.subtitle')}</p>
              </div>
            </div>
          </div>
        )}

        {phase === 'awaiting_payment' && (
          <div className="px-4 py-3 bg-green-50 dark:bg-green-900/20 border-b border-neutral-200 dark:border-neutral-700">
            <div className="flex items-center gap-2">
              <HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} strokeWidth={1.5} className="text-green-500 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-neutral-900 dark:text-white">{t('track:phase.awaitingPayment.title')}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('track:phase.awaitingPayment.subtitle')}</p>
              </div>
            </div>
          </div>
        )}

        <div className="p-4 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-neutral-100 dark:bg-neutral-700 flex items-center justify-center shrink-0">
            <HugeiconsIcon icon={DeliveryTruck01Icon} size={18} strokeWidth={1.5} className="text-neutral-600 dark:text-neutral-300" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-neutral-900 dark:text-white">{mover.vehicleName}</p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">{mover.vehiclePlate}</p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
            <HugeiconsIcon icon={UserMultiple02Icon} size={14} strokeWidth={1.5} />
            <span>{crewLabel(t, { crewSize: mover.crewSize })}</span>
          </div>
        </div>

        {/* {itemCount > 0 && (
          <div className="px-4 pb-3">
            <div className="flex items-center gap-3 p-2 bg-neutral-50 dark:bg-neutral-700/50 rounded-xl">
              <div className="w-12 h-12 rounded-lg bg-neutral-200 dark:bg-neutral-600 flex items-center justify-center">
                <HugeiconsIcon icon={DeliveryTruck01Icon} size={20} strokeWidth={1.5} className="text-neutral-500" />
              </div>
              <div className="text-sm">
                <p className="font-medium text-neutral-900 dark:text-white">{itemCount} items</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">Ready for pickup</p>
              </div>
            </div>
          </div>
        )} */}

        {phase !== 'in_transit' && (
          <div className="px-4 pb-4 flex flex-wrap gap-2">
            <CallInAppButton
              moveId={moveData?.$id}
              moveStatus={moveData?.status}
              hasCounterpart={!!mover}
              counterpartName={mover.name}
              fallbackName={t('web:call.party.mover')}
              className="w-full"
            />
            <MoveChatButton
              moveId={moveData?.$id}
              moveStatus={moveData?.status}
              hasCounterpart={!!moveData?.moverProfileId}
              counterpartName={mover.name}
              fallbackName={t('web:call.party.mover')}
              className="flex-1 !py-2"
            />
            {/* Phone line: a live move only, folded away under the in-app call (calls plan 4). */}
            {mover?.phone && isPhoneFallbackOpen(moveData?.status) && (
              <div className="w-full">
                <button
                  type="button"
                  aria-expanded={showPhoneFallback}
                  onClick={() => setShowPhoneFallback((v) => !v)}
                  className="mx-auto flex items-center gap-1 py-1 text-sm text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                >
                  {t('common:call.phoneFallback.toggle.label')}
                  <ChevronDownIcon className={`h-4 w-4 transition-transform ${showPhoneFallback ? 'rotate-180' : ''}`} />
                </button>
                {showPhoneFallback && (
                  <ButtonSecondary onClick={handleCallMover} className="mt-2 w-full !py-2">
                    <HugeiconsIcon icon={Call02Icon} size={16} strokeWidth={1.5} className="mr-1.5" />
                    {t('common:call.viaPhone.title')}
                  </ButtonSecondary>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderLocationSummary = () => (
    <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm p-3 dark:border-neutral-700 dark:bg-neutral-800/95 shadow-lg">
      <div className="flex items-center gap-3">
        <div className="flex flex-col items-center">
          <div className="w-2 h-2 rounded-full bg-neutral-900 dark:bg-white" />
          <div className="w-px h-6 bg-neutral-300 dark:bg-neutral-600" />
          <div className="w-2 h-2 rounded-full border-2 border-neutral-900 dark:border-white" />
        </div>
        <div className="flex-1 min-w-0 space-y-2">
          <div>
            <p className="text-[10px] text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">{t('booking:pickup.short.label')}</p>
            <p className="text-xs font-medium text-neutral-900 dark:text-white truncate">{pickupDisplay}</p>
          </div>
          <div>
            <p className="text-[10px] text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">{t('booking:dropoff.short.label')}</p>
            <p className="text-xs font-medium text-neutral-900 dark:text-white truncate">{dropoffDisplay}</p>
          </div>
        </div>
        {routeInfo && (
          <div className="shrink-0 text-right">
            <p className="text-sm font-semibold text-neutral-900 dark:text-white">{formatDistance(routeInfo.distance)}</p>
            <p className="text-[10px] text-neutral-500 dark:text-neutral-400">{formatDuration(routeInfo.duration)}</p>
          </div>
        )}
      </div>
    </div>
  )

  if (isLoadingData) {
    return (
      <div className="fixed inset-0 bg-white dark:bg-neutral-900 flex items-center justify-center p-4">
        <div className="text-center">
          <Logo className="w-24 mx-auto mb-6" />
          <p className="text-neutral-500 dark:text-neutral-400">{t('web:instant.loading.label')}</p>
        </div>
      </div>
    )
  }

  // No mover until one accepts (create-instant leaves the move unassigned),
  // so a missing mover only means "not found" once the move left waiting.
  if (loadError || !moveData || (!mover && !waitingForAcceptance)) {
    return (
      <div className="fixed inset-0 bg-white dark:bg-neutral-900 flex items-center justify-center p-4">
        <div className="text-center max-w-sm">
          <Logo className="w-24 mx-auto mb-6" />
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-white mb-2">
            {loadError || t('errors:move.notFound')}
          </h2>
          <p className="text-neutral-500 dark:text-neutral-400 mb-6">{t('web:instant.loadFailed.subtitle')}</p>
          <ButtonPrimary href="/" className="w-full">{t('common:action.goHome.cta')}</ButtonPrimary>
        </div>
      </div>
    )
  }

  if (!pickupCoordinates || !dropoffCoordinates) {
    return (
      <div className="fixed inset-0 bg-white dark:bg-neutral-900 flex items-center justify-center p-4">
        <div className="text-center max-w-sm">
          <Logo className="w-24 mx-auto mb-6" />
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-white mb-2">{t('web:instant.missingLocations.title')}</h2>
          <p className="text-neutral-500 dark:text-neutral-400 mb-6">{t('web:instant.missingLocations.subtitle')}</p>
          <ButtonPrimary href="/move-choice" className="w-full">{t('common:action.goBack.cta')}</ButtonPrimary>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-40 bg-neutral-100 dark:bg-neutral-900">
      {/* A mover's higher price, for the client to accept or decline (plan pricing/8). */}
      <PendingOfferPrompt moveId={moveData?.$id} pendingOffer={moveData?.pendingOffer} currency={currency} onResolved={refreshMove} />
      <div className="absolute inset-0">
        <MapboxMap
          pickupCoordinates={pickupCoordinates || undefined}
          dropoffCoordinates={dropoffCoordinates || undefined}
          moverCoordinates={moverCoords || undefined}
          showRoute={true}
          onRouteCalculated={handleRouteCalculated}
          className="w-full h-full"
        />
      </div>

      <div className="absolute top-0 left-0 right-0 z-10 p-4 pt-4 pointer-events-none">
        <div className="mx-auto max-w-lg flex items-start gap-3">
          <div className="flex-1 pointer-events-auto">{renderLocationSummary()}</div>
        </div>
      </div>

      <div className="absolute bottom-0 left-0 right-0 z-10 p-4 pb-4 pointer-events-none">
        <div className="mx-auto max-w-lg space-y-3 pb-2 pointer-events-auto">
          {renderMoverCard()}

          {/* Cancel allowed during mover_arriving, mover_arrived, and loading */}
          {(phase === 'mover_arriving' || phase === 'mover_arrived' || phase === 'loading') && (
            <ButtonSecondary onClick={confirmCancel} className="w-full shadow-lg">{t('moves:action.cancel.cta')}</ButtonSecondary>
          )}

          {/* Phase: mover_arrived — wait for mover to start loading */}
          {phase === 'mover_arrived' && (
            <div className="rounded-xl bg-primary-50 dark:bg-primary-900/20 p-3 text-center">
              <p className="text-sm text-primary-700 dark:text-primary-300">{t('track:hint.loadingSoon')}</p>
            </div>
          )}

          {/* The itemised estimate, once the mover is on the way (master D15) */}
          {breakdown && (phase === 'mover_arriving' || phase === 'mover_arrived') && (
            <PriceBreakdown breakdown={breakdown} compact confirmed className="bg-white/95 backdrop-blur-sm dark:bg-neutral-800/95 shadow-lg" />
          )}

          {/* Phase: loading — items being loaded */}
          {phase === 'loading' && (
            <div className="rounded-xl bg-blue-50 dark:bg-blue-900/20 p-3 text-center">
              <p className="text-sm text-blue-700 dark:text-blue-300">{t('track:hint.loading')}</p>
            </div>
          )}

          {/* Phase: in_transit — driving to destination */}
          {phase === 'in_transit' && (
            <div className="rounded-xl bg-primary-50 dark:bg-primary-900/20 p-3 text-center">
              <p className="text-sm text-primary-700 dark:text-primary-300">{t('track:hint.inTransit')}</p>
            </div>
          )}

          {/* Phase: arrived_destination */}
          {phase === 'arrived_destination' && (
            <div className="rounded-xl bg-green-50 dark:bg-green-900/20 p-3 text-center">
              <p className="text-sm text-green-700 dark:text-green-300">{t('track:hint.arrivedDestination')}</p>
            </div>
          )}

          {/* Phase: unloading */}
          {phase === 'unloading' && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 p-3 text-center">
              <p className="text-sm text-amber-700 dark:text-amber-300">{t('track:hint.unloading')}</p>
            </div>
          )}

          {/* Phase: awaiting_payment — payment confirmation. Card moves are
              charged via Stripe in the PickLT app (web has no card charging),
              so the cash handshake only renders for cash (T7 parity). */}
          {phase === 'awaiting_payment' && !paymentConfirmed && moveData?.paymentMethod === 'card' && (
            <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 p-4 shadow-lg space-y-3">
              <div className="text-center">
                <p className="text-lg font-bold text-neutral-900 dark:text-white">
                  {formatMoney(paymentAmount || moveData?.finalPrice || estimatedPrice, { compact: true, currency })}
                </p>
                <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('booking:payment.amountCard.label')}</p>
              </div>
              <div className="rounded-xl bg-blue-50 dark:bg-blue-900/20 p-3">
                <p className="text-xs text-blue-700 dark:text-blue-300 text-center">
                  {t('web:instant.cardInApp.helper')}
                </p>
              </div>
            </div>
          )}
          {phase === 'awaiting_payment' && !paymentConfirmed && moveData?.paymentMethod !== 'card' && (
            <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 p-4 shadow-lg space-y-4">
              <div className="text-center">
                <p className="text-lg font-bold text-neutral-900 dark:text-white">
                  {formatMoney(paymentAmount || moveData?.finalPrice || estimatedPrice, { compact: true, currency })}
                </p>
                <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('booking:payment.amount.label')}</p>
              </div>
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 p-3">
                <p className="text-xs text-amber-700 dark:text-amber-300 text-center">
                  {/* The note names the button below it. Interpolated from the
                      same key the button renders, so a copy edit to one cannot
                      leave the other quoting a CTA that no longer exists. */}
                  {t('booking:payment.cashHandshake.helper', {
                    cta: t('booking:payment.iHavePaid.cta'),
                  })}{' '}
                  {t('booking:payment.dualConfirm.helper')}
                </p>
              </div>
              <ButtonPrimary
                onClick={handleConfirmPayment}
                disabled={isConfirmingPayment}
                className="w-full shadow-lg"
              >
                {isConfirmingPayment ? t('booking:payment.confirming.cta') : t('booking:payment.iHavePaid.cta')}
              </ButtonPrimary>
            </div>
          )}

          {/* Phase: awaiting_payment — client already confirmed, waiting for mover */}
          {phase === 'awaiting_payment' && paymentConfirmed && (
            <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 p-4 shadow-lg">
              <div className="flex items-center justify-center gap-2">
                <HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} strokeWidth={1.5} className="text-green-500" />
                <p className="text-sm font-medium text-neutral-900 dark:text-white">
                  {t('booking:payment.awaitingMover.label')}
                </p>
              </div>
            </div>
          )}

          {/* Phase: completed — review + go home */}
          {phase === 'completed' && !reviewSubmitted && (
            <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 p-5 shadow-lg space-y-4">
              <div className="text-center">
                <div className="w-12 h-12 mx-auto mb-2 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} size={24} strokeWidth={1.5} className="text-green-500" />
                </div>
                <p className="text-lg font-bold text-neutral-900 dark:text-white">{t('track:phase.completed.title')}</p>
                <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">
                  {/* Two whole sentences rather than one with "the mover"
                      interpolated. A bare noun fragment cannot carry the
                      genitive/dative/instrumental a Polish host sentence
                      governs, and `{{name}}` here is a real person's name —
                      data, not a translated word — so it stays a placeholder in
                      the branch that has one. */}
                  {mover?.name
                    ? t('web:instant.review.prompt', { name: mover.name })
                    : t('web:instant.review.promptUnnamed')}
                </p>
              </div>
              {/* Star rating */}
              <div className="flex justify-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    onClick={() => setReviewRating(star)}
                    className="transition-transform hover:scale-110"
                    aria-label={t('web:instant.review.star.a11y', { count: star })}
                  >
                    <HugeiconsIcon
                      icon={StarIcon}
                      size={32}
                      strokeWidth={1.5}
                      className={star <= reviewRating ? 'text-amber-500 fill-current' : 'text-neutral-300 dark:text-neutral-600'}
                    />
                  </button>
                ))}
              </div>
              {/* Comment */}
              <textarea
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder={t('web:instant.review.comment.placeholder')}
                className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-3 text-sm text-neutral-900 dark:text-white placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none"
                rows={3}
              />
              <div className="flex gap-3">
                <ButtonSecondary onClick={handleGoHome} className="flex-1">
                  {t('common:action.skip.cta')}
                </ButtonSecondary>
                <ButtonPrimary
                  onClick={handleSubmitReview}
                  disabled={reviewRating === 0 || isSubmittingReview}
                  className="flex-1"
                >
                  {isSubmittingReview ? t('common:state.submitting.label') : t('web:instant.review.submit.cta')}
                </ButtonPrimary>
              </div>
            </div>
          )}

          {/* Phase: completed — review submitted */}
          {phase === 'completed' && reviewSubmitted && (
            <div className="rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur-sm dark:border-neutral-700 dark:bg-neutral-800/95 p-5 shadow-lg space-y-4">
              <div className="text-center">
                <div className="w-12 h-12 mx-auto mb-2 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} size={24} strokeWidth={1.5} className="text-green-500" />
                </div>
                <p className="text-lg font-bold text-neutral-900 dark:text-white">{t('web:instant.review.thanks.title')}</p>
                <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">{t('web:instant.review.thanks.subtitle')}</p>
              </div>
              <ButtonPrimary onClick={handleGoHome} className="w-full">
                {t('common:action.backToHome.cta')}
              </ButtonPrimary>
            </div>
          )}
        </div>
      </div>

      {showCancelConfirm && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="mx-4 w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl dark:bg-neutral-800">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
              <HugeiconsIcon icon={Cancel01Icon} size={24} strokeWidth={1.5} className="text-red-600 dark:text-red-400" />
            </div>
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-white">{t('moves:cancelConfirm.title')}</h3>
            <p className="mt-1.5 text-sm text-neutral-500 dark:text-neutral-400">
              {/* No mover is on the way before one accepts. */}
              {waitingForAcceptance ? t('moves:cancelConfirm.window') : t('moves:cancelConfirm.subtitle')}
            </p>
            {cancelError && (
              <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                {cancelError}
              </p>
            )}
            <div className="mt-6 flex gap-3">
              <ButtonSecondary onClick={() => { setShowCancelConfirm(false); setCancelError(null) }} disabled={isCancelling} className="flex-1">{t('moves:cancelConfirm.keep.cta')}</ButtonSecondary>
              <button
                type="button"
                onClick={handleCancel}
                disabled={isCancelling}
                className="flex-1 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700 active:scale-[.98] disabled:opacity-60"
              >
                {isCancelling ? t('moves:cancelConfirm.cancelling.cta') : t('moves:cancelConfirm.confirm.cta')}
              </button>
            </div>
          </div>
        </div>
      )}

      <MapLocationPicker
        open={locationPickerOpen}
        onClose={() => setLocationPickerOpen(false)}
        onSelect={handleLocationPicked}
        initialCoordinates={editingLocationType === 'pickup' ? pickupCoordinates : dropoffCoordinates}
        label={
          editingLocationType === 'pickup'
            ? t('booking:pickup.edit.a11y')
            : t('booking:dropoff.edit.a11y')
        }
      />
    </div>
  )
}

export default InstantMovePage
