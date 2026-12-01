'use client'

import { useEffect, useRef, useState, useCallback, ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/context/auth'
import VehicleStatusBanner from '@/components/mover/VehicleStatusBanner'
import { useVehicleReadiness } from '@/hooks/useVehicleReadiness'
import { feeStandingAllowsWork } from '@/lib/feeLedger'
import { client, databases } from '@/lib/appwrite'
import { Query } from 'appwrite'
import type { RealtimeResponseEvent, Models } from 'appwrite'
import GallerySlider from '@/components/GallerySlider'
import {
  MapPinIcon,
  ClockIcon,
  TruckIcon,
  XMarkIcon,
  CheckIcon,
  CubeIcon,
  UserGroupIcon,
  EyeIcon,
  ArrowLeftIcon,
  HomeIcon,
  CalendarIcon,
  CheckCircleIcon,
} from '@heroicons/react/24/outline'
import { formatDateWith, formatDistanceKm, formatMoney } from '@/lib/format'
import { offerApproachKm, offerOutcome, offerPayout, readPriceRiseReason, type PriceRiseReason } from '@/lib/pending-offer'
import { moverWaitingBodyKey } from '@/lib/price-rise-copy'
import { moveCurrency } from '@/lib/currency'
import { formatCountdown } from '@/components/PendingOfferPrompt'
import { moveSubtitle, moveTypeAndCategoryValue, requestCategoryAndType } from '@/lib/move-subtitle'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { formatSeconds, formatWeightKg } from '@/lib/format'
import { crewLabel, netAtCrew, offerCrewLines } from '@/components/mover/crewLabel'
import { shortCrewJob, shortCrewJobLine } from '@/lib/short-crew-display'
import { movePhotoUrl } from '@/lib/move-photo-url'
import { installHeaders } from '@/lib/install-id'
import QueueNoticeOffer from '@/components/mover/QueueNoticeOffer'
import CrewRequestPanel from '@/components/mover/CrewRequestPanel'
import { crewRequestsUrl, laterDeadline, newCrewRequestIds } from '@/lib/crew-negotiation-view'
import { onCrewRequestOpen } from '@/lib/crew-request-client'

const DATABASE_ID = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID || ''
const MOVE_REQUESTS_COLLECTION = process.env.NEXT_PUBLIC_COLLECTION_MOVE_REQUESTS || ''
const MOVES_COLLECTION = process.env.NEXT_PUBLIC_COLLECTION_MOVES || ''

interface MoveDetails {
  $id: string
  handle: string | null
  status: string
  moveType: string | null
  moveCategory: string | null
  moveDate: string | null
  pickupLocation: string | null
  pickupStreetAddress: string | null
  dropoffLocation: string | null
  dropoffStreetAddress: string | null
  totalItemCount: number | null
  totalWeightKg: number | null
  estimatedPrice: number | null
  /** The move's own currency (plan currency/0); absent on older rows. */
  currency?: string | null
  /** Total charged crew (driver + helpers); a number on the raw row. */
  crewSize: string | number | null
  /** Helpers the client added on top of the tier (crew master D2). */
  extraHelpers?: number | null
  priceBreakdown?: string | null
  /** Whether the client allows a smaller crew (plan crew/3); absent = allowed. */
  allowSmallerCrew?: boolean | null
  vehicleType: string | null
  coverPhotoId: string | null
  galleryPhotoIds: string[]
  routeDistanceMeters: number | null
  routeDurationSeconds: number | null
  homeType: string | null
  contactFullName: string | null
  packingServiceLevel: string | null
  additionalServices: string[]
}

interface IncomingRequest {
  requestId: string
  moveId: string
  expiresAt?: string
  sentAt?: string
  move: MoveDetails | null
  /** The price of THIS offer (plan pricing/8): what the mover earns, in cents. Absent on older offers. */
  offerPayoutCents?: unknown
  /** Straight-line metres from the mover to the pickup the offer was priced for. */
  offerApproachM?: unknown
}

/** An offer the mover accepted at a higher price: the client is being asked. */
interface WaitingOffer {
  requestId: string
  moveId: string
  /** ISO time the client's answer is due. */
  expiresAt: string
  /** What the client would pay, for the waiting text. */
  total: number | null
  /** The move's currency (plan currency/0). */
  currency: string
  /** Why the client pays more with this mover ('approach' | 'crew' | 'both'). */
  reason: PriceRiseReason
}

/** After the client's deadline the sweeper closes the offer within a minute; then the screen closes by itself. */
const WAITING_GRACE_SECONDS = 45
/** How often the waiting screen re-reads the request (realtime is the fast path). */
const WAITING_POLL_MS = 3000

/** How often the crew request check re-reads the notification feed; faster while waiting on a client. */
const CREW_REQUEST_POLL_MS = 15000
const CREW_REQUEST_POLL_WAITING_MS = 4000

/** Fallback offer length (priority default, `createpriorityrequest`). */
const FALLBACK_WINDOW_SECONDS = 600
/**
 * The alarm loops only for this long. Offers stay open for 5–10 minutes so
 * movers can read the details; the popup and countdown stay until expiry.
 */
const ALARM_SECONDS = 60

/** Full length of this offer (priority 10 min, rebroadcast 5 min), for the progress bar. */
function offerWindowSeconds(req: Pick<IncomingRequest, 'sentAt' | 'expiresAt'>): number {
  const span = (Date.parse(req.expiresAt ?? '') - Date.parse(req.sentAt ?? '')) / 1000
  return Number.isFinite(span) && span > 0 ? span : FALLBACK_WINDOW_SECONDS
}

// ─── Helper functions ───────────────────────────────────
// `moveType`, `homeType`, `vehicleType`, `packingServiceLevel` and every entry
// of `additionalServices` are STORED SLUGS, never labels. Look the label up in
// the catalog; never humanise the slug (catalog conventions §5).
const snakeToCamel = (value: string) => value.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())

const homeTypeLabel = (t: TFunction, value: string | null | undefined): string => {
  // i18n-keys: booking:homeType.apartment.option, booking:homeType.house.option, booking:homeType.office.option, booking:homeType.storage.option, booking:homeType.other.option
  if (!value) return t('common:value.notSpecified.empty')
  return t(`booking:homeType.${snakeToCamel(value)}.option`)
}

const VEHICLE_KEY: Record<string, string> = {
  small_van: 'smallVan',
  medium_truck: 'mediumTruck',
  large_truck: 'largeTruck',
}

const vehicleLabel = (t: TFunction, value: string | null | undefined): string => {
  // i18n-keys: booking:vehicle.smallVan.label, booking:vehicle.mediumTruck.label, booking:vehicle.largeTruck.label, booking:vehicle.multiple.label
  if (!value) return t('common:value.notSpecified.empty')
  return t(`booking:vehicle.${VEHICLE_KEY[value] ?? snakeToCamel(value)}.label`)
}

