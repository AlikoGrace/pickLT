'use client'

import { useAuth } from '@/context/auth'
import { formatDate, formatDateTime, formatVolumeM3, languageName } from '@/lib/format'
import { vehicleCapacityLabel } from '@/lib/vehicle-capacity'
import { compressImage } from '@/utils/compressImage'
import CameraCaptureModal from '@/components/CameraCaptureModal'
import RentalWindowPicker from '@/components/mover/RentalWindowPicker'
import MotorInsuranceField from '@/components/mover/MotorInsuranceField'
import VehiclePhotoField from '@/components/mover/VehiclePhotoField'
import {
  BusinessInsuranceField,
  CertificateFields,
  ResidenceFields,
  residenceDocTypeLabel,
} from '@/components/mover/VettingFields'
import {
  canGoNext as stepCanGoNext,
  onboardingRentalWindow,
  stepsForOwnership,
  vehicleStepSkipped,
  type CompleteProfileFields,
  type CompleteProfileStep,
} from '@/lib/complete-profile-validation'
import { countryFlag, countryName, localizedCountryName } from '@/lib/countryCode'
import { SUPPORTED_COUNTRIES } from '@/lib/supportedCountries'
import { useMarkets } from '@/hooks/useMarkets'
import { submitVehicle, uploadVehiclePhoto } from '@/lib/vehicle-client'
import type { RentalWindowInput, VehicleOwnership } from '@/lib/vehicle-service'
import { DEFAULT_UNCERTIFIED_DAILY_MOVE_CAP, type ResidenceDocType } from '@/lib/vetting'
import { fetchDailyCap, uploadVettingPhoto } from '@/lib/vetting-client'
import { minExpiryDate, vettingErrorKey, vettingStepErrors } from '@/lib/vetting-form'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  TruckIcon,
  IdentificationIcon,
  ClipboardDocumentCheckIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ShieldCheckIcon,
  KeyIcon,
  CameraIcon,
  ArrowUpTrayIcon,
  DocumentCheckIcon,
} from '@heroicons/react/24/outline'

/**
 * Option lists persist a stable value and look the label up at render time —
 * never the other way round (catalog conventions §5). Nothing below derives a
 * value FROM a label.
 */
const VEHICLE_TYPES: { value: string; key: 'smallVan' | 'mediumTruck' | 'largeTruck' }[] = [
  { value: 'small_van', key: 'smallVan' },
  { value: 'medium_truck', key: 'mediumTruck' },
  { value: 'large_truck', key: 'largeTruck' },
]

/**
 * `value` is the English language *name* because that is what
 * `mover_profiles.languages` already holds and what the client-facing move
 * pages render straight out of the document. It is a fixed literal, so the wire
 * format stays stable; `code` exists only to name the option in the reader's
 * language. Persisting BCP-47 codes instead (and backfilling the legacy rows)
 * is the proper fix and is tracked outside this change.
 */
const LANGUAGES_OPTIONS: { value: string; code: string }[] = [
  { value: 'English', code: 'en' },
  { value: 'German', code: 'de' },
  { value: 'French', code: 'fr' },
  { value: 'Spanish', code: 'es' },
  { value: 'Turkish', code: 'tr' },
  { value: 'Arabic', code: 'ar' },
  { value: 'Polish', code: 'pl' },
  { value: 'Romanian', code: 'ro' },
  { value: 'Italian', code: 'it' },
  { value: 'Portuguese', code: 'pt' },
]

/**
 * The shared supported-country list (plan wave-2026-10/4 C3/C7), live markets
 * first. The option value is the ISO2 code; the profile stores the code AND
 * the English name (`primaryCountry`, the legacy display/sanctions field),
 * derived through the shared resolver — never from a label.
 */
const COMPILED_ORDER: string[] = [...SUPPORTED_COUNTRIES]
  .sort((a, b) => Number(b.live) - Number(a.live))
  .map((c) => c.code)

/**
 * The operator's markets (`platform_config.supported_countries`, via
 * `useMarkets`), in the compiled order with markets the compiled list does not
 * know (Ghana) after it. The compiled list alone left a driver in a market the
 * operator opened unable to register on the web (P6 pass 2026-11-29).
 */
function countryOptionsFrom(markets: readonly { code: string }[]): string[] {
  const codes = new Set(markets.map((m) => m.code))
  const known = COMPILED_ORDER.filter((c) => codes.has(c))
  const extra = [...codes].filter((c) => !COMPILED_ORDER.includes(c))
  return [...known, ...extra]
}

type Step = CompleteProfileStep

/** Icon per step. Order comes from `stepsForOwnership` (a rental driver skips
 *  the vehicle step — master D10). The label is resolved during render so a
 *  language switch is picked up. */
const STEP_ICONS: Record<Step, typeof TruckIcon> = {
  personal: IdentificationIcon,
  verification: ShieldCheckIcon,
  residence: DocumentCheckIcon,
  ownership: KeyIcon,
  vehicle: TruckIcon,
  experience: ClipboardDocumentCheckIcon,
  review: CheckCircleIcon,
}

type PhotoKind = 'license' | 'selfie' | 'front' | 'rear' | 'full' | 'residenceFront' | 'residenceBack' | 'certificate'

/**
 * The required marker lives here rather than in the catalog (catalog
 * conventions §5a, rule S4: "the asterisk is a property of the field, not of
 * the word"). This page is where that property is actually known — `canGoNext`
 * below refuses to advance the wizard without exactly the fields that use this
 * label, so the marker and the gate cannot drift apart.
 *
 * The marker is `aria-hidden` wherever the control itself carries
 * `aria-required`, which is what assistive tech announces; a bare "*" read
 * aloud as "star" is noise on top of it. Two fields have no single control to
 * put `aria-required` on — the selfie upload (the file input is visually
 * hidden) and the languages chip group — so there the marker stays in the
 * accessibility tree, exactly as the "*" in the old label text did.
 */
function RequiredLabel({
  children,
  className = 'mb-1',
  markerHiddenFromAT = true,
}: {
  children: ReactNode
  className?: string
  markerHiddenFromAT?: boolean
}) {
  return (
    <label className={`${className} block text-sm font-medium text-neutral-700 dark:text-neutral-300`}>
      {children}
      <span aria-hidden={markerHiddenFromAT || undefined} className="ml-0.5 text-red-500">
        *
      </span>
    </label>
  )
}

