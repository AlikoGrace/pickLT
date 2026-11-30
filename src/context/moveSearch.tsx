"use client"

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react'
import { normalizeCustomItems, stripZeroCounts } from '@/components/inventory/basket'
import type { CustomItem } from '@/components/inventory/selector-logic'
import { stripRetiredServices } from '@/lib/pricingEngine'

// ─── localStorage keys ───
const DRAFT_KEY = 'picklt_move_draft'
const STORED_MOVES_KEY = 'picklt_stored_moves'

export type MoveTypeKey = 'light' | 'regular' | 'premium'
export type HomeTypeKey = 'apartment' | 'house' | 'office' | 'storage'
export type FloorLevelKey = 'ground' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | '11' | '12'
export type ParkingKey = 'at_building' | 'nearby' | 'no_parking'
export type DropoffParkingKey = 'directly_in_front' | 'limited' | 'street_only' | 'underground' | 'loading_zone'

// Step 5 types
export type PackingServiceLevel = 'none' | 'partial' | 'full' | 'unpacking'
export type PackingMaterial = 'moving_boxes' | 'wardrobe_boxes' | 'bubble_wrap' | 'packing_paper' | 'packing_tape' | 'mattress_covers' | 'tv_protection' | 'dish_inserts' | 'furniture_blankets'

// Custom packing material
export type CustomMaterial = {
  id: string
  name: string
}

// Step 6 types
export type ArrivalWindow = string // Time format like "08:00", "09:00", etc.
export type FlexibilityOption = 'flexible_1hr' | 'not_flexible'

// Step 7 types
/** Legacy slug on locally stored moves only; the booking flow sends `extraHelpers` instead. */
export type CrewSize = '1' | '2' | '3' | '4plus'
export type VehicleType = 'small_van' | 'medium_truck' | 'large_truck' | 'multiple'
export type TruckAccess = 'easy' | 'moderate' | 'difficult'

export type HeavyItem = {
  id: string
  name: string
  selected: boolean
  lengthCm?: number
  widthCm?: number
  heightCm?: number
  weightKg?: number
}

// Step 8 types - Additional Services
export type AdditionalService = 
  | 'furniture_disassembly'
  | 'furniture_assembly'
  | 'tv_mount_remove'
  | 'appliance_disconnect'
  | 'appliance_connect'
  | 'moveout_cleaning'
  | 'temporary_storage'

// Move photos type
export type MovePhoto = {
  id: string
  file: File | null
  preview: string // base64 or object URL for preview
  type: 'cover' | 'gallery'
}

// Step 9 types - Contact Information
export type ContactInfo = {
  fullName: string
  phoneNumber: string
  email: string
  notesForMovers: string
  companyName?: string
  vatId?: string
  isBusinessMove: boolean
}

// Payment method types
export type PaymentMethod = 'cash' | 'bank_transfer' | 'card'

// Step 10 types - Confirmation
export type LegalConsent = {
  termsAccepted: boolean
  privacyAccepted: boolean
}

// Move Status type for saved/paid moves
export type MoveStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

// Stored move type (saved after payment)
export type StoredMove = {
  id: string
  handle: string
  status: MoveStatus
  createdAt: string
  paidAt: string
  totalPrice: number
  /** The currency `totalPrice` is in: the move's own (plan currency/0). */
  currency?: string | null
  bookingCode: string
  moveCategory?: 'instant' | 'scheduled'
  // Core move details
  moveType: MoveTypeKey | null
  moveDate: string | null
  pickupLocation: string
  pickupStreetAddress: string
  pickupApartmentUnit: string
  pickupAccessNotes?: string
  dropoffLocation?: string
  dropoffStreetAddress: string
  dropoffApartmentUnit: string
  dropoffFloorLevel: FloorLevelKey | null
  homeType: HomeTypeKey | null
  floorLevel: FloorLevelKey | null
  elevatorAvailable: boolean
  dropoffElevatorAvailable: boolean
  parkingSituation: ParkingKey | null
  dropoffParkingSituation: DropoffParkingKey | null
  pickupHaltverbot?: boolean
  dropoffHaltverbot?: boolean
  // Services
  packingServiceLevel: PackingServiceLevel | null
  packingMaterials?: string[]
  packingNotes?: string
  additionalServices: AdditionalService[]
  storageWeeks: number
  // Crew & vehicle
  crewSize: CrewSize | null
  vehicleType: VehicleType | null
  arrivalWindow: ArrivalWindow | null
  flexibility?: FlexibilityOption | null
  // Items
  inventoryCount: number
  inventoryItems?: string
  customItems?: string[]
  // Contact
  contactInfo: ContactInfo
  // Photos
  coverPhotoId: string | null
  galleryPhotoIds: string[]
  // Route
  routeDistanceMeters?: number | null
  routeDurationSeconds?: number | null
  /** Geocoded endpoints from the row — what the details-page route map draws. */
  pickupLatitude?: number | null
  pickupLongitude?: number | null
  dropoffLatitude?: number | null
  dropoffLongitude?: number | null
  // Payment
  paymentMethod?: PaymentMethod | null
  // Business
  isBusinessMove?: boolean
  companyName?: string
  vatId?: string
  // Pricing
  estimatedPrice?: number | null
  finalPrice?: number | null
  /** `moves.priceBreakdown` — v3 JSON written by the server; null on older rows. */
  priceBreakdown?: string | null
}

// Inventory item with metadata
export type InventoryItem = {
  id: string
  name: string
  category: string
  quantity: number
  size?: 'small' | 'medium' | 'large'
  // Internal metadata for move estimation
  meta?: {
    widthCm?: number
    heightCm?: number
    depthCm?: number
    weightKg?: number
  }
}

// Custom item added by user — the wire contract shape (crew plan 1): a size
// band and a required numeric weight (kg per unit).
export type { CustomItem }