const packingLabel = (t: TFunction, value: string | null | undefined): string => {
  // i18n-keys: booking:packingLevel.none.option, booking:packingLevel.partial.option, booking:packingLevel.full.option, booking:packingLevel.unpacking.option
  if (!value) return t('common:value.notSpecified.empty')
  return t(`booking:packingLevel.${snakeToCamel(value)}.option`)
}

const SERVICE_KEY: Record<string, string> = {
  disposal_entsorgung: 'disposal',
}

// A standalone row label ("Category: Instant"), not a fragment of a phrase —
// so this one stays a lookup. It is the assembled *sentences* that had to go.
// i18n-keys: moves:moveCategory.instant.label, moves:moveCategory.scheduled.label
const categoryLabel = (t: TFunction, moveCategory: string | null | undefined): string =>
  moveCategory === 'instant' ? t('moves:moveCategory.instant.label') : t('moves:moveCategory.scheduled.label')

const serviceLabel = (t: TFunction, value: string): string =>
  // i18n-keys: booking:services.furnitureDisassembly.option, booking:services.furnitureAssembly.option, booking:services.tvMountRemove.option, booking:services.applianceDisconnect.option, booking:services.applianceConnect.option, booking:services.disposal.option, booking:services.moveoutCleaning.option, booking:services.temporaryStorage.option
  t(`booking:services.${SERVICE_KEY[value] ?? snakeToCamel(value)}.option`)

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return ''
  try {
    const date = new Date(dateStr)
    return formatDateWith(date, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return dateStr
  }
}

const formatDistance = (meters: number | null): string => {
  if (!meters) return ''
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`
  return `${Math.round(meters)} m`
}

const formatDuration = (seconds: number | null): string => {
  if (!seconds) return ''
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.ceil((seconds % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}min`
  return `${minutes} min`
}

const InfoRow = ({ label, value, icon: Icon }: { label: string; value: React.ReactNode; icon?: React.ComponentType<{ className?: string }> }) => (
  <div className="flex items-start gap-3 py-3 border-b border-neutral-100 dark:border-neutral-700 last:border-0">
    {Icon && (
      <div className="mt-0.5 w-5 h-5 text-neutral-400 flex-shrink-0">
        <Icon className="w-5 h-5" />
      </div>
    )}
    <div className="flex-1">
      <p className="text-sm text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="font-medium text-neutral-900 dark:text-neutral-100">{value}</p>
    </div>
  </div>
)

// ─── Alarm sound using inline WAV (reliable across all browsers) ─────────
// Generates a short, urgent two-tone siren WAV and plays it via <audio>.
// Much more reliable than Web Audio API oscillators for autoplay.

let _alarmDataUrl: string | null = null

/** Generate a ~2 s urgent two-tone siren as a WAV data-URL */
function getAlarmDataUrl(): string {
  if (_alarmDataUrl) return _alarmDataUrl

  const sampleRate = 44100
  const duration = 2.0
  const samples = Math.floor(sampleRate * duration)
  const buffer = new ArrayBuffer(44 + samples * 2)
  const dv = new DataView(buffer)

  // ── WAV header ──
  const ws = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i))
  }
  ws(0, 'RIFF')
  dv.setUint32(4, 36 + samples * 2, true)
  ws(8, 'WAVE')
  ws(12, 'fmt ')
  dv.setUint32(16, 16, true) // chunk size
  dv.setUint16(20, 1, true) // PCM
  dv.setUint16(22, 1, true) // mono
  dv.setUint32(24, sampleRate, true)
  dv.setUint32(28, sampleRate * 2, true) // byte rate
  dv.setUint16(32, 2, true) // block align
  dv.setUint16(34, 16, true) // bits per sample
  ws(36, 'data')
  dv.setUint32(40, samples * 2, true)

  // ── Audio data: urgent two-tone siren (880 Hz ↔ 1320 Hz) ──
  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate
    // Alternate between 1320 Hz and 880 Hz every 0.15 s
    const freq = t % 0.3 < 0.15 ? 1320 : 880
    // Fade in/out envelope
    const env = Math.min(1, Math.min(t * 15, (duration - t) * 15))
    // Fundamental + harmonic for richer tone
    const s1 = Math.sin(2 * Math.PI * freq * t) * 0.55
    const s2 = Math.sin(2 * Math.PI * freq * 2 * t) * 0.15
    // Slight pulse modulation for urgency
    const pulse = 0.85 + 0.15 * Math.sin(2 * Math.PI * 8 * t)
    const sample = (s1 + s2) * env * pulse
    dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, sample * 32767)), true)
  }

  // Convert to base64 data URL
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  _alarmDataUrl = 'data:audio/wav;base64,' + btoa(binary)
  return _alarmDataUrl
}

let _alarmAudio: HTMLAudioElement | null = null

function getAlarmAudio(): HTMLAudioElement {
  if (!_alarmAudio) {
    _alarmAudio = new Audio(getAlarmDataUrl())
    _alarmAudio.loop = true
    _alarmAudio.volume = 1.0
  }
  return _alarmAudio
}

// Pre-warm the Audio element on first user interaction so browser
// allows programmatic playback later (Chrome autoplay policy).
if (typeof window !== 'undefined') {
  const warmUp = () => {
    const audio = getAlarmAudio()
    // Play + immediately pause to "unlock" the element
    audio.play().then(() => audio.pause()).catch(() => {})
    audio.currentTime = 0
    window.removeEventListener('click', warmUp)
    window.removeEventListener('touchstart', warmUp)
    window.removeEventListener('keydown', warmUp)
  }
  window.addEventListener('click', warmUp, { once: true })
  window.addEventListener('touchstart', warmUp, { once: true })
  window.addEventListener('keydown', warmUp, { once: true })
}

function createAlarmSound(): { play: () => void; stop: () => void } {
  return {
    play: () => {
      const audio = getAlarmAudio()
      audio.currentTime = 0
      audio.play().catch(() => {})
    },
    stop: () => {
      const audio = getAlarmAudio()
      audio.pause()
      audio.currentTime = 0
    },
  }
}