export default function CompleteProfilePage() {
  const { user, refreshProfile, updateUser } = useAuth()
  const router = useRouter()
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const markets = useMarkets()
  const countryOptions = useMemo(() => countryOptionsFrom(markets), [markets])

  const [currentStep, setCurrentStep] = useState<Step>('personal')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  // D10: the profile is saved even when the follow-up vehicle call fails; the
  // dashboard then prompts for the vehicle. This carries that message.
  const [vehicleWarning, setVehicleWarning] = useState('')
  const licensePhotoRef = useRef<HTMLInputElement>(null)
  const selfiePhotoRef = useRef<HTMLInputElement>(null)
  // Which field the live-camera modal is capturing for. The selfie opens the
  // front camera; the licence and the three vehicle photos the back one.
  const [cameraFor, setCameraFor] = useState<PhotoKind | null>(null)
  // The daily limit named in the certificate notice (plan legal/7 V2). Read
  // from the server's config; the default stands in until, or unless, it loads.
  const [dailyCap, setDailyCap] = useState(DEFAULT_UNCERTIFIED_DAILY_MOVE_CAP)
  useEffect(() => {
    let cancelled = false
    void fetchDailyCap().then((cap) => {
      if (!cancelled) setDailyCap(cap)
    })
    return () => {
      cancelled = true
    }
  }, [])
  // One clock reading for the valid-until rule, so *Next* does not flicker.
  const [nowMs] = useState(() => Date.now())

  // Form state
  const [form, setForm] = useState({
    fullName: user?.fullName || '',
    phone: user?.phone || '',
    driversLicense: '',
    driversLicensePhoto: null as File | null,
    driversLicensePhotoPreview: '',
    selfiePhoto: null as File | null,
    selfiePhotoPreview: '',
    socialSecurityNumber: '',
    taxNumber: '',
    vatId: '',
    businessStreet: '',
    businessPostcode: '',
    primaryCity: '',
    primaryCountry: '',
    countryCode: '',
    // Residence status step (plan legal/7): the identity document, the moving
    // certificate question and the business-insurance declaration.
    residenceDocType: '' as ResidenceDocType | '',
    residenceFrontPhoto: null as File | null,
    residenceFrontPreview: '',
    residenceBackPhoto: null as File | null,
    residenceBackPreview: '',
    residenceDocExpiresAt: '',
    hasMovingCertificate: null as boolean | null,
    certificatePhoto: null as File | null,
    certificatePreview: '',
    hasBusinessInsurance: null as boolean | null,
    vehicleOwnership: '' as VehicleOwnership | '',
    frontPlatePhoto: null as File | null,
    frontPlatePreview: '',
    rearPlatePhoto: null as File | null,
    rearPlatePreview: '',
    fullVehiclePhoto: null as File | null,
    fullVehiclePreview: '',
    vehicleBrand: '',
    vehicleModel: '',
    vehicleYear: '',
    vehicleCapacity: '',
    vehicleGrossWeightKg: '',
    vehicleHasTrailer: false,
    vehicleTrailerGrossWeightKg: '',
    vehicleRegistration: '',
    vehicleType: '' as string,
    // "Does this vehicle have motor liability insurance?" (plan legal/7 V3).
    vehicleHasMotorInsurance: null as boolean | null,
    // Rental window for a rented driver's vehicle (plan wave-2026-10/1 R1).
    rental: { hours: 24, endAt: null, provider: '' } as RentalWindowInput,
    yearsExperience: '',
    languages: [] as string[],
  })

  // Sync form with user data once auth finishes loading
  useEffect(() => {
    if (user) {
      setForm((prev) => ({
        ...prev,
        fullName: prev.fullName || user.fullName || '',
        phone: prev.phone || user.phone || '',
      }))
    }
  }, [user])

  // Revoke blob URLs when previews change or component unmounts
  useEffect(() => {
    return () => {
      if (form.driversLicensePhotoPreview) URL.revokeObjectURL(form.driversLicensePhotoPreview)
      if (form.selfiePhotoPreview) URL.revokeObjectURL(form.selfiePhotoPreview)
      if (form.frontPlatePreview) URL.revokeObjectURL(form.frontPlatePreview)
      if (form.rearPlatePreview) URL.revokeObjectURL(form.rearPlatePreview)
      if (form.fullVehiclePreview) URL.revokeObjectURL(form.fullVehiclePreview)
      if (form.residenceFrontPreview) URL.revokeObjectURL(form.residenceFrontPreview)
      if (form.residenceBackPreview) URL.revokeObjectURL(form.residenceBackPreview)
      if (form.certificatePreview) URL.revokeObjectURL(form.certificatePreview)
    }
  }, [
    form.driversLicensePhotoPreview,
    form.selfiePhotoPreview,
    form.frontPlatePreview,
    form.rearPlatePreview,
    form.fullVehiclePreview,
    form.residenceFrontPreview,
    form.residenceBackPreview,
    form.certificatePreview,
  ])

  const updateForm = (updates: Partial<typeof form>) => {
    setForm((prev) => ({ ...prev, ...updates }))
  }

  /** One setter for every photo field, whichever path (camera / file) produced the file. */
  const setPhoto = (kind: PhotoKind, file: File) => {
    const preview = URL.createObjectURL(file)
    switch (kind) {
      case 'license':
        return updateForm({ driversLicensePhoto: file, driversLicensePhotoPreview: preview })
      case 'selfie':
        return updateForm({ selfiePhoto: file, selfiePhotoPreview: preview })
      case 'front':
        return updateForm({ frontPlatePhoto: file, frontPlatePreview: preview })
      case 'rear':
        return updateForm({ rearPlatePhoto: file, rearPlatePreview: preview })
      case 'full':
        return updateForm({ fullVehiclePhoto: file, fullVehiclePreview: preview })
      case 'residenceFront':
        return updateForm({ residenceFrontPhoto: file, residenceFrontPreview: preview })
      case 'residenceBack':
        return updateForm({ residenceBackPhoto: file, residenceBackPreview: preview })
      case 'certificate':
        return updateForm({ certificatePhoto: file, certificatePreview: preview })
    }
  }

  const handleCameraCapture = (file: File) => {
    if (cameraFor) setPhoto(cameraFor, file)
    setCameraFor(null)
  }

  const STEPS = stepsForOwnership(form.vehicleOwnership).map((key) => ({ key, icon: STEP_ICONS[key] }))
  const stepIdx = STEPS.findIndex((s) => s.key === currentStep)

  // The rule lives in `lib/complete-profile-validation.ts` (unit-tested); the
  // page only maps `File | null` to presence booleans.
  const validationFields = (): CompleteProfileFields => ({
      fullName: form.fullName,
      phone: form.phone,
      driversLicense: form.driversLicense,
      primaryCity: form.primaryCity,
      primaryCountry: form.primaryCountry,
      socialSecurityNumber: form.socialSecurityNumber,
      taxNumber: form.taxNumber,
      hasSelfiePhoto: form.selfiePhoto !== null,
      residenceDocType: form.residenceDocType,
      hasResidenceDocFront: form.residenceFrontPhoto !== null,
      hasResidenceDocBack: form.residenceBackPhoto !== null,
      residenceDocExpiresAt: form.residenceDocExpiresAt,
      hasMovingCertificate: form.hasMovingCertificate,
      hasMovingCertificatePhoto: form.certificatePhoto !== null,
      hasBusinessInsurance: form.hasBusinessInsurance,
      vehicleOwnership: form.vehicleOwnership,
      vehicleBrand: form.vehicleBrand,
      vehicleModel: form.vehicleModel,
      vehicleYear: form.vehicleYear,
      vehicleCapacity: form.vehicleCapacity,
      vehicleGrossWeightKg: form.vehicleGrossWeightKg,
      vehicleHasTrailer: form.vehicleHasTrailer,
      vehicleTrailerGrossWeightKg: form.vehicleTrailerGrossWeightKg,
      vehicleRegistration: form.vehicleRegistration,
      vehicleType: form.vehicleType,
      hasFrontPlatePhoto: form.frontPlatePhoto !== null,
      hasRearPlatePhoto: form.rearPlatePhoto !== null,
      hasFullVehiclePhoto: form.fullVehiclePhoto !== null,
      vehicleHasMotorInsurance: form.vehicleHasMotorInsurance,
      rentalHours: form.rental.hours != null ? String(form.rental.hours) : '',
      rentalEndAt: form.rental.endAt ?? '',
      yearsExperience: form.yearsExperience,
      languages: form.languages,
  })
  const canGoNext = () => stepCanGoNext(currentStep, validationFields(), nowMs)
  // What still stops the residence step, said next to the disabled *Next*.
  const residenceStepProblem = currentStep === 'residence' ? (vettingStepErrors(validationFields(), nowMs)[0] ?? null) : null
  const rentalSkipped = form.vehicleOwnership === 'rented' && vehicleStepSkipped(validationFields())

  const goNext = () => {
    if (stepIdx < STEPS.length - 1) {
      setError('')
      setCurrentStep(STEPS[stepIdx + 1].key)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const goBack = () => {
    if (stepIdx > 0) {
      setError('')
      setCurrentStep(STEPS[stepIdx - 1].key)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const handleSubmit = async () => {
    setIsSubmitting(true)
    setError('')
    try {
      // Upload driver's license photo if provided
      let driversLicensePhotoUrl = ''
      if (form.driversLicensePhoto) {
        const compressed = await compressImage(form.driversLicensePhoto)
        const photoFormData = new FormData()
        photoFormData.append('file', compressed)
        photoFormData.append('bucket', 'PROFILE_PHOTOS')
        photoFormData.append('purpose', 'license')
        const uploadRes = await fetch('/api/user/upload-photo', {
          method: 'POST',
          body: photoFormData,
        })
        if (!uploadRes.ok) {
          const uploadErr = await uploadRes.json().catch(() => ({}))
          throw new Error(uploadErr.error || t('errors:mover.licenseUploadFailed'))
        }
        const uploadData = await uploadRes.json()
        driversLicensePhotoUrl = uploadData.photoUrl
      }

      // Upload selfie photo (required)
      let selfiePhotoUrl = ''
      if (form.selfiePhoto) {
        const compressed = await compressImage(form.selfiePhoto)
        const selfieFormData = new FormData()
        selfieFormData.append('file', compressed)
        selfieFormData.append('bucket', 'PROFILE_PHOTOS')
        selfieFormData.append('purpose', 'selfie')
        const selfieRes = await fetch('/api/user/upload-photo', {
          method: 'POST',
          body: selfieFormData,
        })
        if (!selfieRes.ok) {
          const selfieErr = await selfieRes.json().catch(() => ({}))
          throw new Error(selfieErr.error || t('errors:mover.selfieUploadFailed'))
        }
        const selfieData = await selfieRes.json()
        selfiePhotoUrl = selfieData.photoUrl
      } else {
        throw new Error(t('errors:mover.selfieRequired'))
      }

      // Residence document and moving certificate (plan legal/7): stored
      // readable by the uploader only; the review team reads them in admin.
      if (!form.residenceDocType || !form.residenceFrontPhoto || !form.residenceBackPhoto) {
        throw new Error(t('errors:vetting.residencePhotosRequired'))
      }
      const [residenceDocFront, residenceDocBack, movingCertificatePhoto] = await Promise.all([
        uploadVettingPhoto(form.residenceFrontPhoto, 'residence'),
        uploadVettingPhoto(form.residenceBackPhoto, 'residence'),
        form.hasMovingCertificate === true && form.certificatePhoto
          ? uploadVettingPhoto(form.certificatePhoto, 'certificate')
          : Promise.resolve(undefined),
      ])

      // Submit mover profile (includes personal info)
      const res = await fetch('/api/mover/submit-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: form.fullName,
          phone: form.phone,
          driversLicense: form.driversLicense,
          driversLicensePhoto: driversLicensePhotoUrl || undefined,
          selfiePhoto: selfiePhotoUrl || undefined,
          socialSecurityNumber: form.socialSecurityNumber,
          taxNumber: form.taxNumber,
          vatId: form.vatId,
          businessStreet: form.businessStreet,
          businessPostcode: form.businessPostcode,
          primaryCity: form.primaryCity,
          primaryCountry: form.primaryCountry,
          countryCode: form.countryCode || undefined,
          // Master D10: the profile carries the ownership declaration only;
          // the vehicle is submitted as its own record right after.
          vehicleOwnership: form.vehicleOwnership || 'owned',
          // Driver vetting (plan legal/7): reviewed by an admin, beside the profile.
          residenceDocType: form.residenceDocType,
          residenceDocFront,
          residenceDocBack,
          residenceDocExpiresAt: form.residenceDocExpiresAt || undefined,
          hasMovingCertificate: form.hasMovingCertificate === true,
          movingCertificatePhoto,
          hasBusinessInsurance: form.hasBusinessInsurance === true,
          languages: form.languages,
          yearsExperience: Number(form.yearsExperience),
        }),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || t('errors:mover.profileSubmitFailed'))
      }

      // Second call: the driver's vehicle (same evidence standard for owned and
      // rented — D5; a rental carries its window, plan wave-2026-10/1 §7). A
      // rental driver who skipped the step adds it later. A failure here does
      // not undo the profile: `vehicleStatus` stays `none` and the dashboard prompts.
      let vehicleFailed = false
      const registerVehicle =
        (form.vehicleOwnership === 'owned' || (form.vehicleOwnership === 'rented' && !rentalSkipped)) &&
        form.frontPlatePhoto &&
        form.rearPlatePhoto &&
        form.fullVehiclePhoto
      if (registerVehicle && form.frontPlatePhoto && form.rearPlatePhoto && form.fullVehiclePhoto) {
        try {
          const [frontPlatePhoto, rearPlatePhoto, fullVehiclePhoto] = await Promise.all([
            uploadVehiclePhoto(form.frontPlatePhoto),
            uploadVehiclePhoto(form.rearPlatePhoto),
            uploadVehiclePhoto(form.fullVehiclePhoto),
          ])
          await submitVehicle({
            ownership: form.vehicleOwnership === 'rented' ? 'rented' : 'owned',
            rental: form.vehicleOwnership === 'rented' ? form.rental : null,
            registrationNumber: form.vehicleRegistration.trim(),
            brand: form.vehicleBrand.trim(),
            model: form.vehicleModel.trim(),
            year: form.vehicleYear.trim() || undefined,
            vehicleType: form.vehicleType,
            capacityM3: form.vehicleCapacity.trim() || null,
            grossWeightKg: form.vehicleGrossWeightKg.trim() || null,
            hasTrailer: form.vehicleHasTrailer,
            trailerGrossWeightKg: form.vehicleHasTrailer ? form.vehicleTrailerGrossWeightKg.trim() || null : null,
            frontPlatePhoto,
            rearPlatePhoto,
            fullVehiclePhoto,
            hasMotorInsurance: form.vehicleHasMotorInsurance === true,
            source: 'registration',
          })
        } catch (vehicleErr) {
          vehicleFailed = true
          setVehicleWarning(
            t('web:mover.onboarding.vehicleSubmitFailed', {
              error: vehicleErr instanceof Error ? vehicleErr.message : '',
            }),
          )
        }
      }

      // Refresh auth context to pick up the new mover profile
      updateUser({ userType: 'mover' })
      await refreshProfile()

      setSuccess(true)
      // Redirect to dashboard after brief delay — unless the vehicle call
      // failed: that warning has to be read and acted on, not flashed for 2 s.
      if (!vehicleFailed) setTimeout(() => router.push('/dashboard'), 2000)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errors:generic.title'))
    } finally {
      setIsSubmitting(false)
    }
  }

  if (success) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-4">
        <div className="max-w-md text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-100 dark:bg-green-900/30">
            <CheckCircleIcon className="h-8 w-8 text-green-600 dark:text-green-400" />
          </div>
          <h2 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
            {t('web:mover.onboarding.done.title')}
          </h2>
          <p className="mt-2 text-neutral-500 dark:text-neutral-400">
            {t('web:mover.onboarding.done.subtitle')}
            {!vehicleWarning && <> {t('web:mover.onboarding.done.redirect')}</>}
          </p>
          {vehicleWarning && (
            <>
              <p role="alert" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                {vehicleWarning}
              </p>
              <Link
                href="/vehicle/setup?mode=add"
                className="mt-4 inline-flex items-center justify-center rounded-full bg-primary-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-primary-700"
              >
                {t('web:mover.vehicle.action.add.cta')}
              </Link>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 pb-24 lg:p-6 lg:pb-6">
      {/* Header */}
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
          {t('web:mover.onboarding.title')}
        </h1>
        <p className="mt-1 text-neutral-500 dark:text-neutral-400">
          {t('web:mover.onboarding.subtitle')}
        </p>
      </div>

      {/* Progress Steps */}
      <div className="mb-8">
        <div className="flex items-center justify-between">
          {STEPS.map((step, idx) => {
            const isActive = idx === stepIdx
            const isCompleted = idx < stepIdx
            // i18n-keys: web:mover.onboarding.step.personal.label, web:mover.onboarding.step.verification.label, web:mover.onboarding.step.residence.label, web:mover.onboarding.step.ownership.label, web:mover.onboarding.step.vehicle.label, web:mover.onboarding.step.experience.label, web:mover.onboarding.step.review.label
            const stepLabel = t(`web:mover.onboarding.step.${step.key}.label`)
            return (
              <div key={step.key} className="flex flex-1 items-center">
                <div className="flex flex-col items-center">
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors sm:h-10 sm:w-10 ${
                      isCompleted
                        ? 'bg-primary-600 text-white'
                        : isActive
                          ? 'bg-primary-100 text-primary-700 ring-2 ring-primary-600 dark:bg-primary-900/30 dark:text-primary-400'
                          : 'bg-neutral-100 text-neutral-400 dark:bg-neutral-700'
                    }`}
                  >
                    {isCompleted ? (
                      <CheckCircleIcon className="h-5 w-5" />
                    ) : (
                      <step.icon className="h-5 w-5" />
                    )}
                  </div>
                  <span
                    className={`mt-1.5 hidden text-xs font-medium sm:block ${
                      isActive
                        ? 'text-primary-700 dark:text-primary-400'
                        : isCompleted
                          ? 'text-primary-600'
                          : 'text-neutral-400'
                    }`}
                  >
                    {stepLabel}
                  </span>
                </div>
                {idx < STEPS.length - 1 && (
                  <div
                    className={`mx-1 h-0.5 flex-1 rounded sm:mx-2 ${
                      idx < stepIdx ? 'bg-primary-600' : 'bg-neutral-200 dark:bg-neutral-700'
                    }`}
                  />
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Form Card */}
      <div className="mx-auto max-w-2xl rounded-2xl bg-white p-4 shadow-sm sm:p-6 dark:bg-neutral-800">
        {/* Step 1: Personal Info */}
        {currentStep === 'personal' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('profile:section.personal.title')}
            </h2>
            <div>
              <RequiredLabel>
                {t('common:field.fullName.label')}
              </RequiredLabel>
              <input
                type="text"
                value={form.fullName}
                aria-required="true"
                onChange={(e) => updateForm({ fullName: e.target.value })}
                placeholder={t('common:field.fullName.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
            </div>
            <div>
              <RequiredLabel>
                {t('common:field.phone.label')}
              </RequiredLabel>
              <input
                type="tel"
                value={form.phone}
                aria-required="true"
                onChange={(e) => updateForm({ phone: e.target.value })}
                placeholder={t('web:mover.field.phone.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
            </div>
            <div>
              <RequiredLabel>
                {t('web:mover.field.licenseNumber.label')}
              </RequiredLabel>
              <input
                type="text"
                value={form.driversLicense}
                aria-required="true"
                onChange={(e) => updateForm({ driversLicense: e.target.value })}
                placeholder={t('web:mover.field.licenseNumber.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
            </div>
          </div>
        )}

        {/* Step 2: Verification & Location */}
        {currentStep === 'verification' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('web:mover.section.verification.title')}
            </h2>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {t('web:mover.section.verification.helper')}
            </p>

            {/* Driver's License Photo */}
            <div>
              <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                {t('web:mover.field.licensePhoto.label')}
              </label>
              <input
                ref={licensePhotoRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    updateForm({
                      driversLicensePhoto: file,
                      driversLicensePhotoPreview: URL.createObjectURL(file),
                    })
                  }
                }}
              />
              {form.driversLicensePhotoPreview ? (
                <div className="relative">
                  <img
                    src={form.driversLicensePhotoPreview}
                    alt={t('web:mover.field.licensePhoto.a11y')}
                    className="h-40 w-full rounded-xl object-cover border border-neutral-200 dark:border-neutral-700"
                  />
                  <div className="absolute bottom-2 right-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setCameraFor('license')}
                      className="rounded-full bg-white/90 dark:bg-neutral-800/90 px-3 py-1.5 text-xs font-medium shadow transition hover:bg-white"
                    >
                      {t('web:mover.upload.takePhoto.cta')}
                    </button>
                    <button
                      type="button"
                      onClick={() => licensePhotoRef.current?.click()}
                      className="rounded-full bg-white/90 dark:bg-neutral-800/90 px-3 py-1.5 text-xs font-medium shadow transition hover:bg-white"
                    >
                      {t('web:mover.upload.fromDevice.cta')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setCameraFor('license')}
                    className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-300 py-8 text-sm text-neutral-500 transition hover:border-primary-400 hover:text-primary-600 dark:border-neutral-600 dark:hover:border-primary-500"
                  >
                    <CameraIcon className="h-5 w-5" />
                    {t('web:mover.upload.takePhoto.cta')}
                  </button>
                  <button
                    type="button"
                    onClick={() => licensePhotoRef.current?.click()}
                    className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-300 py-8 text-sm text-neutral-500 transition hover:border-primary-400 hover:text-primary-600 dark:border-neutral-600 dark:hover:border-primary-500"
                  >
                    <ArrowUpTrayIcon className="h-5 w-5" />
                    {t('web:mover.upload.fromDevice.cta')}
                  </button>
                </div>
              )}
              <p className="mt-1 text-xs text-neutral-400">
                {t('web:mover.field.licensePhoto.helper')}
              </p>
            </div>

            {/* SSN */}
            <div>
              <RequiredLabel>
                {t('web:mover.field.ssn.label')}
              </RequiredLabel>
              <input
                type="password"
                value={form.socialSecurityNumber}
                aria-required="true"
                onChange={(e) => updateForm({ socialSecurityNumber: e.target.value })}
                placeholder={t('web:mover.field.ssn.placeholder')}
                autoComplete="off"
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
              <p className="mt-1 text-xs text-neutral-400">
                {t('web:mover.field.ssn.helper')}
              </p>
            </div>

            {/* Tax Number */}
            <div>
              <RequiredLabel>
                {t('web:mover.field.taxId.label')}
              </RequiredLabel>
              <input
                type="text"
                value={form.taxNumber}
                aria-required="true"
                onChange={(e) => updateForm({ taxNumber: e.target.value })}
                placeholder={t('web:mover.field.taxId.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
              <p className="mt-1 text-xs text-neutral-400">
                {t('web:mover.field.taxId.helper')}
              </p>
            </div>

            {/* VAT ID + business address — feed the monthly tax statement header (T8) */}
            <div>
              <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                {t('web:mover.field.vatId.label')}
              </label>
              <input
                type="text"
                value={form.vatId}
                onChange={(e) => updateForm({ vatId: e.target.value })}
                placeholder={t('web:mover.field.vatId.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
              <p className="mt-1 text-xs text-neutral-400">
                {t('web:mover.field.vatId.helper')}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('web:mover.field.businessStreet.label')}
                </label>
                <input
                  type="text"
                  value={form.businessStreet}
                  onChange={(e) => updateForm({ businessStreet: e.target.value })}
                  placeholder={t('web:mover.field.businessStreet.placeholder')}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('web:mover.field.postcode.label')}
                </label>
                <input
                  type="text"
                  value={form.businessPostcode}
                  onChange={(e) => updateForm({ businessPostcode: e.target.value })}
                  placeholder={t('web:mover.field.postcode.placeholder')}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
            </div>

            {/* Selfie Upload */}
            <div>
              <RequiredLabel markerHiddenFromAT={false}>
                {t('web:mover.field.selfie.label')}
              </RequiredLabel>
              <input
                ref={selfiePhotoRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    updateForm({
                      selfiePhoto: file,
                      selfiePhotoPreview: URL.createObjectURL(file),
                    })
                  }
                }}
              />
              {form.selfiePhotoPreview ? (
                <div className="relative">
                  <img
                    src={form.selfiePhotoPreview}
                    alt={t('web:mover.field.selfie.a11y')}
                    className="h-48 w-48 rounded-full object-cover border-4 border-primary-500 mx-auto"
                  />
                  <div className="absolute bottom-0 left-1/2 flex -translate-x-1/2 translate-y-1/2 gap-2">
                    <button
                      type="button"
                      onClick={() => setCameraFor('selfie')}
                      className="whitespace-nowrap rounded-full bg-white/90 dark:bg-neutral-800/90 px-3 py-1.5 text-xs font-medium shadow transition hover:bg-white"
                    >
                      {t('web:mover.field.selfie.retake.cta')}
                    </button>
                    <button
                      type="button"
                      onClick={() => selfiePhotoRef.current?.click()}
                      className="whitespace-nowrap rounded-full bg-white/90 dark:bg-neutral-800/90 px-3 py-1.5 text-xs font-medium shadow transition hover:bg-white"
                    >
                      {t('web:mover.upload.fromDevice.cta')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setCameraFor('selfie')}
                    className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-300 py-8 text-sm text-neutral-500 transition hover:border-primary-400 hover:text-primary-600 dark:border-neutral-600 dark:hover:border-primary-500"
                  >
                    <CameraIcon className="h-5 w-5" />
                    {t('web:mover.upload.takePhoto.cta')}
                  </button>
                  <button
                    type="button"
                    onClick={() => selfiePhotoRef.current?.click()}
                    className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-300 py-8 text-sm text-neutral-500 transition hover:border-primary-400 hover:text-primary-600 dark:border-neutral-600 dark:hover:border-primary-500"
                  >
                    <ArrowUpTrayIcon className="h-5 w-5" />
                    {t('web:mover.upload.fromDevice.cta')}
                  </button>
                </div>
              )}
              <p className="mt-1 text-xs text-neutral-400">
                {t('web:mover.field.selfie.helper')}
              </p>
            </div>

            {/* Country */}
            <div>
              <RequiredLabel>
                {t('common:field.country.label')}
              </RequiredLabel>
              <select
                value={form.countryCode}
                aria-required="true"
                onChange={(e) =>
                  updateForm({ countryCode: e.target.value, primaryCountry: countryName(e.target.value) ?? '' })
                }
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              >
                <option value="">{t('common:field.country.placeholder')}</option>
                {countryOptions.map((code) => (
                  <option key={code} value={code}>
                    {countryFlag(code)} {localizedCountryName(code, locale)}
                  </option>
                ))}
              </select>
            </div>

            {/* City */}
            <div>
              <RequiredLabel>
                {t('common:field.city.label')}
              </RequiredLabel>
              <input
                type="text"
                value={form.primaryCity}
                aria-required="true"
                onChange={(e) => updateForm({ primaryCity: e.target.value })}
                placeholder={t('common:field.city.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
              <p className="mt-1 text-xs text-neutral-400">
                {t('web:mover.field.city.helper')}
              </p>
            </div>
          </div>
        )}

        {/* Residence status (plan legal/7): identity document, moving certificate, business insurance */}
        {currentStep === 'residence' && (
          <div className="space-y-6">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('web:mover.vetting.residence.title')}
            </h2>
            <ResidenceFields
              docType={form.residenceDocType}
              onDocType={(residenceDocType) => updateForm({ residenceDocType })}
              frontPreview={form.residenceFrontPreview || null}
              backPreview={form.residenceBackPreview || null}
              expiresAt={form.residenceDocExpiresAt}
              onExpiresAt={(residenceDocExpiresAt) => updateForm({ residenceDocExpiresAt })}
              minExpiresAt={minExpiryDate(nowMs)}
              onTakePhoto={setCameraFor}
              onFile={setPhoto}
            />
            <hr className="border-neutral-200 dark:border-neutral-700" />
            <CertificateFields
              answer={form.hasMovingCertificate}
              onAnswer={(hasMovingCertificate) => updateForm({ hasMovingCertificate })}
              photoPreview={form.certificatePreview || null}
              cap={dailyCap}
              onTakePhoto={setCameraFor}
              onFile={setPhoto}
            />
            <hr className="border-neutral-200 dark:border-neutral-700" />
            <BusinessInsuranceField
              answer={form.hasBusinessInsurance}
              onAnswer={(hasBusinessInsurance) => updateForm({ hasBusinessInsurance })}
            />
            {residenceStepProblem && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">{t(vettingErrorKey(residenceStepProblem))}</p>
            )}
          </div>
        )}

        {/* Step 3: Ownership — decides whether the vehicle step follows (D10) */}
        {currentStep === 'ownership' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('web:mover.onboarding.ownership.title')}
            </h2>
            <RequiredLabel className="mb-2" markerHiddenFromAT={false}>
              {t('booking:vehicle.ownership.label')}
            </RequiredLabel>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(['owned', 'rented'] as const).map((value) => (
                <label
                  key={value}
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors ${
                    form.vehicleOwnership === value
                      ? 'border-primary-500 bg-primary-50 dark:border-primary-400 dark:bg-primary-900/20'
                      : 'border-neutral-200 hover:border-neutral-300 dark:border-neutral-700 dark:hover:border-neutral-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="vehicleOwnership"
                    value={value}
                    checked={form.vehicleOwnership === value}
                    onChange={() => updateForm({ vehicleOwnership: value })}
                    className="sr-only"
                  />
                  {value === 'owned' ? (
                    <KeyIcon className="mt-0.5 h-6 w-6 flex-shrink-0 text-neutral-500" />
                  ) : (
                    <TruckIcon className="mt-0.5 h-6 w-6 flex-shrink-0 text-neutral-500" />
                  )}
                  <div>
                    {/* i18n-keys: common:vehicleOwnership.owned.label, common:vehicleOwnership.rented.label */}
                    <p className="font-medium text-neutral-900 dark:text-neutral-100">
                      {t(`common:vehicleOwnership.${value}.label`)}
                    </p>
                    {/* i18n-keys: booking:vehicle.ownership.owned.helper, booking:vehicle.ownership.rented.helper */}
                    <p className="text-sm text-neutral-500 dark:text-neutral-400">
                      {t(`booking:vehicle.ownership.${value}.helper`)}
                    </p>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Step 4: Vehicle Details — owned drivers, and rented drivers with their rental period (skippable) */}

        {currentStep === 'vehicle' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('booking:vehicle.title')}
            </h2>
            {form.vehicleOwnership === 'rented' && (
              <>
                <p className="rounded-xl bg-primary-50 p-3 text-sm text-primary-800 dark:bg-primary-900/20 dark:text-primary-200">
                  {t('web:mover.onboarding.vehicle.rentalIntro')}
                </p>
                <RentalWindowPicker value={form.rental} onChange={(rental) => updateForm({ rental })} />
              </>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('booking:vehicle.brand.label')}
                </label>
                <input
                  type="text"
                  value={form.vehicleBrand}
                  onChange={(e) => updateForm({ vehicleBrand: e.target.value })}
                  placeholder={t('booking:vehicle.brand.placeholder')}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('booking:vehicle.model.label')}
                </label>
                <input
                  type="text"
                  value={form.vehicleModel}
                  onChange={(e) => updateForm({ vehicleModel: e.target.value })}
                  placeholder={t('booking:vehicle.model.placeholder')}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('booking:vehicle.year.label')}
                </label>
                <input
                  type="text"
                  value={form.vehicleYear}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, '').slice(0, 4)
                    updateForm({ vehicleYear: val })
                  }}
                  placeholder={t('booking:vehicle.year.placeholder')}
                  inputMode="numeric"
                  maxLength={4}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('booking:vehicle.capacity.label')}
                </label>
                <input
                  type="text"
                  value={form.vehicleCapacity}
                  onChange={(e) => updateForm({ vehicleCapacity: e.target.value })}
                  placeholder={t('booking:vehicle.capacity.placeholder')}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
            </div>
            {/* 3.5 t rule (plan legal/1.scope-lock S4): vehicle plus trailer may
                not exceed 3,500 kg permissible gross weight. */}
            <div>
              <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                {t('booking:vehicle.grossWeight.label')}
              </label>
              <input
                type="text"
                value={form.vehicleGrossWeightKg}
                onChange={(e) => updateForm({ vehicleGrossWeightKg: e.target.value.replace(/\D/g, '') })}
                placeholder={t('booking:vehicle.grossWeight.placeholder')}
                inputMode="numeric"
                maxLength={6}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{t('booking:vehicle.grossWeight.helper')}</p>
            </div>
            <label className="flex items-center gap-2 text-sm font-medium text-neutral-700 dark:text-neutral-300">
              <input
                type="checkbox"
                checked={form.vehicleHasTrailer}
                onChange={(e) => updateForm({ vehicleHasTrailer: e.target.checked })}
              />
              {t('booking:vehicle.trailer.label')}
            </label>
            {form.vehicleHasTrailer && (
              <div>
                <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('booking:vehicle.trailerWeight.label')}
                </label>
                <input
                  type="text"
                  value={form.vehicleTrailerGrossWeightKg}
                  onChange={(e) => updateForm({ vehicleTrailerGrossWeightKg: e.target.value.replace(/\D/g, '') })}
                  placeholder={t('booking:vehicle.trailerWeight.placeholder')}
                  inputMode="numeric"
                  maxLength={6}
                  className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
                />
              </div>
            )}
            <div>
              <label className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                {t('booking:vehicle.registration.label')}
              </label>
              <input
                type="text"
                value={form.vehicleRegistration}
                onChange={(e) => updateForm({ vehicleRegistration: e.target.value })}
                placeholder={t('booking:vehicle.registration.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 font-mono uppercase outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
              <p className="mt-1 text-xs text-neutral-400">{t('booking:vehicle.registration.helper')}</p>
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                {t('booking:vehicle.type.label')}
              </label>
              <div className="space-y-3">
                {VEHICLE_TYPES.map((v) => {
                  // i18n-keys: booking:vehicle.smallVan.label, booking:vehicle.mediumTruck.label, booking:vehicle.largeTruck.label
                  const typeLabel = t(`booking:vehicle.${v.key}.label`)
                  // i18n-keys: booking:vehicle.smallVan.helper, booking:vehicle.mediumTruck.helper, booking:vehicle.largeTruck.helper
                  // The band ("Up to 10 m³") is a business constant, formatted
                  // here rather than typed into eight translations of the blurb.
                  const typeHelper = t(`booking:vehicle.${v.key}.helper`, {
                    capacity: vehicleCapacityLabel(t, v.key),
                  })
                  return (
                  <label
                    key={v.value}
                    className={`flex cursor-pointer items-center rounded-xl border p-4 transition-colors ${
                      form.vehicleType === v.value
                        ? 'border-primary-500 bg-primary-50 dark:border-primary-400 dark:bg-primary-900/20'
                        : 'border-neutral-200 hover:border-neutral-300 dark:border-neutral-700 dark:hover:border-neutral-600'
                    }`}
                  >
                    <input
                      type="radio"
                      name="vehicleType"
                      value={v.value}
                      checked={form.vehicleType === v.value}
                      onChange={() => updateForm({ vehicleType: v.value })}
                      className="sr-only"
                    />
                    <TruckIcon className="mr-3 h-6 w-6 flex-shrink-0 text-neutral-500" />
                    <div>
                      <p className="font-medium text-neutral-900 dark:text-neutral-100">
                        {typeLabel}
                      </p>
                      <p className="text-sm text-neutral-500 dark:text-neutral-400">
                        {typeHelper}
                      </p>
                    </div>
                  </label>
                  )
                })}
              </div>
            </div>

            {/* Evidence — front plate, rear plate, full vehicle (master §7, D5) */}
            <div className="space-y-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                {t('booking:vehicle.evidence.title')}
              </h3>
              <VehiclePhotoField
                label={<RequiredLabel markerHiddenFromAT={false}>{t('booking:vehicle.plateFront.label')}</RequiredLabel>}
                helper={t('booking:vehicle.plateFront.helper')}
                alt={t('web:mover.vehicle.photo.front.a11y')}
                preview={form.frontPlatePreview || null}
                onTakePhoto={() => setCameraFor('front')}
                onFile={(f) => setPhoto('front', f)}
              />
              <VehiclePhotoField
                label={<RequiredLabel markerHiddenFromAT={false}>{t('booking:vehicle.plateRear.label')}</RequiredLabel>}
                helper={t('booking:vehicle.plateRear.helper')}
                alt={t('web:mover.vehicle.photo.rear.a11y')}
                preview={form.rearPlatePreview || null}
                onTakePhoto={() => setCameraFor('rear')}
                onFile={(f) => setPhoto('rear', f)}
              />
              <VehiclePhotoField
                label={<RequiredLabel markerHiddenFromAT={false}>{t('booking:vehicle.fullPhoto.label')}</RequiredLabel>}
                helper={t('booking:vehicle.fullPhoto.helper')}
                alt={t('web:mover.vehicle.photo.full.a11y')}
                preview={form.fullVehiclePreview || null}
                onTakePhoto={() => setCameraFor('full')}
                onFile={(f) => setPhoto('full', f)}
              />
            </div>
            {/* Motor liability insurance (plan legal/7 V3): required answer; "no" can be submitted but not approved. */}
            <MotorInsuranceField
              name="vehicleHasMotorInsurance"
              value={form.vehicleHasMotorInsurance}
              onChange={(vehicleHasMotorInsurance) => updateForm({ vehicleHasMotorInsurance })}
            />
            {form.vehicleOwnership === 'rented' && rentalSkipped && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">{t('web:mover.onboarding.vehicle.skip.helper')}</p>
            )}
          </div>
        )}

        {/* Step 5: Experience */}
        {currentStep === 'experience' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('web:mover.section.experience.title')}
            </h2>
            <div>
              <RequiredLabel>
                {t('web:mover.field.experience.label')}
              </RequiredLabel>
              <input
                type="number"
                min="0"
                max="50"
                value={form.yearsExperience}
                aria-required="true"
                onChange={(e) => updateForm({ yearsExperience: e.target.value })}
                placeholder={t('web:mover.field.experience.placeholder')}
                className="w-full rounded-xl border border-neutral-200 bg-transparent px-4 py-2.5 outline-none focus:border-primary-500 focus:ring-1 focus:ring-primary-500 dark:border-neutral-700"
              />
            </div>
            {/* The "Base Rate (€ per km)" input was here, with the note "Your
                rate will be used for custom quotes." That was not true: no
                quoting code in any app ever read mover_profiles.baseRate.
                Prices come from a platform rate card keyed on declared
                capability — vehicle class, crew size and load volume — so the
                field asked movers to set a number that changed nothing while
                telling them it set their earnings. See
                `.agent/plans/capability-pricing-design.md` §4.3. */}
            <div>
              <RequiredLabel className="mb-2" markerHiddenFromAT={false}>
                {t('web:mover.field.languages.label')}
              </RequiredLabel>
              <div className="flex flex-wrap gap-2">
                {LANGUAGES_OPTIONS.map((lang) => {
                  const isSelected = form.languages.includes(lang.value)
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      onClick={() =>
                        updateForm({
                          languages: isSelected
                            ? form.languages.filter((l) => l !== lang.value)
                            : [...form.languages, lang.value],
                        })
                      }
                      className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                        isSelected
                          ? 'bg-primary-600 text-white'
                          : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                      }`}
                    >
                      {languageName(lang.code, locale)}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )}

        {/* Step 6: Review */}
        {currentStep === 'review' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {t('web:mover.onboarding.review.title')}
            </h2>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {t('web:mover.onboarding.review.subtitle')}
            </p>

            <div className="space-y-4 rounded-xl bg-neutral-50 p-4 dark:bg-neutral-700/50">
              <div>
                <p className="text-xs font-medium uppercase text-neutral-400">
                  {t('web:mover.onboarding.step.personal.label')}
                </p>
                <p className="mt-1 text-sm text-neutral-900 dark:text-neutral-100">
                  {t('web:mover.onboarding.review.personal.value', {
                    name: form.fullName,
                    phone: form.phone,
                  })}
                </p>
                <p className="text-sm text-neutral-500">
                  {t('web:mover.onboarding.review.license.value', { number: form.driversLicense })}
                </p>
              </div>
              <hr className="border-neutral-200 dark:border-neutral-600" />
              <div>
                <p className="text-xs font-medium uppercase text-neutral-400">
                  {t('web:mover.onboarding.review.verification.title')}
                </p>
                <p className="mt-1 text-sm text-neutral-900 dark:text-neutral-100">
                  {t('web:mover.onboarding.review.location.value', {
                    city: form.primaryCity,
                    country: form.countryCode ? localizedCountryName(form.countryCode, locale) : form.primaryCountry,
                  })}
                </p>
                {form.driversLicensePhotoPreview && (
                  <p className="text-sm text-green-600 dark:text-green-400">
                    {t('web:mover.onboarding.review.licenseOk')}
                  </p>
                )}
                <p className="text-sm text-neutral-500">
                  {t('web:mover.onboarding.review.ssn.value', {
                    last4: form.socialSecurityNumber.slice(-4),
                  })}
                </p>
                <p className="text-sm text-neutral-500">
                  {t('web:mover.onboarding.review.taxId.value', { taxId: form.taxNumber })}
                </p>
                {form.selfiePhotoPreview && (
                  <p className="text-sm text-green-600 dark:text-green-400">
                    {t('web:mover.onboarding.review.selfieOk')}
                  </p>
                )}
              </div>
              <hr className="border-neutral-200 dark:border-neutral-600" />
              <div>
                <p className="text-xs font-medium uppercase text-neutral-400">
                  {t('web:mover.vetting.residence.title')}
                </p>
                {form.residenceDocType && (
                  <p className="mt-1 text-sm text-neutral-900 dark:text-neutral-100">
                    {residenceDocTypeLabel(t, form.residenceDocType)}
                  </p>
                )}
                {form.residenceDocExpiresAt && (
                  <p className="text-sm text-neutral-500">
                    {t('web:mover.vetting.residence.validUntil.value', { date: formatDate(form.residenceDocExpiresAt) })}
                  </p>
                )}
                {form.residenceFrontPreview && form.residenceBackPreview && (
                  <p className="text-sm text-green-600 dark:text-green-400">
                    {t('web:mover.onboarding.review.residencePhotosOk')}
                  </p>
                )}
                <p className="text-sm text-neutral-500">
                  {form.hasMovingCertificate
                    ? t('web:mover.onboarding.review.certificate.yes')
                    : t('web:mover.onboarding.review.certificate.no')}
                </p>
                <p className="text-sm text-neutral-500">
                  {t('web:mover.onboarding.review.businessInsurance.value', {
                    answer: form.hasBusinessInsurance ? t('common:answer.yes.label') : t('common:answer.no.label'),
                  })}
                </p>
              </div>
              <hr className="border-neutral-200 dark:border-neutral-600" />
              <div>
                <p className="text-xs font-medium uppercase text-neutral-400">
                  {t('booking:field.vehicle.label')}
                </p>
                {/* i18n-keys: common:vehicleOwnership.owned.label, common:vehicleOwnership.rented.label */}
                <p className="mt-1 text-sm text-neutral-900 dark:text-neutral-100">
                  {t('web:mover.onboarding.review.ownership.value', {
                    ownership: t(`common:vehicleOwnership.${form.vehicleOwnership === 'rented' ? 'rented' : 'owned'}.label`),
                  })}
                </p>
                {rentalSkipped ? (
                  <p className="text-sm text-neutral-500">{t('web:mover.onboarding.review.vehicleLater')}</p>
                ) : (
                <>
                {form.vehicleOwnership === 'rented' && (() => {
                  const w = onboardingRentalWindow(validationFields())
                  return w ? (
                    <p className="text-sm text-neutral-900 dark:text-neutral-100">
                      {t('web:mover.onboarding.review.rentalWindow.value', { time: formatDateTime(w.endAt) })}
                    </p>
                  ) : null
                })()}
                <p className="text-sm text-neutral-900 dark:text-neutral-100">
                  {t('web:mover.onboarding.review.vehicleName.value', {
                    brand: form.vehicleBrand,
                    model: form.vehicleModel,
                    year: form.vehicleYear,
                  })}
                </p>
                <p className="text-sm text-neutral-500">
                  {(() => {
                    const selected = VEHICLE_TYPES.find((v) => v.value === form.vehicleType)
                    // i18n-keys: booking:vehicle.smallVan.label, booking:vehicle.mediumTruck.label, booking:vehicle.largeTruck.label
                    const vehicleType = selected ? t(`booking:vehicle.${selected.key}.label`) : ''
                    return form.vehicleCapacity
                      ? t('web:mover.onboarding.review.vehicle.capacity.value', {
                          vehicleType,
                          registration: form.vehicleRegistration,
                          capacity: formatVolumeM3(parseFloat(form.vehicleCapacity)),
                        })
                      : t('web:mover.onboarding.review.vehicle.value', {
                          vehicleType,
                          registration: form.vehicleRegistration,
                        })
                  })()}
                </p>
                {form.frontPlatePreview && form.rearPlatePreview && form.fullVehiclePreview && (
                  <p className="text-sm text-green-600 dark:text-green-400">
                    {t('web:mover.onboarding.review.platesOk')}
                  </p>
                )}
                {form.vehicleHasMotorInsurance !== null && (
                  <p className="text-sm text-neutral-500">
                    {t('web:mover.vehicle.insurance.review.value', {
                      answer: form.vehicleHasMotorInsurance ? t('common:answer.yes.label') : t('common:answer.no.label'),
                    })}
                  </p>
                )}
                {form.vehicleHasMotorInsurance === false && (
                  <p className="text-sm text-amber-700 dark:text-amber-300">
                    {t('web:mover.vehicle.insurance.uninsured.notice')}
                  </p>
                )}
                </>
                )}
              </div>
              <hr className="border-neutral-200 dark:border-neutral-600" />
              <div>
                <p className="text-xs font-medium uppercase text-neutral-400">
                  {t('web:mover.onboarding.review.experience.title')}
                </p>
                <p className="mt-1 text-sm text-neutral-900 dark:text-neutral-100">
                  {t('web:mover.onboarding.review.experience.value', {
                    count: Number(form.yearsExperience) || 0,
                  })}
                </p>
                <p className="text-sm text-neutral-500">
                  {t('web:mover.onboarding.review.languages.value', {
                    languages: form.languages
                      .map((value) => {
                        const option = LANGUAGES_OPTIONS.find((o) => o.value === value)
                        return option ? languageName(option.code, locale) : value
                      })
                      .join(', '),
                  })}
                </p>
              </div>
            </div>

          </div>
        )}

        {/* Error message — shown on all steps */}
        {error && (
          <div className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
            {error}
          </div>
        )}

        {/* Navigation buttons */}
        <div className="mt-8 flex items-center justify-between gap-3">
          <button
            onClick={goBack}
            disabled={stepIdx === 0}
            className="flex items-center gap-1 rounded-full px-5 py-2.5 text-sm font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:invisible dark:text-neutral-300 dark:hover:bg-neutral-700"
          >
            <ChevronLeftIcon className="h-4 w-4" />
            {t('common:action.back.cta')}
          </button>

          {currentStep === 'review' ? (
            <button
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="flex items-center gap-2 rounded-full bg-primary-600 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  {t('common:action.submitting.cta')}
                </>
              ) : (
                t('web:mover.onboarding.submit.cta')
              )}
            </button>
          ) : (
            <button
              onClick={goNext}
              disabled={!canGoNext()}
              className="flex items-center gap-1 rounded-full bg-primary-600 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50"
            >
              {t('common:action.next.cta')}
              <ChevronRightIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <CameraCaptureModal
        open={cameraFor !== null}
        facingMode={cameraFor === 'selfie' ? 'user' : 'environment'}
        onCapture={handleCameraCapture}
        onClose={() => setCameraFor(null)}
      />
    </div>
  )
}