// Coordinates type for location
export type Coordinates = {
  latitude: number
  longitude: number
}

type MoveSearchState = {
  pickupLocation: string
  dropoffLocation: string
  pickupCoordinates: Coordinates | null
  dropoffCoordinates: Coordinates | null
  /** ISO2 of the pickup address from the geocoder (plan wave-2026-10/4 C2); the server re-derives it. */
  pickupCountryCode: string | null
  /** ISO2 of the drop-off address; a hint for the server's cross-border check (plan legal/1.scope-lock S2). */
  dropoffCountryCode: string | null
  moveDate: string | null // ISO date YYYY-MM-DD
  moveType: MoveTypeKey | null
  isInstantMove: boolean // true for instant move, false for scheduled

  // Step 1 fields
  homeType: HomeTypeKey | null
  floorLevel: FloorLevelKey | null
  elevatorAvailable: boolean
  parkingSituation: ParkingKey | null

  // Step 2 - Pickup Address
  pickupStreetAddress: string
  pickupApartmentUnit: string
  pickupAccessNotes: string
  pickupLoadingZoneRequired: boolean
  pickupArrangeHaltverbot: boolean

  // Step 3 - Drop-off Address
  dropoffStreetAddress: string
  dropoffApartmentUnit: string
  dropoffFloorLevel: FloorLevelKey | null
  dropoffElevatorAvailable: boolean
  dropoffParkingSituation: DropoffParkingKey | null
  dropoffArrangeHaltverbot: boolean

  // Step 4 - Inventory
  inventory: Record<string, number> // itemId -> quantity
  customItems: CustomItem[]

  // Step 5 - Packing Services
  packingServiceLevel: PackingServiceLevel | null
  packingMaterials: PackingMaterial[]
  customMaterials: CustomMaterial[]
  packingBoxQuantities: Record<string, number> // box type -> quantity
  packingNotes: string

  // Step 6 - Move Timing
  arrivalWindow: ArrivalWindow | null
  flexibility: FlexibilityOption | null
  preferEarliestArrival: boolean
  avoidLunchBreak: boolean
  avoidEveningDelivery: boolean

  // Step 7 - Crew & Vehicle
  /** Helpers added on top of the tier crew, 0…`crew.maxExtraHelpers` (crew master D2). */
  extraHelpers: number
  /** Consent to a smaller crew when no full crew is free (plan crew/3, default true). */
  allowSmallerCrew: boolean
  vehicleType: VehicleType | null
  truckAccess: TruckAccess | null
  heavyItems: HeavyItem[]
  customHeavyItems: HeavyItem[]

  // Step 8 - Additional Services
  additionalServices: AdditionalService[]
  storageWeeks: number
  coverPhotoId: string | null // base64 or URL
  galleryPhotoIds: string[] // array of base64 or URLs

  // Step 9 - Contact Information
  contactInfo: ContactInfo

  // Route info (calculated by map)
  routeDistanceMeters: number | null
  routeDurationSeconds: number | null

  // Payment method
  paymentMethod: PaymentMethod | null

  // Step 10 - Legal Consent
  legalConsent: LegalConsent

  // Stored moves (paid/completed)
  storedMoves: StoredMove[]
}

type MoveSearchActions = {
  setPickupLocation: (v: string) => void
  setDropoffLocation: (v: string) => void
  setPickupCoordinates: (c: Coordinates | null) => void
  setDropoffCoordinates: (c: Coordinates | null) => void
  setPickupCountryCode: (code: string | null) => void
  setDropoffCountryCode: (code: string | null) => void
  setMoveDate: (d: string | null) => void
  setMoveType: (t: MoveTypeKey | null) => void
  setIsInstantMove: (b: boolean) => void

  setHomeType: (h: HomeTypeKey | null) => void
  setFloorLevel: (f: FloorLevelKey | null) => void
  setElevatorAvailable: (b: boolean) => void
  setParkingSituation: (p: ParkingKey | null) => void

  // Step 2 actions
  setPickupStreetAddress: (v: string) => void
  setPickupApartmentUnit: (v: string) => void
  setPickupAccessNotes: (v: string) => void
  setPickupLoadingZoneRequired: (b: boolean) => void
  setPickupArrangeHaltverbot: (b: boolean) => void

  // Step 3 actions
  setDropoffStreetAddress: (v: string) => void
  setDropoffApartmentUnit: (v: string) => void
  setDropoffFloorLevel: (f: FloorLevelKey | null) => void
  setDropoffElevatorAvailable: (b: boolean) => void
  setDropoffParkingSituation: (p: DropoffParkingKey | null) => void
  setDropoffArrangeHaltverbot: (b: boolean) => void

  // Step 4 actions
  setInventoryItem: (itemId: string, quantity: number) => void
  /** Replace the whole `{ itemId: qty }` map (zeros stripped). */
  setInventoryCounts: (counts: Record<string, number>) => void
  setCustomItems: (items: CustomItem[]) => void
  addCustomItem: (item: CustomItem) => void
  removeCustomItem: (itemId: string) => void
  updateCustomItem: (itemId: string, item: Partial<CustomItem>) => void

  // Step 5 actions
  setPackingServiceLevel: (level: PackingServiceLevel | null) => void
  togglePackingMaterial: (material: PackingMaterial) => void
  addCustomMaterial: (material: CustomMaterial) => void
  removeCustomMaterial: (id: string) => void
  setPackingBoxQuantity: (boxType: string, quantity: number) => void
  setPackingNotes: (notes: string) => void

  // Step 6 actions
  setArrivalWindow: (window: ArrivalWindow | null) => void
  setFlexibility: (flexibility: FlexibilityOption | null) => void
  setPreferEarliestArrival: (prefer: boolean) => void
  setAvoidLunchBreak: (avoid: boolean) => void
  setAvoidEveningDelivery: (avoid: boolean) => void

  // Step 7 actions
  setExtraHelpers: (count: number) => void
  setAllowSmallerCrew: (allow: boolean) => void
  setVehicleType: (type: VehicleType | null) => void
  setTruckAccess: (access: TruckAccess | null) => void
  toggleHeavyItem: (itemId: string) => void
  updateHeavyItemDimensions: (itemId: string, dimensions: Partial<HeavyItem>) => void
  addCustomHeavyItem: (item: HeavyItem) => void
  removeCustomHeavyItem: (itemId: string) => void

  // Step 8 actions
  toggleAdditionalService: (service: AdditionalService) => void
  setStorageWeeks: (weeks: number) => void
  setCoverPhotoId: (photo: string | null) => void
  addGalleryPhotoId: (photo: string) => void
  removeGalleryPhotoId: (index: number) => void

  // Step 9 actions
  updateContactInfo: (info: Partial<ContactInfo>) => void

  // Route info actions
  setRouteDistanceMeters: (d: number | null) => void
  setRouteDurationSeconds: (d: number | null) => void

  // Payment method actions
  setPaymentMethod: (m: PaymentMethod | null) => void

  // Step 10 actions
  setTermsAccepted: (accepted: boolean) => void
  setPrivacyAccepted: (accepted: boolean) => void

  // Stored moves actions
  addStoredMove: (move: StoredMove) => void
  updateMoveStatus: (moveId: string, status: MoveStatus) => void
  getMoveByHandle: (handle: string) => StoredMove | undefined
  getFilteredMoves: (status?: MoveStatus) => StoredMove[]

  reset: () => void
}

