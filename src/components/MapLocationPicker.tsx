'use client'

import { reverseGeocodeBest } from '@/lib/reverse-geocode'
import { countryCodeFromFeature } from '@/lib/moveCountry'
import { composeAddressLabel, dedupeLabelSegments } from '@/lib/address-label'
import { useCallback, useEffect, useRef, useState } from 'react'
import mapboxgl from 'mapbox-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import { Cancel01Icon, Location01Icon, Navigation03Icon, Tick01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import clsx from 'clsx'
import ButtonPrimary from '@/shared/ButtonPrimary'
import { mapboxLanguage } from '@/lib/mapbox-language'
import { useTranslation } from 'react-i18next'

mapboxgl.accessToken = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN || ''

export interface PickedLocation {
  id: string
  name: string
  fullAddress: string
  coordinates: {
    latitude: number
    longitude: number
  }
  /** ISO2 from the geocoder's country context (plan wave-2026-10/4 C2); null when absent. */
  countryCode?: string | null
}

interface MapLocationPickerProps {
  open: boolean
  onClose: () => void
  onSelect: (location: PickedLocation) => void
  initialCoordinates?: { latitude: number; longitude: number } | null
  label?: string
}

// ─── Mapbox geocoding helpers ────────────────────────────────
const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN || ''

async function forwardGeocode(
  query: string,
  proximity?: { latitude: number; longitude: number } | null
): Promise<PickedLocation[]> {
  if (!query || query.length < 2 || !MAPBOX_TOKEN) return []
  try {
    const params: Record<string, string> = {
      q: query,
      access_token: MAPBOX_TOKEN,
      autocomplete: 'true',
      types: 'address,street,postcode,neighborhood,locality,place,district,region,country',
      limit: '8',
      language: mapboxLanguage(),
    }
    if (proximity) params.proximity = `${proximity.longitude},${proximity.latitude}`

    const res = await fetch(
      `https://api.mapbox.com/search/geocode/v6/forward?` +
        new URLSearchParams(params)
    )
    if (!res.ok) return []
    const data = await res.json()
    return (data.features || []).map((f: any) => {
      const props = f.properties || {}
      return {
        id: props.mapbox_id || f.id,
        name: props.name_preferred || props.name || '',
        fullAddress: dedupeLabelSegments(props.full_address || props.place_formatted || props.name || ''),
        coordinates: {
          latitude: props.coordinates?.latitude ?? f.geometry?.coordinates?.[1],
          longitude: props.coordinates?.longitude ?? f.geometry?.coordinates?.[0],
        },
        countryCode: countryCodeFromFeature(f),
      }
    })
  } catch {
    return []
  }
}

/** Reverse-geocode a coordinate to the most specific place at it (not the
 *  enclosing city — see src/lib/reverse-geocode.ts for why). */
async function reverseGeocode(lat: number, lng: number): Promise<PickedLocation | null> {
  const hit = await reverseGeocodeBest(lat, lng, MAPBOX_TOKEN)
  if (!hit) return null
  return {
    id: hit.id,
    name: hit.name,
    fullAddress: hit.fullAddress,
    coordinates: { latitude: lat, longitude: lng },
    countryCode: hit.countryCode ?? null,
  }
}

