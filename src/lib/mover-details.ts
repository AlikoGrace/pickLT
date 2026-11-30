// The mover side of the signed-in user, read off its `mover_profiles` row.
// Shared by the session load and the live profile subscription (plan
// pickltmobile/.agent/plans/migration/1 T2) so both read the row the same way.
import type { User } from '@/context/auth'
import type { MoverProfileDoc } from '@/lib/types'

export type MoverDetails = NonNullable<User['moverDetails']>

export function moverDetailsOf(moverProfile: MoverProfileDoc): MoverDetails {
  return {
    profileId: moverProfile.$id,
    driversLicense: moverProfile.driversLicense ?? undefined,
    driversLicensePhoto: moverProfile.driversLicensePhoto ?? undefined,
    socialSecurityNumber: moverProfile.socialSecurityNumber ?? undefined,
    taxNumber: moverProfile.taxNumber ?? undefined,
    primaryCity: moverProfile.primaryCity ?? undefined,
    primaryCountry: moverProfile.primaryCountry ?? undefined,
    vehicleBrand: moverProfile.vehicleBrand ?? undefined,
    vehicleModel: moverProfile.vehicleModel ?? undefined,
    vehicleYear: moverProfile.vehicleYear ?? undefined,
    vehicleCapacity: moverProfile.vehicleCapacity ?? undefined,
    vehicleRegistration: moverProfile.vehicleRegistration ?? undefined,
    vehicleType: moverProfile.vehicleType ?? undefined,
    rating: moverProfile.rating ?? undefined,
    totalMoves: moverProfile.totalMoves ?? undefined,
    yearsExperience: moverProfile.yearsExperience ?? undefined,
    verificationStatus: moverProfile.verificationStatus ?? undefined,
    isOnline: moverProfile.isOnline ?? undefined,
    languages: moverProfile.languages ?? undefined,
    // Defaults match the backfill (D14): a legacy row is an owned
    // driver with no vehicle entity yet.
    vehicleOwnership: moverProfile.vehicleOwnership === 'rented' ? 'rented' : 'owned',
    vehicleStatus: moverProfile.vehicleStatus ?? 'none',
    currentVehicleId: moverProfile.currentVehicleId ?? null,
    vehicleConfirmedServiceDate: moverProfile.vehicleConfirmedServiceDate ?? null,
    vehicleReconfirmRequired: moverProfile.vehicleReconfirmRequired === true,
    vehicleRentalStartAt: moverProfile.vehicleRentalStartAt ?? null,
    vehicleRentalEndAt: moverProfile.vehicleRentalEndAt ?? null,
    vehicleRentalHours: moverProfile.vehicleRentalHours ?? null,
    ownedVehicleId: moverProfile.ownedVehicleId ?? null,
    countryCode: moverProfile.countryCode ?? null,
    feeOwedCents: moverProfile.feeOwedCents ?? 0,
    feeOldestDueAt: moverProfile.feeOldestDueAt ?? null,
    feeStanding: moverProfile.feeStanding ?? 'ok',
    verificationReason: moverProfile.verificationReason?.trim() || null,
    verificationDecidedAt: moverProfile.verificationDecidedAt ?? null,
    // The driver's own crew: the offers' crew gate and "you earn" (BACKLOG 27).
    crewSize:
      typeof moverProfile.crewSize === 'number' && Number.isFinite(moverProfile.crewSize) && moverProfile.crewSize >= 1
        ? Math.round(moverProfile.crewSize)
        : Array.isArray(moverProfile.crew_members)
          ? 1 + moverProfile.crew_members.filter((m) => m.role !== 'driver' && m.isActive !== false).length
          : null,
  }
}

/**
 * Whether a realtime copy of the driver's own row changes anything the web
 * shows. The location writer touches the row every 15 s while online; those
 * writes leave every mapped field as it is.
 */
export function moverDetailsChanged(current: MoverDetails, row: MoverProfileDoc): boolean {
  const next = moverDetailsOf(row)
  return (Object.keys(next) as (keyof MoverDetails)[]).some(
    (k) => JSON.stringify(next[k] ?? null) !== JSON.stringify(current[k] ?? null),
  )
}