const defaultState: MoveSearchState = {
  pickupLocation: '',
  dropoffLocation: '',
  pickupCoordinates: null,
  dropoffCoordinates: null,
  pickupCountryCode: null,
  dropoffCountryCode: null,
  moveDate: null,
  moveType: null,
  isInstantMove: false,
  homeType: null,
  floorLevel: null,
  elevatorAvailable: false,
  parkingSituation: null,

  // Step 2
  pickupStreetAddress: '',
  pickupApartmentUnit: '',
  pickupAccessNotes: '',
  pickupLoadingZoneRequired: false,
  pickupArrangeHaltverbot: false,

  // Step 3
  dropoffStreetAddress: '',
  dropoffApartmentUnit: '',
  dropoffFloorLevel: null,
  dropoffElevatorAvailable: false,
  dropoffParkingSituation: null,
  dropoffArrangeHaltverbot: false,

  // Step 4
  inventory: {},
  customItems: [],

  // Step 5
  packingServiceLevel: null,
  packingMaterials: [],
  customMaterials: [],
  packingBoxQuantities: {},
  packingNotes: '',

  // Step 6
  arrivalWindow: null,
  flexibility: null,
  preferEarliestArrival: false,
  avoidLunchBreak: false,
  avoidEveningDelivery: false,

  // Step 7
  extraHelpers: 0,
  allowSmallerCrew: true,
  vehicleType: null,
  truckAccess: null,
  heavyItems: [],
  customHeavyItems: [],

  // Step 8
  additionalServices: [],
  storageWeeks: 0,
  coverPhotoId: null,
  galleryPhotoIds: [],

  // Step 9
  contactInfo: {
    fullName: '',
    phoneNumber: '',
    email: '',
    notesForMovers: '',
    companyName: '',
    vatId: '',
    isBusinessMove: false,
  },

  // Route info
  routeDistanceMeters: null,
  routeDurationSeconds: null,

  // Payment method
  paymentMethod: null,

  // Step 10
  legalConsent: {
    termsAccepted: false,
    privacyAccepted: false,
  },

  // Stored moves
  storedMoves: [],
}

const MoveSearchContext = createContext<MoveSearchState & MoveSearchActions>({
  ...defaultState,
  setPickupLocation: () => {},
  setDropoffLocation: () => {},
  setPickupCoordinates: () => {},
  setDropoffCoordinates: () => {},
  setPickupCountryCode: () => {},
  setDropoffCountryCode: () => {},
  setMoveDate: () => {},
  setMoveType: () => {},
  setIsInstantMove: () => {},
  setHomeType: () => {},
  setFloorLevel: () => {},
  setElevatorAvailable: () => {},
  setParkingSituation: () => {},

  setPickupStreetAddress: () => {},
  setPickupApartmentUnit: () => {},
  setPickupAccessNotes: () => {},
  setPickupLoadingZoneRequired: () => {},
  setPickupArrangeHaltverbot: () => {},

  setDropoffStreetAddress: () => {},
  setDropoffApartmentUnit: () => {},
  setDropoffFloorLevel: () => {},
  setDropoffElevatorAvailable: () => {},
  setDropoffParkingSituation: () => {},
  setDropoffArrangeHaltverbot: () => {},

  setInventoryItem: () => {},
  setInventoryCounts: () => {},
  setCustomItems: () => {},
  addCustomItem: () => {},
  removeCustomItem: () => {},
  updateCustomItem: () => {},

  // Step 5
  setPackingServiceLevel: () => {},
  togglePackingMaterial: () => {},
  addCustomMaterial: () => {},
  removeCustomMaterial: () => {},
  setPackingBoxQuantity: () => {},
  setPackingNotes: () => {},

  // Step 6
  setArrivalWindow: () => {},
  setFlexibility: () => {},
  setPreferEarliestArrival: () => {},
  setAvoidLunchBreak: () => {},
  setAvoidEveningDelivery: () => {},

  // Step 7
  setExtraHelpers: () => {},
  setAllowSmallerCrew: () => {},
  setVehicleType: () => {},
  setTruckAccess: () => {},
  toggleHeavyItem: () => {},
  updateHeavyItemDimensions: () => {},
  addCustomHeavyItem: () => {},
  removeCustomHeavyItem: () => {},

  // Step 8
  toggleAdditionalService: () => {},
  setStorageWeeks: () => {},
  setCoverPhotoId: () => {},
  addGalleryPhotoId: () => {},
  removeGalleryPhotoId: () => {},

  // Step 9
  updateContactInfo: () => {},

  // Route info
  setRouteDistanceMeters: () => {},
  setRouteDurationSeconds: () => {},

  // Payment method
  setPaymentMethod: () => {},

  // Step 10
  setTermsAccepted: () => {},
  setPrivacyAccepted: () => {},

  // Stored moves
  addStoredMove: () => {},
  updateMoveStatus: () => {},
  getMoveByHandle: () => undefined,
  getFilteredMoves: () => [],

  reset: () => {},
})