// ─────────────────────────────────────────────────────────────
const MapLocationPicker = ({ open, onClose, onSelect, initialCoordinates, label }: MapLocationPickerProps) => {
  const { t } = useTranslation()
  const heading = label ?? t('booking:mapPicker.default.title')

  // ── refs ───────────────────────────────────────────────────
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<mapboxgl.Map | null>(null)
  const markerRef = useRef<mapboxgl.Marker | null>(null)
  const debounceRef = useRef<NodeJS.Timeout | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // ── state ──────────────────────────────────────────────────
  const [mapReady, setMapReady] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PickedLocation[]>([])
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<PickedLocation | null>(null)
  const [reverseLoading, setReverseLoading] = useState(false)
  const [userCoords, setUserCoords] = useState<{ latitude: number; longitude: number } | null>(null)

  const proximity = initialCoordinates || userCoords

  // ── get user coords once ───────────────────────────────────
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return
    navigator.geolocation.getCurrentPosition(
      (p) => setUserCoords({ latitude: p.coords.latitude, longitude: p.coords.longitude }),
      () => {},
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300_000 }
    )
  }, [])

  // ── create / destroy map when open toggles ─────────────────
  useEffect(() => {
    if (!open) {
      // Tear down
      markerRef.current?.remove()
      markerRef.current = null
      mapRef.current?.remove()
      mapRef.current = null
      setMapReady(false)
      return
    }

    // Wait for the CSS translate-y transition to finish (200ms) + extra buffer
    // so the container has its full layout dimensions before Mapbox reads them.
    const timerId = setTimeout(() => {
      const el = mapContainerRef.current
      if (!el || mapRef.current) return

      const center: [number, number] = initialCoordinates
        ? [initialCoordinates.longitude, initialCoordinates.latitude]
        : userCoords
          ? [userCoords.longitude, userCoords.latitude]
          : [13.405, 52.52]

      const m = new mapboxgl.Map({
        container: el,
        style: 'mapbox://styles/mapbox/streets-v12',
        center,
        zoom: 14,
      })

      m.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'bottom-right')

      m.on('load', () => {
        setMapReady(true)
        // Resize immediately on load
        m.resize()
        // Extra resize after a short delay in case the browser hasn't
        // fully painted the flex layout yet
        setTimeout(() => m.resize(), 100)
        setTimeout(() => m.resize(), 400)

        // Reposition the default controls to vertical center-right
        const bottomRight = el.querySelector('.mapboxgl-ctrl-bottom-right') as HTMLElement | null
        if (bottomRight) {
          bottomRight.style.top = '50%'
          bottomRight.style.bottom = 'auto'
          bottomRight.style.transform = 'translateY(-50%)'
        }
      })

      // Click to pick a location
      m.on('click', async (e) => {
        const { lng, lat } = e.lngLat
        placePin(lat, lng)
        setReverseLoading(true)
        const loc = await reverseGeocode(lat, lng)
        setReverseLoading(false)
        const resolved: PickedLocation = loc || {
          id: `pin-${Date.now()}`,
          name: t('booking:mapPicker.selected.label'),
          fullAddress: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
          coordinates: { latitude: lat, longitude: lng },
        }
        setPicked(resolved)
        setQuery(composeAddressLabel(resolved.name, resolved.fullAddress))
        setResults([])
      })

      mapRef.current = m
    }, 350)

    return () => clearTimeout(timerId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, t])

  // ── place initial marker after map ready ───────────────────
  useEffect(() => {
    if (mapReady && initialCoordinates) {
      placePin(initialCoordinates.latitude, initialCoordinates.longitude)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, initialCoordinates])

  // ── reset form when picker opens ───────────────────────────
  useEffect(() => {
    if (open) {
      setQuery('')
      setResults([])
      setPicked(null)
      setReverseLoading(false)
      setTimeout(() => inputRef.current?.focus(), 250)
    }
  }, [open])

  // ── cleanup debounce ───────────────────────────────────────
  useEffect(() => () => { if (debounceRef.current) clearTimeout(debounceRef.current) }, [])

  // ── marker helper (inline styles so Tailwind purge doesn't matter) ──
  const placePin = useCallback((lat: number, lng: number) => {
    const m = mapRef.current
    if (!m) return
    markerRef.current?.remove()
    const el = document.createElement('div')
    el.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center">
        <div style="background:#111827;border-radius:9999px;padding:8px;box-shadow:0 2px 8px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="10" r="3"/><path d="M12 2a8 8 0 0 0-8 8c0 1.892.402 3.13 1.5 4.5L12 22l6.5-7.5c1.098-1.37 1.5-2.608 1.5-4.5a8 8 0 0 0-8-8Z"/></svg>
        </div>
      </div>`
    markerRef.current = new mapboxgl.Marker({ element: el, anchor: 'bottom' }).setLngLat([lng, lat]).addTo(m)
  }, [])

  // ── search input ───────────────────────────────────────────
  const onSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const v = e.target.value
      setQuery(v)
      setPicked(null)
      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(async () => {
        if (v.length >= 2) {
          setSearching(true)
          setResults(await forwardGeocode(v, proximity))
          setSearching(false)
        } else {
          setResults([])
        }
      }, 300)
    },
    [proximity]
  )

  // ── select suggestion ──────────────────────────────────────
  const selectSuggestion = useCallback(
    (loc: PickedLocation) => {
      setPicked(loc)
      setQuery(composeAddressLabel(loc.name, loc.fullAddress))
      setResults([])
      mapRef.current?.flyTo({ center: [loc.coordinates.longitude, loc.coordinates.latitude], zoom: 16, duration: 800 })
      placePin(loc.coordinates.latitude, loc.coordinates.longitude)
    },
    [placePin]
  )

  // ── use current location ───────────────────────────────────
  const [geoLoading, setGeoLoading] = useState(false)

  const useCurrentLocation = useCallback(() => {
    if (!navigator.geolocation) return
    setGeoLoading(true)
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords
        setUserCoords({ latitude, longitude })

        // Fly to the real GPS position and place pin immediately
        mapRef.current?.flyTo({ center: [longitude, latitude], zoom: 16, duration: 800 })
        placePin(latitude, longitude)

        // Reverse-geocode to get a meaningful place name
        const geocoded = await reverseGeocode(latitude, longitude)

        const loc: PickedLocation = geocoded
          ? { ...geocoded, coordinates: { latitude, longitude } }
          : {
              id: 'current-location',
              name: `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
              fullAddress: `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
              coordinates: { latitude, longitude },
            }

        setPicked(loc)
        setQuery(composeAddressLabel(loc.name, loc.fullAddress))
        setResults([])
        setGeoLoading(false)
      },
      () => { setGeoLoading(false) },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    )
  }, [placePin])

  const confirm = useCallback(() => { if (picked) onSelect(picked) }, [picked, onSelect])

  const close = useCallback(() => {
    setQuery('')
    setResults([])
    setPicked(null)
    onClose()
  }, [onClose])

  // ── render (always in DOM — toggle via CSS) ────────────────
  return (
    <div
      className={clsx(
        'fixed inset-0 z-[70] flex flex-col bg-white transition-transform duration-200 dark:bg-neutral-900 max-w-3xl mx-auto rounded-tl-xl rounded-tr-xl shadow-lg',
        open ? 'translate-y-0' : 'translate-y-full pointer-events-none'
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center gap-3 border-b border-neutral-200 px-4 py-3 dark:border-neutral-700">
        <button
          type="button"
          onClick={close}
          className="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-neutral-100 transition dark:hover:bg-neutral-800"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={20} strokeWidth={1.5} className="text-neutral-700 dark:text-neutral-300" />
        </button>
        <h2 className="truncate text-base font-semibold text-neutral-900 dark:text-white">{heading}</h2>
      </div>

      {/* Search */}
      <div className="relative shrink-0 border-b border-neutral-200 px-4 py-3 dark:border-neutral-700">
        <div className="relative">
          <input
            ref={inputRef}
            type="text"
            className="block w-full rounded-xl border border-neutral-300 bg-transparent px-4 py-3 pe-10 text-sm leading-none placeholder-neutral-500 focus:border-primary-300 focus:ring-3 focus:ring-primary-200/50 dark:border-neutral-700 dark:bg-neutral-800 dark:placeholder-neutral-400 dark:focus:ring-primary-600/25"
            placeholder={t('booking:mapPicker.search.placeholder')}
            value={query}
            onChange={onSearchChange}
            autoComplete="off"
          />
          <span className="absolute end-3 top-1/2 -translate-y-1/2">
            <HugeiconsIcon icon={Location01Icon} size={18} strokeWidth={1.5} className="text-neutral-400" />
          </span>
        </div>

        <button
          type="button"
          onClick={useCurrentLocation}
          disabled={geoLoading}
          className="mt-2 flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-sm hover:bg-neutral-100 transition dark:hover:bg-neutral-800"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-50 dark:bg-primary-900/30">
            <HugeiconsIcon icon={Navigation03Icon} size={14} strokeWidth={1.5} className={clsx("text-primary-600 dark:text-primary-400", geoLoading && "animate-pulse")} />
          </span>
          <span className="text-sm font-medium text-primary-600 dark:text-primary-400">
            {geoLoading ? t('booking:mapPicker.locating.helper') : t('booking:mapPicker.useCurrent.cta')}
          </span>
        </button>

        {/* Suggestions dropdown */}
        {results.length > 0 && (
          <div className="absolute inset-x-4 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-xl border border-neutral-200 bg-white shadow-lg dark:border-neutral-700 dark:bg-neutral-800">
            {results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => selectSuggestion(item)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-neutral-50 transition dark:hover:bg-neutral-700/60"
              >
                <HugeiconsIcon icon={Location01Icon} size={16} strokeWidth={1.5} className="shrink-0 text-neutral-400" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-neutral-800 dark:text-neutral-200">{item.name}</p>
                  <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">{item.fullAddress}</p>
                </div>
              </button>
            ))}
          </div>
        )}

        {searching && <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">{t('common:state.searching.label')}</p>}
      </div>

      {/* Map */}
      <div className="relative flex-1" style={{ minHeight: '200px' }}>
        <div ref={mapContainerRef} className="absolute inset-0" style={{ width: '100%', height: '100%' }} />

        {reverseLoading && (
          <div className="absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-full bg-white/90 px-4 py-2 shadow-md backdrop-blur-sm dark:bg-neutral-800/90">
            <p className="animate-pulse text-xs font-medium text-neutral-700 dark:text-neutral-300">{t('booking:mapPicker.reverseGeocoding.helper')}</p>
          </div>
        )}

        {!picked && !reverseLoading && mapReady && (
          <div className="absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-full bg-white/90 px-4 py-2 shadow-md backdrop-blur-sm dark:bg-neutral-800/90">
            <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{t('booking:mapPicker.tapHint.helper')}</p>
          </div>
        )}
      </div>

      {/* Confirm bar */}
      <div className="shrink-0 border-t border-neutral-200 bg-white px-4 pb-6 pt-4 dark:border-neutral-700 dark:bg-neutral-900">
        {picked && (
          <div className="mb-3 flex items-start gap-2.5">
            <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-green-100 dark:bg-green-900/30">
              <HugeiconsIcon icon={Tick01Icon} size={14} strokeWidth={2} className="text-green-600 dark:text-green-400" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-neutral-900 dark:text-white">{picked.name}</p>
              <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">{picked.fullAddress}</p>
            </div>
          </div>
        )}
        <ButtonPrimary onClick={confirm} disabled={!picked} className="w-full">
          {t('booking:mapPicker.confirm.cta')}
        </ButtonPrimary>
      </div>
    </div>
  )
}

export default MapLocationPicker