export default function MoveRequestPopup({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const { user } = useAuth()
  const vehicle = useVehicleReadiness()
  // An offer is priced for this mover's own vehicle (P6 pass 2026-11-29), so
  // that is the vehicle shown; the move's class is the one it was booked with.
  const offerVehicleType = user?.moverDetails?.vehicleType || null

  const moverProfileId = user?.moverDetails?.profileId
  const isVerifiedMover = user?.moverDetails?.verificationStatus === 'verified'
  // Never shown while the fee balance is restricted (plan fees §6); the
  // functions stop broadcasting to them, this covers a request already in flight.
  const feeBlocked = !feeStandingAllowsWork(user?.moverDetails)
  const router = useRouter()
  const [incoming, setIncoming] = useState<IncomingRequest | null>(null)
  const [isAccepting, setIsAccepting] = useState(false)
  const [isDeclining, setIsDeclining] = useState(false)
  const [countdown, setCountdown] = useState<number>(FALLBACK_WINDOW_SECONDS)
  const [showDetails, setShowDetails] = useState(false)
  const timerRef = useRef<NodeJS.Timeout | null>(null)
  const alertRef = useRef<{ play: () => void; stop: () => void } | null>(null)
  const incomingRef = useRef<IncomingRequest | null>(null)
  // True while this mover's Accept or Decline is on its way: the poll then
  // leaves the offer on screen, because its own answer closes it.
  const actingRef = useRef(false)
  // The client is being asked to confirm this mover's higher price (plan pricing/8).
  const [waiting, setWaiting] = useState<WaitingOffer | null>(null)
  const waitingRef = useRef<WaitingOffer | null>(null)
  const [waitingNowMs, setWaitingNowMs] = useState(() => Date.now())
  // How a waiting offer ended without an assignment.
  const [offerNotice, setOfferNotice] = useState<'declined' | 'closed' | null>(null)
  // A move just assigned while the mover may be on another (BACKLOG 16).
  const [queueNoticeMoveId, setQueueNoticeMoveId] = useState<string | null>(null)
  const closeQueueNotice = useCallback(() => setQueueNoticeMoveId(null), [])
  // A client's smaller-crew request (plan crew/3): the negotiation the panel
  // shows, the ones waiting behind it, and the ones this tab already looked at.
  const [crewRequest, setCrewRequest] = useState<{ id: string; explicit: boolean } | null>(null)
  const crewQueueRef = useRef<string[]>([])
  const crewSeenRef = useRef<Set<string>>(new Set())

  // Keep incomingRef in sync
  useEffect(() => { incomingRef.current = incoming }, [incoming])
  useEffect(() => { waitingRef.current = waiting }, [waiting])

  // While the client decides: a countdown, the request re-read every few
  // seconds and on every realtime update, and the outcome as soon as it lands.
  useEffect(() => {
    if (!waiting) return
    let done = false
    const finish = (status: unknown) => {
      if (done) return
      const outcome = offerOutcome(status)
      if (outcome === 'waiting' || outcome === 'open') return
      done = true
      setWaiting(null)
      if (outcome === 'assigned') {
        // The client confirmed: from here it is a normal accept.
        router.push('/active-move')
        setQueueNoticeMoveId(waiting.moveId)
      } else {
        setOfferNotice(outcome)
      }
    }
    const check = async () => {
      // No answer and no sweeper update well past the deadline: stop waiting.
      if (Date.now() > Date.parse(waiting.expiresAt) + WAITING_GRACE_SECONDS * 1000) {
        finish('expired')
        return
      }
      try {
        const doc = await databases.getDocument(DATABASE_ID, MOVE_REQUESTS_COLLECTION, waiting.requestId)
        finish((doc as Models.Document & Record<string, unknown>).status)
      } catch {
        // Unreadable this round; the next poll or the deadline settles it.
      }
    }
    const tick = setInterval(() => setWaitingNowMs(Date.now()), 1000)
    const poll = setInterval(check, WAITING_POLL_MS)
    const unsubscribe = client.subscribe<Models.Document>(
      `databases.${DATABASE_ID}.collections.${MOVE_REQUESTS_COLLECTION}.documents.${waiting.requestId}`,
      (response: RealtimeResponseEvent<Models.Document>) => {
        const doc = response.payload as (Models.Document & Record<string, unknown>) | undefined
        if (doc && doc.$id === waiting.requestId) finish(doc.status)
      },
    )
    return () => {
      done = true
      clearInterval(tick)
      clearInterval(poll)
      unsubscribe()
    }
  }, [waiting, router])

  // Countdown timer + alarm sound
  useEffect(() => {
    if (!incoming || feeBlocked) {
      alertRef.current?.stop()
      return
    }

    // Parse expiry to set countdown
    if (incoming.expiresAt) {
      const expiresMs = new Date(incoming.expiresAt).getTime()
      const nowMs = Date.now()
      const remainingSec = Math.max(0, Math.floor((expiresMs - nowMs) / 1000))
      setCountdown(remainingSec > 0 ? remainingSec : FALLBACK_WINDOW_SECONDS)
    } else {
      setCountdown(FALLBACK_WINDOW_SECONDS)
    }

    // Start alarm sound; it goes quiet after ALARM_SECONDS, the offer stays up.
    alertRef.current = createAlarmSound()
    alertRef.current.play()
    const quietTimer = setTimeout(() => alertRef.current?.stop(), ALARM_SECONDS * 1000)

    timerRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          alertRef.current?.stop()
          setIncoming(null)
          setShowDetails(false)
          return 0
        }
        return prev - 1
      })
    }, 1000)

    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      clearTimeout(quietTimer)
      alertRef.current?.stop()
    }
  }, [incoming, feeBlocked])

  // Fetch full move details via the SERVER API route (uses admin SDK, bypasses permissions)
  const fetchMoveDetails = useCallback(async (moveId: string): Promise<MoveDetails | null> => {
    if (!moveId) return null
    try {
      const res = await fetch(`/api/moves/${moveId}/full`)
      if (!res.ok) {
        console.warn('[MoveRequestPopup] API returned', res.status, 'for move', moveId)
        return null
      }
      const data = await res.json()
      // The API returns { move, mover }. We only need the move.
      return (data.move as MoveDetails) || null
    } catch (err) {
      console.warn('[MoveRequestPopup] Failed to fetch move details:', err)
      return null
    }
  }, [])

  // Subscribe to realtime move_requests
  useEffect(() => {
    console.log('moverProfileId', moverProfileId, 'databaseId', DATABASE_ID, 'requestId', MOVE_REQUESTS_COLLECTION)
    if (!moverProfileId || !DATABASE_ID || !MOVE_REQUESTS_COLLECTION || !isVerifiedMover) return

    // Helper: extract moverProfileId from a doc field (handles string or relationship object)
    const extractMoverProfileId = (field: unknown): string => {
      if (typeof field === 'string') return field
      if (field && typeof field === 'object' && '$id' in (field as Record<string, unknown>)) {
        return (field as Record<string, string>).$id || ''
      }
      return ''
    }

    // Helper: extract moveId from a doc field (handles string or relationship object)
    const extractMoveId = (field: unknown): string => {
      if (typeof field === 'string') return field
      if (field && typeof field === 'object' && '$id' in (field as Record<string, unknown>)) {
        return (field as Record<string, string>).$id || ''
      }
      return ''
    }

    // Check for existing pending requests on mount
    const checkForPendingRequests = async () => {
      const shown = incomingRef.current
      if (shown) {
        // The offer on screen may have stopped being pending elsewhere
        // (accepted in the app, cancelled by the client, sent to the client
        // for a price check): close it rather than leave an offer that can no
        // longer be taken (device pass 2026-11-27, mover app).
        if (actingRef.current) return
        try {
          const current = await databases.getDocument(DATABASE_ID, MOVE_REQUESTS_COLLECTION, shown.requestId)
          const stillShown = incomingRef.current?.requestId === shown.requestId
          if (stillShown && !actingRef.current && (current as Models.Document & Record<string, unknown>).status !== 'pending') {
            alertRef.current?.stop()
            setIncoming(null)
            setShowDetails(false)
          }
        } catch {
          // Unreadable this round; the countdown or the next poll settles it.
        }
        return
      }
      if (waitingRef.current) return // Waiting for a client's answer
      try {
        const res = await databases.listDocuments(
          DATABASE_ID,
          MOVE_REQUESTS_COLLECTION,
          [
            Query.equal('moverProfileId', moverProfileId),
            Query.equal('status', 'pending'),
            Query.orderDesc('$createdAt'),
            Query.limit(1),
          ]
        )
        if (res.total > 0) {
          const doc = res.documents[0] as Models.Document & Record<string, unknown>
          const expiresAt = doc.expiresAt as string | undefined
          if (expiresAt && new Date(expiresAt).getTime() > Date.now()) {
            const moveId = extractMoveId(doc.moveId)
            if (moveId) {
              const move = await fetchMoveDetails(moveId)
              setIncoming({
                requestId: doc.$id,
                moveId,
                expiresAt,
                sentAt: doc.sentAt as string | undefined,
                move,
                offerPayoutCents: doc.offerPayoutCents,
                offerApproachM: doc.offerApproachM,
              })
            }
          }
        }
      } catch (err) {
        console.warn('[MoveRequestPopup] Failed to check existing requests:', err)
      }
    }

    // Check on mount
    checkForPendingRequests()

    // Poll every 5 seconds as a fallback in case Realtime misses events
    const pollIntervalId = setInterval(checkForPendingRequests, 5000)

    // Also subscribe to Realtime for instant notification
    const channel = `databases.${DATABASE_ID}.collections.${MOVE_REQUESTS_COLLECTION}.documents`

    const unsubscribe = client.subscribe<Models.Document>(
      channel,
      async (response: RealtimeResponseEvent<Models.Document>) => {
        const events = response.events || []
        const isCreate = events.some((e) => e.includes('.create'))
        if (!isCreate) return

        const doc = response.payload as Models.Document & Record<string, unknown>
        if (!doc) return

        // Compare moverProfileId — handle both string and relationship object
        const docMoverProfileId = extractMoverProfileId(doc.moverProfileId)
        if (docMoverProfileId !== moverProfileId) return
        if (doc.status !== 'pending') return
        // One thing at a time: the 5 s poll shows this offer once the wait is over.
        if (waitingRef.current) return

        const moveId = extractMoveId(doc.moveId)

        // Fetch the full move details via server API
        const move = await fetchMoveDetails(moveId)

        setIncoming({
          requestId: doc.$id,
          moveId,
          expiresAt: doc.expiresAt as string | undefined,
          sentAt: doc.sentAt as string | undefined,
          move,
          offerPayoutCents: doc.offerPayoutCents,
          offerApproachM: doc.offerApproachM,
        })
      }
    )

    return () => {
      clearInterval(pollIntervalId)
      unsubscribe()
    }
  }, [moverProfileId, isVerifiedMover, fetchMoveDetails])

  // Crew requests: the notification feed is the only way in (the mover cannot
  // read the unassigned move). Checked on mount, on returning to the tab, every
  // 15 s (every 4 s while a client is deciding on this mover's price), and at
  // once from the bell.
  const showCrewRequest = useCallback((id: string, explicit: boolean) => {
    crewSeenRef.current.add(id)
    setCrewRequest((cur) => {
      if (!cur) return { id, explicit }
      if (cur.id !== id && !crewQueueRef.current.includes(id)) crewQueueRef.current.push(id)
      return cur
    })
  }, [])
  const closeCrewRequest = useCallback(() => {
    const next = crewQueueRef.current.shift()
    setCrewRequest(next ? { id: next, explicit: false } : null)
  }, [])
  const crewAccepted = useCallback(
    (moveId: string) => {
      setWaiting(null)
      router.push('/active-move')
      setQueueNoticeMoveId(moveId)
    },
    [router],
  )
  const crewClientDeadline = useCallback((moveId: string, iso: string) => {
    setWaiting((w) => {
      if (!w || w.moveId !== moveId) return w
      const later = laterDeadline(w.expiresAt, iso)
      return later && later !== w.expiresAt ? { ...w, expiresAt: later } : w
    })
  }, [])
  useEffect(() => onCrewRequestOpen((id) => showCrewRequest(id, true)), [showCrewRequest])
  const isWaiting = waiting !== null
  useEffect(() => {
    if (!moverProfileId || !isVerifiedMover) return
    let cancelled = false
    const check = async () => {
      try {
        const nowMs = Date.now()
        const res = await fetch(crewRequestsUrl(nowMs), { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const json = (await res.json()) as { documents?: { $id: string; $createdAt: string; type?: string; data?: unknown }[] }
        if (cancelled) return
        for (const id of newCrewRequestIds(json.documents ?? [], crewSeenRef.current, nowMs)) showCrewRequest(id, false)
      } catch {
        // The next round catches up.
      }
    }
    void check()
    const poll = setInterval(check, isWaiting ? CREW_REQUEST_POLL_WAITING_MS : CREW_REQUEST_POLL_MS)
    const onFocus = () => {
      if (document.visibilityState === 'visible') void check()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      cancelled = true
      clearInterval(poll)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [moverProfileId, isVerifiedMover, isWaiting, showCrewRequest])

  const handleAccept = useCallback(async () => {
    if (!incoming) return
    actingRef.current = true
    try {
      setIsAccepting(true)
      alertRef.current?.stop()
      const res = await fetch('/api/mover/accept-move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...installHeaders() },
        body: JSON.stringify({
          requestId: incoming.requestId,
          moveId: incoming.moveId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.awaitingClient === true) {
        // This mover's price is higher than the one the client agreed to, so
        // nothing is assigned yet: the client is asked first (plan pricing/8).
        // Clearing `incoming` stops the alarm and the offer countdown.
        setWaitingNowMs(Date.now())
        setWaiting({
          requestId: incoming.requestId,
          moveId: incoming.moveId,
          expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : new Date().toISOString(),
          total: typeof data.total === 'number' ? data.total : null,
          currency: moveCurrency(incoming.move),
          reason: readPriceRiseReason(data.reason),
        })
        setIncoming(null)
        setShowDetails(false)
      } else if (res.ok) {
        setIncoming(null)
        setShowDetails(false)
        router.push('/active-move')
        setQueueNoticeMoveId(incoming.moveId)
      } else if (data.alreadyTaken === true) {
        // Another mover's price is already with the client: this offer is gone.
        setIncoming(null)
        setShowDetails(false)
        setOfferNotice('closed')
      } else {
        alert(data.error || t('errors:mover.acceptFailed.error'))
      }
    } catch {
      alert(t('errors:network.generic.error'))
    } finally {
      actingRef.current = false
      setIsAccepting(false)
    }
  }, [incoming, router, t])

  const handleDecline = useCallback(async () => {
    if (!incoming) return
    actingRef.current = true
    try {
      setIsDeclining(true)
      alertRef.current?.stop()
      await fetch('/api/mover/decline-move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: incoming.requestId }),
      }).catch(() => {})
      setIncoming(null)
      setShowDetails(false)
    } finally {
      actingRef.current = false
      setIsDeclining(false)
    }
  }, [incoming])

  const renderPopup = () => {
    if (!incoming || feeBlocked) return null

    const move = incoming.move
    // The crew this mover must bring (the minimum crew) and the client's extra
    // helpers, from the stored quote (BACKLOG 27, plan crew/2). Without a quote,
    // the total charged crew as before ("driver + N helpers", no +1).
    const myCrew = user?.moverDetails?.crewSize ?? null
    // A smaller crew's offer (plan crew/3): only sent once the short-crew
    // fallback is active; it says so instead of asking for the minimum crew.
    const shortJob = shortCrewJob(move, myCrew)
    const crewLines = shortJob ? [] : move ? offerCrewLines(t, move) : []
    const crewText = shortJob
      ? shortCrewJobLine(t, shortJob, moveCurrency(move))
      : crewLines.length > 0
        ? crewLines.join('. ')
        : move
          ? crewLabel(t, move)
          : null

    // Build gallery images from the move
    const galleryImages: string[] = []
    const coverUrl = movePhotoUrl(move?.coverPhotoId, incoming.moveId)
    if (coverUrl) galleryImages.push(coverUrl)
    if (move?.galleryPhotoIds) {
      move.galleryPhotoIds.forEach((id) => {
        const url = movePhotoUrl(id, incoming.moveId)
        if (url) galleryImages.push(url)
      })
    }

    // What this offer pays this mover when it carries its own price; otherwise
    // the move's stored price, as before.
    const payout = offerPayout(incoming)
    const approachKm = offerApproachKm(incoming)
    // The offer's payout is priced for this mover's crew; without one, the
    // stored quote billed for the crew, else the stored price as before.
    const earnings =
      payout ??
      (shortJob ? shortJob.payout : null) ??
      (move ? netAtCrew(move, myCrew) : null) ??
      (move?.estimatedPrice != null ? move.estimatedPrice : null)
    const earningsAtCrew =
      earnings !== null && myCrew !== null && move && (shortJob !== null || offerCrewLines(t, move).length > 0)
        ? t('booking:pricing.moverCrew.netAtYourCrew', { amount: formatMoney(earnings, { currency: moveCurrency(move) }), crew: myCrew })
        : null
    // The offer is in the move's own currency (plan currency/0).
    const currency = moveCurrency(move)
    const offerNote =
      payout !== null ? (
        <p className="mt-1 text-xs text-green-700/90 dark:text-green-300/90">
          {approachKm !== null && (
            <span className="font-medium">
              {t('web:mover.request.offer.distanceToPickup.label', { distance: formatDistanceKm(approachKm) })}
              {'. '}
            </span>
          )}
          {t('web:mover.request.offer.includesDrive.helper')}
        </p>
      ) : null

    const pickupDisplay =
      move?.pickupStreetAddress || move?.pickupLocation?.split(',')[0] || t('booking:map.pickup.placeholder')
    const dropoffDisplay =
      move?.dropoffStreetAddress || move?.dropoffLocation?.split(',')[0] || t('booking:map.dropoff.placeholder')

    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200">
      {/* Pulsing border effect for urgency */}
      <div className="w-full max-w-md animate-in zoom-in-95 duration-300">
        <div className="bg-white dark:bg-neutral-800 rounded-3xl overflow-hidden shadow-2xl ring-2 ring-red-500/50 animate-pulse-ring">

          {/* Header with countdown — red gradient for urgency */}
          <div className="relative bg-gradient-to-br from-red-500 via-red-600 to-orange-500 p-5 text-white">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center animate-bounce">
                  <TruckIcon className="w-5 h-5" />
                </div>
                <div>
                  <span className="font-bold text-lg block leading-tight">{t('web:mover.request.title')}</span>
                  <span className="text-xs opacity-80">
                    {requestCategoryAndType(t, move?.moveCategory, move?.moveType)}
                  </span>
                </div>
              </div>
              <button
                onClick={handleDecline}
                className="p-1.5 rounded-full bg-white/20 hover:bg-white/30 transition-colors"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Countdown */}
            <div className="flex items-center gap-2 mt-3">
              <ClockIcon className="w-4 h-4 opacity-80" />
              <span className="text-sm opacity-90">
                <Trans
                  i18nKey="web:mover.request.respondWithin.label"
                  values={{ seconds: formatSeconds(countdown) }}
                  components={{ 1: <span className="font-bold text-lg" /> }}
                />
              </span>
            </div>

            {/* Progress bar */}
            <div className="mt-2 h-1.5 bg-white/30 rounded-full overflow-hidden">
              <div
                className="h-full bg-white rounded-full transition-all duration-1000 ease-linear"
                style={{ width: `${Math.min(100, (countdown / (incoming ? offerWindowSeconds(incoming) : FALLBACK_WINDOW_SECONDS)) * 100)}%` }}
              />
            </div>
          </div>

          {/* Gallery / Cover Photo — GallerySlider like MoveCard */}
          {galleryImages.length > 0 && (
            <div className="relative">
              <GallerySlider
                galleryImgs={galleryImages}
                ratioClass="aspect-w-16 aspect-h-9"
                href="#"
                imageClass="rounded-none"
                galleryClass="rounded-none"
                navigation={galleryImages.length > 1}
              />
              {/* Photo count badge */}
              <div className="absolute top-2 right-2 z-10 bg-black/50 backdrop-blur-sm text-white text-xs px-2 py-0.5 rounded-full">
                {t('booking:photos.photoCount', { count: galleryImages.length })}
              </div>
            </div>
          )}

          {/* Move Details — styled like MoveCard */}
          <div className="p-4 space-y-3">
            {/* Route */}
            <div className="space-y-2">
              <div className="flex items-start gap-3">
                <div className="mt-1.5 w-2.5 h-2.5 rounded-full bg-green-500 shrink-0 ring-2 ring-green-500/30" />
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-neutral-400">{t('booking:field.pickup.label')}</p>
                  <p className="text-sm font-semibold text-neutral-900 dark:text-white truncate">
                    {pickupDisplay}
                  </p>
                </div>
              </div>
              <div className="ml-1 w-px h-2 bg-neutral-300 dark:bg-neutral-600" />
              <div className="flex items-start gap-3">
                <div className="mt-1.5 w-2.5 h-2.5 rounded-full bg-red-500 shrink-0 ring-2 ring-red-500/30" />
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-neutral-400">{t('booking:field.dropoff.label')}</p>
                  <p className="text-sm font-semibold text-neutral-900 dark:text-white truncate">
                    {dropoffDisplay}
                  </p>
                </div>
              </div>
            </div>

            {/* Info chips row */}
            <div className="flex flex-wrap gap-1.5">
              {move?.moveDate && (
                <span className="text-xs px-2 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full">
                  {formatDate(move.moveDate)}
                </span>
              )}
              {move?.homeType && (
                <span className="text-xs px-2 py-1 bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-300 rounded-full font-medium">
                  {homeTypeLabel(t, move.homeType)}
                </span>
              )}
              {move?.totalItemCount && move.totalItemCount > 0 && (
                <span className="text-xs px-2 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full flex items-center gap-1">
                  <CubeIcon className="w-3 h-3" />
                  {t('moves:itemCount', { count: move.totalItemCount })}
                </span>
              )}
              {crewText && (
                <span className="text-xs px-2 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full flex items-center gap-1">
                  <UserGroupIcon className="w-3 h-3" />
                  {crewText}
                </span>
              )}
              {(offerVehicleType || move?.vehicleType) && (
                <span className="text-xs px-2 py-1 bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 rounded-full flex items-center gap-1">
                  <TruckIcon className="w-3 h-3" />
                  {vehicleLabel(t, offerVehicleType || move?.vehicleType)}
                </span>
              )}
            </div>

            {/* Route distance + duration */}
            {(move?.routeDistanceMeters || move?.routeDurationSeconds) && (
              <div className="flex items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
                {move.routeDistanceMeters && (
                  <span className="flex items-center gap-1">
                    <MapPinIcon className="w-3.5 h-3.5" />
                    {formatDistance(move.routeDistanceMeters)}
                  </span>
                )}
                {move.routeDurationSeconds && (
                  <span className="flex items-center gap-1">
                    <ClockIcon className="w-3.5 h-3.5" />
                    ~{formatDuration(move.routeDurationSeconds)}
                  </span>
                )}
              </div>
            )}

            {/* Additional services */}
            {move?.additionalServices && move.additionalServices.length > 0 && (
              <div className="text-xs text-neutral-500 dark:text-neutral-400">
                {t('web:mover.request.services.label', {
                  list: move.additionalServices.map((sv) => serviceLabel(t, sv)).join(', '),
                })}
              </div>
            )}

            {/* Price — prominent. An offer that carries its own price (plan
                pricing/8) shows what THIS mover earns, drive to the pickup included. */}
            {earnings !== null && earnings > 0 && (
              <div className="p-3 bg-green-50 dark:bg-green-900/20 rounded-xl border border-green-200 dark:border-green-800">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-green-700 dark:text-green-300">{t('web:mover.request.earnings.label')}</span>
                  <span className="text-2xl font-bold text-green-700 dark:text-green-300">
                    {formatMoney(earnings, { compact: true, currency })}
                  </span>
                </div>
                {earningsAtCrew && <p className="mt-1 text-xs text-green-700/90 dark:text-green-300/90">{earningsAtCrew}</p>}
                {offerNote}
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="px-4 pb-4 space-y-3">
            {/* View Details button */}
            {move && (
              <button
                onClick={() => setShowDetails(true)}
                className="flex items-center justify-center gap-2 w-full py-2.5 text-sm font-medium text-primary-600 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/20 rounded-xl transition-colors"
              >
                <EyeIcon className="w-4 h-4" />
                {t('web:mover.request.viewDetails.cta')}
              </button>
            )}
            {/* Not service-ready: the accept gate would refuse (403), so say why
                and where to fix it. Declining stays available. */}
            {vehicle.restricted && (
              <VehicleStatusBanner state={vehicle.state} ownedVehicleId={user?.moverDetails?.ownedVehicleId ?? null} className="mb-3 rounded-xl border" />
            )}
            <div className="flex gap-3">
            <button
              onClick={handleDecline}
              disabled={isDeclining}
              className="flex-1 py-3 px-4 rounded-xl border-2 border-neutral-300 dark:border-neutral-600 text-neutral-700 dark:text-neutral-300 font-semibold text-sm hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50"
            >
              {isDeclining ? t('common:state.declining.label') : t('common:action.decline.cta')}
            </button>
            <button
              onClick={handleAccept}
              disabled={isAccepting || vehicle.restricted}
              className="flex-[2] py-3 px-4 rounded-xl bg-green-600 hover:bg-green-700 text-white font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-lg shadow-green-600/30"
            >
              {isAccepting ? (
                t('common:state.accepting.label')
              ) : (
                <>
                  <CheckIcon className="w-5 h-5" />
                  {t('web:mover.acceptMove.cta')}
                </>
              )}
            </button>
            </div>
          </div>
        </div>
      </div>

      {/* ── Full Details Overlay ─────────────────────────── */}
      {showDetails && move && (
        <div className="fixed inset-0 z-[101] flex flex-col bg-neutral-50 dark:bg-neutral-900 animate-in slide-in-from-right duration-200">
          {/* Sticky header */}
          <div className="sticky top-0 z-10 border-b border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900">
            <div className="max-w-6xl mx-auto px-4 lg:px-8 py-3 flex items-center gap-3">
              <button
                onClick={() => setShowDetails(false)}
                className="p-1.5 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <ArrowLeftIcon className="w-5 h-5 text-neutral-700 dark:text-neutral-300" />
              </button>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-neutral-900 dark:text-white truncate">{t('moves:detail.moveDetails.title')}</p>
                <p className="text-xs text-neutral-500">
                  <Trans
                    i18nKey="web:mover.request.respondWithin.label"
                    values={{ seconds: formatSeconds(countdown) }}
                    components={{ 1: <span className="font-bold text-red-500" /> }}
                  />
                </p>
              </div>
              <button
                onClick={() => setShowDetails(false)}
                className="p-1.5 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <XMarkIcon className="w-5 h-5 text-neutral-500" />
              </button>
            </div>
          </div>

          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-6xl mx-auto px-4 lg:px-8 pb-24 lg:pb-32 pt-6 lg:pt-10">

              {/* Header — route title + earnings */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-8">
                <div className="flex-1">
                  <h1 className="text-2xl lg:text-3xl font-semibold text-neutral-900 dark:text-neutral-100">
                    {pickupDisplay.split(',')[0]} &rarr; {dropoffDisplay.split(',')[0]}
                  </h1>
                  <p className="text-neutral-500 dark:text-neutral-400 mt-1">
                    {/* One whole phrase per (type, category) pair — see
                        `lib/move-subtitle.ts`. `formatDate` already returns ''
                        for a null date, so the date branch is inside. */}
                    {moveSubtitle(t, move.moveType, move.moveCategory, formatDate(move.moveDate))}
                  </p>
                </div>
                {earnings !== null && earnings > 0 && (
                  <div className="text-right">
                    <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('web:mover.earnings.label')}</p>
                    <p className="text-3xl font-bold text-green-600 dark:text-green-400">
                      {formatMoney(earnings, { compact: true, currency })}
                    </p>
                  </div>
                )}
              </div>

              {/* Gallery */}
              {galleryImages.length > 0 && (
                <div className="grid grid-cols-4 gap-2 rounded-2xl overflow-hidden mb-10">
                  <div className="col-span-4 sm:col-span-2 sm:row-span-2 relative aspect-[4/3]">
                    <img src={galleryImages[0]} alt={t('booking:photos.item.a11y')} className="w-full h-full object-cover" />
                  </div>
                  {galleryImages.slice(1, 5).map((img, i) => (
                    <div key={i} className="hidden sm:block relative aspect-[4/3]">
                      <img src={img} alt={t('booking:photos.itemNumbered.a11y', { n: i + 2 })} className="w-full h-full object-cover" />
                    </div>
                  ))}
                </div>
              )}

              {/* Main grid — 2/3 details + 1/3 sidebar on lg */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                {/* Left column - Details */}
                <div className="lg:col-span-2 space-y-8">
                  {/* Locations */}
                  <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 shadow-sm">
                    <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">{t('booking:location.section.title')}</h2>
                    <div className="space-y-4">
                      <div className="flex items-start gap-3">
                        <div className="mt-1 w-8 h-8 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center flex-shrink-0">
                          <MapPinIcon className="w-4 h-4 text-green-600" />
                        </div>
                        <div>
                          <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('booking:field.pickup.label')}</p>
                          <p className="font-medium text-neutral-900 dark:text-neutral-100">{pickupDisplay}</p>
                        </div>
                      </div>
                      <div className="ml-4 border-l-2 border-dashed border-neutral-200 dark:border-neutral-700 h-4" />
                      <div className="flex items-start gap-3">
                        <div className="mt-1 w-8 h-8 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center flex-shrink-0">
                          <MapPinIcon className="w-4 h-4 text-red-600" />
                        </div>
                        <div>
                          <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('booking:field.dropoff.label')}</p>
                          <p className="font-medium text-neutral-900 dark:text-neutral-100">{dropoffDisplay}</p>
                        </div>
                      </div>
                    </div>
                    {(move.routeDistanceMeters || move.routeDurationSeconds) && (
                      <div className="flex items-center gap-4 mt-4 pt-3 border-t border-neutral-100 dark:border-neutral-700 text-sm text-neutral-500 dark:text-neutral-400">
                        {move.routeDistanceMeters && (
                          <span className="flex items-center gap-1.5">
                            <MapPinIcon className="w-4 h-4" />
                            {formatDistance(move.routeDistanceMeters)}
                          </span>
                        )}
                        {move.routeDurationSeconds && (
                          <span className="flex items-center gap-1.5">
                            <ClockIcon className="w-4 h-4" />
                            ~{formatDuration(move.routeDurationSeconds)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Move Details */}
                  <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 shadow-sm">
                    <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">{t('moves:detail.moveDetails.title')}</h2>
                    <InfoRow
                      icon={TruckIcon}
                      label={t('booking:field.moveType.label')}
                      value={moveTypeAndCategoryValue(t, move.moveType, move.moveCategory)}
                    />
                    {move.moveDate && <InfoRow icon={CalendarIcon} label={t('booking:field.moveDate.label')} value={formatDate(move.moveDate)} />}
                    {move.homeType && <InfoRow icon={HomeIcon} label={t('booking:field.homeType.label')} value={homeTypeLabel(t, move.homeType)} />}
                    {move.totalItemCount != null && move.totalItemCount > 0 && (
                      <InfoRow icon={CubeIcon} label={t('booking:field.items.label')} value={t('moves:itemCount', { count: move.totalItemCount })} />
                    )}
                    {move.totalWeightKg != null && move.totalWeightKg > 0 && (
                      <InfoRow icon={CubeIcon} label={t('booking:field.weight.label')} value={formatWeightKg(move.totalWeightKg)} />
                    )}
                    {(offerVehicleType || move.vehicleType) && <InfoRow icon={TruckIcon} label={t('booking:field.vehicle.label')} value={vehicleLabel(t, offerVehicleType || move.vehicleType)} />}
                    {crewText && <InfoRow icon={UserGroupIcon} label={t('booking:field.crew.label')} value={crewText} />}
                  </div>

                  {/* Services */}
                  {(move.packingServiceLevel || (move.additionalServices && move.additionalServices.length > 0)) && (
                    <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 shadow-sm">
                      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">{t('booking:services.section.title')}</h2>
                      {move.packingServiceLevel && (
                        <InfoRow icon={CheckCircleIcon} label={t('booking:field.packingService.label')} value={packingLabel(t, move.packingServiceLevel)} />
                      )}
                      {move.additionalServices && move.additionalServices.length > 0 && (
                        <InfoRow
                          label={t('booking:services.additional.label')}
                          value={move.additionalServices.map((sv) => serviceLabel(t, sv)).join(', ')}
                        />
                      )}
                    </div>
                  )}

                  {/* Photos grid (if more than shown in header gallery) */}
                  {galleryImages.length > 5 && (
                    <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 shadow-sm">
                      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">{t('booking:photos.all.title')}</h2>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {galleryImages.map((url, i) => (
                          <div key={i} className="relative aspect-[4/3] rounded-xl overflow-hidden bg-neutral-100 dark:bg-neutral-700">
                            <img src={url} alt={t('booking:photos.itemNumbered.a11y', { n: i + 1 })} className="w-full h-full object-cover" />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Right sidebar — Earnings summary & Client */}
                <div className="space-y-6">
                  {/* Earnings Summary */}
                  <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 shadow-sm sticky top-24">
                    <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">
                      {t('moves:summary.title')}
                    </h3>
                    <div className="space-y-2 text-sm">
                      {move.moveDate && (
                        <div className="flex justify-between">
                          <span className="text-neutral-500 dark:text-neutral-400">{t('booking:field.moveDate.label')}</span>
                          <span className="font-medium text-neutral-900 dark:text-neutral-100">{formatDate(move.moveDate)}</span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span className="text-neutral-500 dark:text-neutral-400">{t('moves:detail.category.label')}</span>
                        <span className="font-medium text-neutral-900 dark:text-neutral-100">{categoryLabel(t, move.moveCategory)}</span>
                      </div>
                      {move.totalItemCount != null && move.totalItemCount > 0 && (
                        <div className="flex justify-between">
                          <span className="text-neutral-500 dark:text-neutral-400">{t('booking:field.items.label')}</span>
                          <span className="font-medium text-neutral-900 dark:text-neutral-100">{t('moves:itemCount', { count: move.totalItemCount })}</span>
                        </div>
                      )}
                      {(move.routeDistanceMeters || move.routeDurationSeconds) && (
                        <div className="flex justify-between">
                          <span className="text-neutral-500 dark:text-neutral-400">{t('moves:detail.distance.label')}</span>
                          <span className="font-medium text-neutral-900 dark:text-neutral-100">
                            {move.routeDistanceMeters ? formatDistance(move.routeDistanceMeters) : ''}
                            {move.routeDistanceMeters && move.routeDurationSeconds ? ' · ' : ''}
                            {move.routeDurationSeconds ? `~${formatDuration(move.routeDurationSeconds)}` : ''}
                          </span>
                        </div>
                      )}
                      <div className="my-4 border-t border-neutral-100 dark:border-neutral-700" />
                      <div className="flex justify-between text-base">
                        <span className="font-semibold text-neutral-900 dark:text-neutral-100">{t('web:mover.earnings.label')}</span>
                        <span className="font-bold text-green-600 dark:text-green-400">
                          {formatMoney(earnings ?? 0, { compact: true, currency })}
                        </span>
                      </div>
                      {offerNote}
                    </div>
                  </div>

                  {/* Client Info */}
                  {move.contactFullName && (
                    <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 shadow-sm">
                      <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4">{t('moves:detail.client.title')}</h3>
                      <InfoRow label={t('booking:field.name.label')} value={move.contactFullName} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Sticky bottom action bar */}
          <div className="sticky bottom-0 border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900">
            {vehicle.restricted && <VehicleStatusBanner state={vehicle.state} ownedVehicleId={user?.moverDetails?.ownedVehicleId ?? null} />}
            <div className="max-w-6xl mx-auto px-4 lg:px-8 py-3 flex gap-3">
              <button
                onClick={() => { setShowDetails(false); handleDecline() }}
                disabled={isDeclining}
                className="flex-1 py-3 px-4 rounded-xl border-2 border-neutral-300 dark:border-neutral-600 text-neutral-700 dark:text-neutral-300 font-semibold text-sm hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50"
              >
                {t('common:action.decline.cta')}
              </button>
              <button
                onClick={() => { setShowDetails(false); handleAccept() }}
                disabled={isAccepting || vehicle.restricted}
                className="flex-[2] py-3 px-4 rounded-xl bg-green-600 hover:bg-green-700 text-white font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-lg shadow-green-600/30"
              >
                <CheckIcon className="w-5 h-5" />
                {t('web:mover.acceptMove.cta')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSS animation for the pulsing ring */}
        <style>{`
          @keyframes pulse-ring {
            0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.4); }
            50% { box-shadow: 0 0 0 8px rgba(239, 68, 68, 0); }
          }
          .animate-pulse-ring {
            animation: pulse-ring 2s ease-in-out infinite;
          }
        `}</style>
      </div>
    )
  }

  /** The client is deciding on this mover's price: nothing is assigned yet. */
  const renderWaiting = () => {
    if (!waiting) return null
    const left = Math.max(0, Math.ceil((Date.parse(waiting.expiresAt) - waitingNowMs) / 1000))
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="offer-waiting-title">
        <div className="w-full max-w-md bg-white dark:bg-neutral-800 rounded-3xl overflow-hidden shadow-2xl">
          <div className="bg-amber-500 p-5 text-white">
            <div className="flex items-center gap-2">
              <ClockIcon className="w-6 h-6" />
              <h2 id="offer-waiting-title" className="font-bold text-lg">{t('web:mover.request.offer.waiting.title')}</h2>
            </div>
            <p className="mt-2 text-sm font-medium tabular-nums" aria-live="polite">
              {t('web:mover.request.offer.waiting.countdown.label', { time: formatCountdown(left) })}
            </p>
          </div>
          <div className="p-5 space-y-3">
            <p className="text-sm text-neutral-700 dark:text-neutral-200">
              {t(moverWaitingBodyKey(waiting.reason), { amount: formatMoney(waiting.total, { currency: waiting.currency }) })}
            </p>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">{t('web:mover.request.offer.waiting.helper')}</p>
          </div>
        </div>
      </div>
    )
  }

  /** The offer ended without an assignment: say so at once. */
  const renderOfferNotice = () => {
    if (!offerNotice || waiting) return null
    // i18n-keys: web:mover.request.offer.declined.title, web:mover.request.offer.declined.body, web:mover.request.offer.closed.title, web:mover.request.offer.closed.body
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="offer-notice-title">
        <div className="w-full max-w-md bg-white dark:bg-neutral-800 rounded-3xl p-6 shadow-2xl space-y-3">
          <h2 id="offer-notice-title" className="text-lg font-bold text-neutral-900 dark:text-white">
            {t(`web:mover.request.offer.${offerNotice}.title`)}
          </h2>
          <p className="text-sm text-neutral-700 dark:text-neutral-200">{t(`web:mover.request.offer.${offerNotice}.body`)}</p>
          <button
            type="button"
            onClick={() => setOfferNotice(null)}
            className="w-full py-3 px-4 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm transition-colors"
          >
            {t('common:action.ok.cta')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      {children}
      {renderPopup()}
      {renderWaiting()}
      {renderOfferNotice()}
      {crewRequest && (
        <CrewRequestPanel
          key={crewRequest.id}
          negotiationId={crewRequest.id}
          explicit={crewRequest.explicit}
          onClose={closeCrewRequest}
          onAccepted={crewAccepted}
          onClientDeadline={crewClientDeadline}
        />
      )}
      {queueNoticeMoveId && <QueueNoticeOffer key={queueNoticeMoveId} moveId={queueNoticeMoveId} onDone={closeQueueNotice} />}
    </>
  )
}