export const MoveSearchProvider = ({ children }: { children: React.ReactNode }) => {
  const [pickupLocation, setPickupLocation] = useState<string>(defaultState.pickupLocation)
  const [dropoffLocation, setDropoffLocation] = useState<string>(defaultState.dropoffLocation)
  const [pickupCoordinates, setPickupCoordinates] = useState<Coordinates | null>(defaultState.pickupCoordinates)
  const [dropoffCoordinates, setDropoffCoordinates] = useState<Coordinates | null>(defaultState.dropoffCoordinates)
  const [pickupCountryCode, setPickupCountryCode] = useState<string | null>(defaultState.pickupCountryCode)
  const [dropoffCountryCode, setDropoffCountryCode] = useState<string | null>(defaultState.dropoffCountryCode)
  const [moveDate, setMoveDate] = useState<string | null>(defaultState.moveDate)
  const [moveType, setMoveType] = useState<MoveTypeKey | null>(defaultState.moveType)
  const [isInstantMove, setIsInstantMove] = useState<boolean>(defaultState.isInstantMove)

  const [homeType, setHomeType] = useState<HomeTypeKey | null>(defaultState.homeType)
  const [floorLevel, setFloorLevel] = useState<FloorLevelKey | null>(defaultState.floorLevel)
  const [elevatorAvailable, setElevatorAvailable] = useState<boolean>(defaultState.elevatorAvailable)
  const [parkingSituation, setParkingSituation] = useState<ParkingKey | null>(defaultState.parkingSituation)

  // Step 2 state
  const [pickupStreetAddress, setPickupStreetAddress] = useState<string>(defaultState.pickupStreetAddress)
  const [pickupApartmentUnit, setPickupApartmentUnit] = useState<string>(defaultState.pickupApartmentUnit)
  const [pickupAccessNotes, setPickupAccessNotes] = useState<string>(defaultState.pickupAccessNotes)
  const [pickupLoadingZoneRequired, setPickupLoadingZoneRequired] = useState<boolean>(defaultState.pickupLoadingZoneRequired)
  const [pickupArrangeHaltverbot, setPickupArrangeHaltverbot] = useState<boolean>(defaultState.pickupArrangeHaltverbot)

  // Step 3 state
  const [dropoffStreetAddress, setDropoffStreetAddress] = useState<string>(defaultState.dropoffStreetAddress)
  const [dropoffApartmentUnit, setDropoffApartmentUnit] = useState<string>(defaultState.dropoffApartmentUnit)
  const [dropoffFloorLevel, setDropoffFloorLevel] = useState<FloorLevelKey | null>(defaultState.dropoffFloorLevel)
  const [dropoffElevatorAvailable, setDropoffElevatorAvailable] = useState<boolean>(defaultState.dropoffElevatorAvailable)
  const [dropoffParkingSituation, setDropoffParkingSituation] = useState<DropoffParkingKey | null>(defaultState.dropoffParkingSituation)
  const [dropoffArrangeHaltverbot, setDropoffArrangeHaltverbot] = useState<boolean>(defaultState.dropoffArrangeHaltverbot)

  // Step 4 state
  const [inventory, setInventory] = useState<Record<string, number>>(defaultState.inventory)
  const [customItems, setCustomItems] = useState<CustomItem[]>(defaultState.customItems)

  // Step 5 state
  const [packingServiceLevel, setPackingServiceLevel] = useState<PackingServiceLevel | null>(defaultState.packingServiceLevel)
  const [packingMaterials, setPackingMaterials] = useState<PackingMaterial[]>(defaultState.packingMaterials)
  const [customMaterials, setCustomMaterials] = useState<CustomMaterial[]>(defaultState.customMaterials)
  const [packingBoxQuantities, setPackingBoxQuantities] = useState<Record<string, number>>(defaultState.packingBoxQuantities)
  const [packingNotes, setPackingNotes] = useState<string>(defaultState.packingNotes)

  // Step 6 state
  const [arrivalWindow, setArrivalWindow] = useState<ArrivalWindow | null>(defaultState.arrivalWindow)
  const [flexibility, setFlexibility] = useState<FlexibilityOption | null>(defaultState.flexibility)
  const [preferEarliestArrival, setPreferEarliestArrival] = useState<boolean>(defaultState.preferEarliestArrival)
  const [avoidLunchBreak, setAvoidLunchBreak] = useState<boolean>(defaultState.avoidLunchBreak)
  const [avoidEveningDelivery, setAvoidEveningDelivery] = useState<boolean>(defaultState.avoidEveningDelivery)

  // Step 7 state
  const [extraHelpers, setExtraHelpersState] = useState<number>(defaultState.extraHelpers)
  const [allowSmallerCrew, setAllowSmallerCrew] = useState<boolean>(defaultState.allowSmallerCrew)
  const [vehicleType, setVehicleType] = useState<VehicleType | null>(defaultState.vehicleType)
  const [truckAccess, setTruckAccess] = useState<TruckAccess | null>(defaultState.truckAccess)
  const [heavyItems, setHeavyItems] = useState<HeavyItem[]>(defaultState.heavyItems)
  const [customHeavyItems, setCustomHeavyItems] = useState<HeavyItem[]>(defaultState.customHeavyItems)

  // Step 8 state
  const [additionalServices, setAdditionalServices] = useState<AdditionalService[]>(defaultState.additionalServices)
  const [storageWeeks, setStorageWeeks] = useState<number>(defaultState.storageWeeks)
  const [coverPhotoId, setCoverPhotoId] = useState<string | null>(defaultState.coverPhotoId)
  const [galleryPhotoIds, setGalleryPhotoIds] = useState<string[]>(defaultState.galleryPhotoIds)

  // Step 9 state
  const [contactInfo, setContactInfo] = useState<ContactInfo>(defaultState.contactInfo)

  // Route info state
  const [routeDistanceMeters, setRouteDistanceMeters] = useState<number | null>(defaultState.routeDistanceMeters)
  const [routeDurationSeconds, setRouteDurationSeconds] = useState<number | null>(defaultState.routeDurationSeconds)

  // Payment method state
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>(defaultState.paymentMethod)

  // Step 10 state
  const [legalConsent, setLegalConsent] = useState<LegalConsent>(defaultState.legalConsent)

  // Stored moves state
  const [storedMoves, setStoredMoves] = useState<StoredMove[]>(defaultState.storedMoves)

  // ─── Persistence helpers ───
  const isHydrated = useRef(false)
  const saveTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** Restore a saved object into all the individual state setters */
  const hydrateFromSaved = useCallback((saved: Record<string, unknown>) => {
    if (saved.pickupLocation) setPickupLocation(saved.pickupLocation as string)
    if (saved.dropoffLocation) setDropoffLocation(saved.dropoffLocation as string)
    if (saved.pickupCoordinates) setPickupCoordinates(saved.pickupCoordinates as Coordinates)
    if (saved.dropoffCoordinates) setDropoffCoordinates(saved.dropoffCoordinates as Coordinates)
    if (typeof saved.pickupCountryCode === 'string') setPickupCountryCode(saved.pickupCountryCode)
    if (typeof saved.dropoffCountryCode === 'string') setDropoffCountryCode(saved.dropoffCountryCode)
    if (saved.moveDate) setMoveDate(saved.moveDate as string)
    if (saved.moveType) setMoveType(saved.moveType as MoveTypeKey)
    if (saved.isInstantMove != null) setIsInstantMove(saved.isInstantMove as boolean)
    if (saved.homeType) setHomeType(saved.homeType as HomeTypeKey)
    if (saved.floorLevel) setFloorLevel(saved.floorLevel as FloorLevelKey)
    if (saved.elevatorAvailable != null) setElevatorAvailable(saved.elevatorAvailable as boolean)
    if (saved.parkingSituation) setParkingSituation(saved.parkingSituation as ParkingKey)
    if (saved.pickupStreetAddress) setPickupStreetAddress(saved.pickupStreetAddress as string)
    if (saved.pickupApartmentUnit) setPickupApartmentUnit(saved.pickupApartmentUnit as string)
    if (saved.pickupAccessNotes) setPickupAccessNotes(saved.pickupAccessNotes as string)
    if (saved.pickupLoadingZoneRequired != null) setPickupLoadingZoneRequired(saved.pickupLoadingZoneRequired as boolean)
    if (saved.pickupArrangeHaltverbot != null) setPickupArrangeHaltverbot(saved.pickupArrangeHaltverbot as boolean)
    if (saved.dropoffStreetAddress) setDropoffStreetAddress(saved.dropoffStreetAddress as string)
    if (saved.dropoffApartmentUnit) setDropoffApartmentUnit(saved.dropoffApartmentUnit as string)
    if (saved.dropoffFloorLevel) setDropoffFloorLevel(saved.dropoffFloorLevel as FloorLevelKey)
    if (saved.dropoffElevatorAvailable != null) setDropoffElevatorAvailable(saved.dropoffElevatorAvailable as boolean)
    if (saved.dropoffParkingSituation) setDropoffParkingSituation(saved.dropoffParkingSituation as DropoffParkingKey)
    if (saved.dropoffArrangeHaltverbot != null) setDropoffArrangeHaltverbot(saved.dropoffArrangeHaltverbot as boolean)
    if (saved.inventory && typeof saved.inventory === 'object') setInventory(stripZeroCounts(saved.inventory as Record<string, number>))
    // Older drafts carry a free-text size and a "45 kg" string weight.
    if (saved.customItems) setCustomItems(normalizeCustomItems(saved.customItems))
    if (saved.packingServiceLevel) setPackingServiceLevel(saved.packingServiceLevel as PackingServiceLevel)
    if (saved.packingMaterials) setPackingMaterials(saved.packingMaterials as PackingMaterial[])
    if (saved.customMaterials) setCustomMaterials(saved.customMaterials as CustomMaterial[])
    if (saved.packingBoxQuantities) setPackingBoxQuantities(saved.packingBoxQuantities as Record<string, number>)
    if (saved.packingNotes) setPackingNotes(saved.packingNotes as string)
    if (saved.arrivalWindow) setArrivalWindow(saved.arrivalWindow as ArrivalWindow)
    if (saved.flexibility) setFlexibility(saved.flexibility as FlexibilityOption)
    if (saved.preferEarliestArrival != null) setPreferEarliestArrival(saved.preferEarliestArrival as boolean)
    if (saved.avoidLunchBreak != null) setAvoidLunchBreak(saved.avoidLunchBreak as boolean)
    if (saved.avoidEveningDelivery != null) setAvoidEveningDelivery(saved.avoidEveningDelivery as boolean)
    if (typeof saved.extraHelpers === 'number') setExtraHelpersState(Math.max(0, Math.floor(saved.extraHelpers)))
    if (typeof saved.allowSmallerCrew === 'boolean') setAllowSmallerCrew(saved.allowSmallerCrew)
    if (saved.vehicleType) setVehicleType(saved.vehicleType as VehicleType)
    if (saved.truckAccess) setTruckAccess(saved.truckAccess as TruckAccess)
    if (saved.heavyItems) setHeavyItems(saved.heavyItems as HeavyItem[])
    if (saved.customHeavyItems) setCustomHeavyItems(saved.customHeavyItems as HeavyItem[])
    // A saved search from before a service was retired (plan legal/1.scope-lock S1) must not restore it.
    if (saved.additionalServices) {
      setAdditionalServices(stripRetiredServices(saved.additionalServices as string[]) as AdditionalService[])
    }
    if (saved.coverPhotoId) setCoverPhotoId(saved.coverPhotoId as string)
    if (saved.galleryPhotoIds) setGalleryPhotoIds(saved.galleryPhotoIds as string[])
    if (saved.contactInfo) setContactInfo(saved.contactInfo as ContactInfo)
    if (saved.legalConsent) setLegalConsent(saved.legalConsent as LegalConsent)
    if (saved.routeDistanceMeters != null) setRouteDistanceMeters(saved.routeDistanceMeters as number)
    if (saved.routeDurationSeconds != null) setRouteDurationSeconds(saved.routeDurationSeconds as number)
    if (saved.paymentMethod) setPaymentMethod(saved.paymentMethod as PaymentMethod)
  }, [])

  // ─── 1. Restore draft from localStorage (+ one-shot sessionStorage for auth redirect) ───
  useEffect(() => {
    try {
      // Priority: sessionStorage auth-redirect state > localStorage draft
      const authRaw = sessionStorage.getItem('picklt_move_state')
      if (authRaw) {
        const saved = JSON.parse(authRaw) as Record<string, unknown>
        hydrateFromSaved(saved)
        sessionStorage.removeItem('picklt_move_state')
        sessionStorage.removeItem('picklt_auth_redirect')
      } else {
        const draftRaw = localStorage.getItem(DRAFT_KEY)
        if (draftRaw) {
          const saved = JSON.parse(draftRaw) as Record<string, unknown>
          hydrateFromSaved(saved)
        }
      }

      // Restore stored moves from their own key
      const movesRaw = localStorage.getItem(STORED_MOVES_KEY)
      if (movesRaw) {
        const moves = JSON.parse(movesRaw) as StoredMove[]
        if (Array.isArray(moves)) setStoredMoves(moves)
      }
    } catch {
      // Ignore errors during restore
    } finally {
      isHydrated.current = true
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ─── 2. Auto-save draft to localStorage on state changes (debounced 500ms) ───
  useEffect(() => {
    if (!isHydrated.current) return

    if (saveTimeout.current) clearTimeout(saveTimeout.current)
    saveTimeout.current = setTimeout(() => {
      const draft: Record<string, unknown> = {
        pickupLocation,
        dropoffLocation,
        pickupCoordinates,
        dropoffCoordinates,
        pickupCountryCode,
        dropoffCountryCode,
        moveDate,
        moveType,
        isInstantMove,
        homeType,
        floorLevel,
        elevatorAvailable,
        parkingSituation,
        pickupStreetAddress,
        pickupApartmentUnit,
        pickupAccessNotes,
        pickupLoadingZoneRequired,
        pickupArrangeHaltverbot,
        dropoffStreetAddress,
        dropoffApartmentUnit,
        dropoffFloorLevel,
        dropoffElevatorAvailable,
        dropoffParkingSituation,
        dropoffArrangeHaltverbot,
        inventory,
        customItems,
        packingServiceLevel,
        packingMaterials,
        customMaterials,
        packingBoxQuantities,
        packingNotes,
        arrivalWindow,
        flexibility,
        preferEarliestArrival,
        avoidLunchBreak,
        avoidEveningDelivery,
        extraHelpers,
        allowSmallerCrew,
        vehicleType,
        truckAccess,
        heavyItems,
        customHeavyItems,
        additionalServices,
        storageWeeks,
        coverPhotoId,
        galleryPhotoIds,
        contactInfo,
        legalConsent,
        routeDistanceMeters,
        routeDurationSeconds,
        paymentMethod,
      }

      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
      } catch {
        // Quota exceeded — retry without photos (base64 can be large)
        try {
          localStorage.setItem(
            DRAFT_KEY,
            JSON.stringify({ ...draft, coverPhotoId: null, galleryPhotoIds: [] })
          )
        } catch {
          // Still too large — skip saving
        }
      }
    }, 500)

    return () => {
      if (saveTimeout.current) clearTimeout(saveTimeout.current)
    }
  }, [
    pickupLocation, dropoffLocation, pickupCoordinates, dropoffCoordinates, pickupCountryCode, dropoffCountryCode,
    moveDate, moveType, isInstantMove,
    homeType, floorLevel, elevatorAvailable, parkingSituation,
    pickupStreetAddress, pickupApartmentUnit, pickupAccessNotes,
    pickupLoadingZoneRequired, pickupArrangeHaltverbot,
    dropoffStreetAddress, dropoffApartmentUnit, dropoffFloorLevel,
    dropoffElevatorAvailable, dropoffParkingSituation, dropoffArrangeHaltverbot,
    inventory, customItems,
    packingServiceLevel, packingMaterials, customMaterials, packingBoxQuantities, packingNotes,
    arrivalWindow, flexibility, preferEarliestArrival, avoidLunchBreak, avoidEveningDelivery,
    extraHelpers, allowSmallerCrew, vehicleType, truckAccess, heavyItems, customHeavyItems,
    additionalServices, storageWeeks,
    coverPhotoId, galleryPhotoIds,
    contactInfo, legalConsent,
    routeDistanceMeters, routeDurationSeconds, paymentMethod,
  ])

  // ─── 3. Persist stored moves separately (they survive draft resets) ───
  useEffect(() => {
    if (!isHydrated.current) return
    try {
      localStorage.setItem(STORED_MOVES_KEY, JSON.stringify(storedMoves))
    } catch {
      // Quota exceeded — skip
    }
  }, [storedMoves])

  const setInventoryItem = (itemId: string, quantity: number) => {
    setInventory((prev) => stripZeroCounts({ ...prev, [itemId]: quantity }))
  }

  const setInventoryCounts = (counts: Record<string, number>) => {
    setInventory(stripZeroCounts(counts))
  }

  const setExtraHelpers = (count: number) => {
    setExtraHelpersState(Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0)
  }

  const addCustomItem = (item: CustomItem) => {
    setCustomItems((prev) => [...prev, item])
  }

  const removeCustomItem = (itemId: string) => {
    setCustomItems((prev) => prev.filter((item) => item.id !== itemId))
  }

  const updateCustomItem = (itemId: string, updates: Partial<CustomItem>) => {
    setCustomItems((prev) =>
      prev.map((item) => (item.id === itemId ? { ...item, ...updates } : item))
    )
  }

  // Step 5 actions
  const togglePackingMaterial = (material: PackingMaterial) => {
    setPackingMaterials((prev) =>
      prev.includes(material) ? prev.filter((m) => m !== material) : [...prev, material]
    )
  }

  const addCustomMaterial = (material: CustomMaterial) => {
    setCustomMaterials((prev) => [...prev, material])
  }

  const removeCustomMaterial = (id: string) => {
    setCustomMaterials((prev) => prev.filter((m) => m.id !== id))
  }

  const setPackingBoxQuantity = (boxType: string, quantity: number) => {
    setPackingBoxQuantities((prev) => ({ ...prev, [boxType]: quantity }))
  }

  // Step 7 actions
  const toggleHeavyItem = (itemId: string) => {
    setHeavyItems((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, selected: !item.selected } : item
      )
    )
  }

  const updateHeavyItemDimensions = (itemId: string, dimensions: Partial<HeavyItem>) => {
    setHeavyItems((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, ...dimensions } : item
      )
    )
  }

  const addCustomHeavyItem = (item: HeavyItem) => {
    setCustomHeavyItems((prev) => [...prev, item])
  }

  const removeCustomHeavyItem = (itemId: string) => {
    setCustomHeavyItems((prev) => prev.filter((item) => item.id !== itemId))
  }

  // Step 8 actions
  const toggleAdditionalService = (service: AdditionalService) => {
    setAdditionalServices((prev) =>
      prev.includes(service) ? prev.filter((s) => s !== service) : [...prev, service]
    )
  }

  const addGalleryPhotoId = (photo: string) => {
    setGalleryPhotoIds((prev) => [...prev, photo])
  }

  const removeGalleryPhotoId = (index: number) => {
    setGalleryPhotoIds((prev) => prev.filter((_, i) => i !== index))
  }

  // Step 9 actions
  const updateContactInfo = (info: Partial<ContactInfo>) => {
    setContactInfo((prev) => ({ ...prev, ...info }))
  }

  // Step 10 actions
  const setTermsAccepted = (accepted: boolean) => {
    setLegalConsent((prev) => ({ ...prev, termsAccepted: accepted }))
  }

  const setPrivacyAccepted = (accepted: boolean) => {
    setLegalConsent((prev) => ({ ...prev, privacyAccepted: accepted }))
  }

  // Stored moves actions
  const addStoredMove = (move: StoredMove) => {
    setStoredMoves((prev) => [...prev, move])
  }

  const updateMoveStatus = (moveId: string, status: MoveStatus) => {
    setStoredMoves((prev) =>
      prev.map((move) => (move.id === moveId ? { ...move, status } : move))
    )
  }

  const getMoveByHandle = (handle: string): StoredMove | undefined => {
    return storedMoves.find((move) => move.handle === handle)
  }

  const getFilteredMoves = (status?: MoveStatus): StoredMove[] => {
    if (!status) return storedMoves
    return storedMoves.filter((move) => move.status === status)
  }

  const reset = () => {
    setPickupLocation(defaultState.pickupLocation)
    setDropoffLocation(defaultState.dropoffLocation)
    setPickupCoordinates(defaultState.pickupCoordinates)
    setDropoffCoordinates(defaultState.dropoffCoordinates)
    setPickupCountryCode(defaultState.pickupCountryCode)
    setDropoffCountryCode(defaultState.dropoffCountryCode)
    setMoveDate(defaultState.moveDate)
    setMoveType(defaultState.moveType)
    setIsInstantMove(defaultState.isInstantMove)
    setHomeType(defaultState.homeType)
    setFloorLevel(defaultState.floorLevel)
    setElevatorAvailable(defaultState.elevatorAvailable)
    setParkingSituation(defaultState.parkingSituation)
    setPickupStreetAddress(defaultState.pickupStreetAddress)
    setPickupApartmentUnit(defaultState.pickupApartmentUnit)
    setPickupAccessNotes(defaultState.pickupAccessNotes)
    setPickupLoadingZoneRequired(defaultState.pickupLoadingZoneRequired)
    setPickupArrangeHaltverbot(defaultState.pickupArrangeHaltverbot)
    setDropoffStreetAddress(defaultState.dropoffStreetAddress)
    setDropoffApartmentUnit(defaultState.dropoffApartmentUnit)
    setDropoffFloorLevel(defaultState.dropoffFloorLevel)
    setDropoffElevatorAvailable(defaultState.dropoffElevatorAvailable)
    setDropoffParkingSituation(defaultState.dropoffParkingSituation)
    setDropoffArrangeHaltverbot(defaultState.dropoffArrangeHaltverbot)
    setInventory(defaultState.inventory)
    setCustomItems(defaultState.customItems)
    setPackingServiceLevel(defaultState.packingServiceLevel)
    setPackingMaterials(defaultState.packingMaterials)
    setCustomMaterials(defaultState.customMaterials)
    setPackingBoxQuantities(defaultState.packingBoxQuantities)
    setPackingNotes(defaultState.packingNotes)
    // Step 6
    setArrivalWindow(defaultState.arrivalWindow)
    setFlexibility(defaultState.flexibility)
    setPreferEarliestArrival(defaultState.preferEarliestArrival)
    setAvoidLunchBreak(defaultState.avoidLunchBreak)
    setAvoidEveningDelivery(defaultState.avoidEveningDelivery)
    // Step 7
    setExtraHelpersState(defaultState.extraHelpers)
    setAllowSmallerCrew(defaultState.allowSmallerCrew)
    setVehicleType(defaultState.vehicleType)
    setTruckAccess(defaultState.truckAccess)
    setHeavyItems(defaultState.heavyItems)
    setCustomHeavyItems(defaultState.customHeavyItems)
    // Step 8
    setAdditionalServices(defaultState.additionalServices)
    setStorageWeeks(defaultState.storageWeeks)
    setCoverPhotoId(defaultState.coverPhotoId)
    setGalleryPhotoIds(defaultState.galleryPhotoIds)
    // Step 9
    setContactInfo(defaultState.contactInfo)
    // Step 10
    setLegalConsent(defaultState.legalConsent)
    // Route info + payment
    setRouteDistanceMeters(defaultState.routeDistanceMeters)
    setRouteDurationSeconds(defaultState.routeDurationSeconds)
    setPaymentMethod(defaultState.paymentMethod)
    // Clear persisted draft
    try { localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
  }

  return (
    <MoveSearchContext.Provider
      value={{
        pickupLocation,
        dropoffLocation,
        pickupCoordinates,
        dropoffCoordinates,
        pickupCountryCode,
        dropoffCountryCode,
        moveDate,
        moveType,
        isInstantMove,
        homeType,
        floorLevel,
        elevatorAvailable,
        parkingSituation,

        pickupStreetAddress,
        pickupApartmentUnit,
        pickupAccessNotes,
        pickupLoadingZoneRequired,
        pickupArrangeHaltverbot,

        dropoffStreetAddress,
        dropoffApartmentUnit,
        dropoffFloorLevel,
        dropoffElevatorAvailable,
        dropoffParkingSituation,
        dropoffArrangeHaltverbot,

        inventory,
        customItems,

        packingServiceLevel,
        packingMaterials,
        customMaterials,
        packingBoxQuantities,
        packingNotes,

        // Step 6 state
        arrivalWindow,
        flexibility,
        preferEarliestArrival,
        avoidLunchBreak,
        avoidEveningDelivery,

        // Step 7 state
        extraHelpers,
        allowSmallerCrew,
        vehicleType,
        truckAccess,
        heavyItems,
        customHeavyItems,

        // Step 8 state
        additionalServices,
        storageWeeks,
        coverPhotoId,
        galleryPhotoIds,

        // Step 9 state
        contactInfo,

        // Step 10 state
        legalConsent,

        // Route info
        routeDistanceMeters,
        routeDurationSeconds,

        // Payment method
        paymentMethod,

        // Stored moves
        storedMoves,

        setPickupLocation,
        setDropoffLocation,
        setPickupCoordinates,
        setDropoffCoordinates,
        setPickupCountryCode,
        setDropoffCountryCode,
        setMoveDate,
        setMoveType,
        setIsInstantMove,
        setHomeType,
        setFloorLevel,
        setElevatorAvailable,
        setParkingSituation,

        setPickupStreetAddress,
        setPickupApartmentUnit,
        setPickupAccessNotes,
        setPickupLoadingZoneRequired,
        setPickupArrangeHaltverbot,

        setDropoffStreetAddress,
        setDropoffApartmentUnit,
        setDropoffFloorLevel,
        setDropoffElevatorAvailable,
        setDropoffParkingSituation,
        setDropoffArrangeHaltverbot,

        setInventoryItem,
        setInventoryCounts,
        setCustomItems,
        addCustomItem,
        removeCustomItem,
        updateCustomItem,

        setPackingServiceLevel,
        togglePackingMaterial,
        addCustomMaterial,
        removeCustomMaterial,
        setPackingBoxQuantity,
        setPackingNotes,

        // Step 6 actions
        setArrivalWindow,
        setFlexibility,
        setPreferEarliestArrival,
        setAvoidLunchBreak,
        setAvoidEveningDelivery,

        // Step 7 actions
        setExtraHelpers,
        setAllowSmallerCrew,
        setVehicleType,
        setTruckAccess,
        toggleHeavyItem,
        updateHeavyItemDimensions,
        addCustomHeavyItem,
        removeCustomHeavyItem,

        // Step 8 actions
        toggleAdditionalService,
        setStorageWeeks,
        setCoverPhotoId,
        addGalleryPhotoId,
        removeGalleryPhotoId,

        // Step 9 actions
        updateContactInfo,

        // Route info actions
        setRouteDistanceMeters,
        setRouteDurationSeconds,

        // Payment method actions
        setPaymentMethod,

        // Step 10 actions
        setTermsAccepted,
        setPrivacyAccepted,

        // Stored moves actions
        addStoredMove,
        updateMoveStatus,
        getMoveByHandle,
        getFilteredMoves,

        reset,
      }}
    >
      {children}
    </MoveSearchContext.Provider>
  )
}

export const useMoveSearch = () => useContext(MoveSearchContext)

export default MoveSearchProvider
