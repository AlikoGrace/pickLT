'use client'

import CountrySelect, { countryBlocked } from '@/components/CountrySelect'
import GoogleSignInButton from '@/components/GoogleSignInButton'
import ReferralNoticeBanner from '@/components/ReferralNoticeBanner'
import { PENDING_COUNTRY_KEY, useAuth } from '@/context/auth'
import { localizedCountryName } from '@/lib/countryCode'
import { normalizeCode } from '@/lib/referral-rules'
import { readPendingReferral, refParam, storePendingReferral } from '@/lib/referrals'
import { roleGate } from '@/lib/role-gate'
import { Trans, useTranslation } from 'react-i18next'
import Logo from '@/shared/Logo'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useState } from 'react'
import {
  Mail01Icon,
  SmartPhone01Icon,
  ViewIcon,
  ViewOffIcon,
  ArrowRight01Icon,
  ArrowLeft02Icon,
  CheckmarkCircle02Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'

/**
 * Signup flow:
 * 1. Choose Google OAuth or Email/Password
 * 2. After account creation, mandatory phone OTP verification
 * 3. Once phone verified → redirect to destination
 *
 * Clients pick their country first (plan wave-2026-10/4 C3/C7): a market PickLT
 * is not open in yet blocks sign-up with a friendly notice; a live one is stored
 * on `users.countryCode` through the first `sync-user` call. Movers choose their
 * country on the complete-profile wizard instead.
 */
type Step = 'choice' | 'email' | 'phone-enter' | 'phone-verify'

function SignupContent() {
  const { t, i18n } = useTranslation()
  const searchParams = useSearchParams()
  const router = useRouter()
  const type = searchParams.get('type') || 'client'
  const isMover = type === 'mover'
  const redirectPath = searchParams.get('redirect')

  const {
    loginWithGoogle,
    loginWithGoogleIdToken,
    signupWithEmail,
    setPhoneForVerification,
    sendPhoneVerification,
    confirmPhoneVerification,
    isAuthenticated,
    user,
    isLoading,
    logout,
    roleRefusal,
  } = useAuth()

  const [step, setStep] = useState<Step>('choice')
  // Country (clients only). Kept in localStorage until the first sync, like the pending user type.
  const [country, setCountry] = useState(() => {
    if (typeof window === 'undefined') return ''
    try {
      return localStorage.getItem(PENDING_COUNTRY_KEY) || ''
    } catch {
      return ''
    }
  })
  const needsCountry = !isMover
  const countryReady = !needsCountry || (!!country && !countryBlocked(country))
  const handleCountryChange = (code: string) => {
    setCountry(code)
    setError('')
    try {
      if (code && !countryBlocked(code)) localStorage.setItem(PENDING_COUNTRY_KEY, code)
      else localStorage.removeItem(PENDING_COUNTRY_KEY)
    } catch {
      /* storage unavailable: the account page can set it later */
    }
  }
  const countryError = () => {
    if (!country) return t('errors:country.required')
    if (countryBlocked(country)) return t('errors:country.notLive', { country: localizedCountryName(country, i18n.resolvedLanguage ?? i18n.language) })
    return ''
  }
  // Referral code (plan referrals/3): optional, prefilled from `?ref=`, and
  // never in the way of signing up. A readable code waits in localStorage for
  // the first sync, which applies it once the account exists.
  const [referralCode, setReferralCode] = useState(() => refParam(searchParams.get('ref')) || readPendingReferral())
  useEffect(() => {
    const fromLink = refParam(searchParams.get('ref'))
    if (fromLink) storePendingReferral(fromLink)
  }, [searchParams])
  const handleReferralChange = (value: string) => {
    setReferralCode(value)
    storePendingReferral(value)
  }
  // The hint waits until the field is left, so it does not nag while typing.
  const [referralTouched, setReferralTouched] = useState(false)
  const referralUnreadable = referralTouched && referralCode.trim() !== '' && !normalizeCode(referralCode)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [phone, setPhone] = useState('')
  const [otp, setOtp] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const getRedirectUrl = () => {
    if (redirectPath) return redirectPath
    return isMover ? '/dashboard' : '/'
  }

  // A sign-in refused for the wrong account type (plan auth/2), including the
  // hosted-OAuth redirect that lands here.
  useEffect(() => {
    if (roleRefusal) setError(t(`errors:${roleRefusal}`))
  }, [roleRefusal, t])

  // One account, one side: an account already signed in as another type is
  // signed out here instead of let through.
  const sideGate = user ? roleGate(user.userType, isMover ? 'mover' : 'client') : null

  // Redirect if authenticated AND phone is verified
  useEffect(() => {
    if (!isLoading && isAuthenticated && user?.phoneVerified) {
      if (sideGate && !sideGate.allowed) {
        setError(t(`errors:${sideGate.code}`))
        logout()
        return
      }
      router.replace(getRedirectUrl())
    }
  }, [isLoading, isAuthenticated, user?.phoneVerified]) // eslint-disable-line react-hooks/exhaustive-deps

  // If user is authenticated but phone not verified, jump to the phone step
  useEffect(() => {
    if (!isLoading && isAuthenticated && user && !user.phoneVerified && step === 'choice') {
      setStep('phone-enter')
    }
  }, [isLoading, isAuthenticated, user, step])

  // Show redirecting state (only if the user type matches the page type)
  if (!isLoading && isAuthenticated && user?.phoneVerified && sideGate?.allowed) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="text-center space-y-2">
          <HugeiconsIcon icon={CheckmarkCircle02Icon} size={40} className="mx-auto text-green-500" />
          <p className="text-sm text-neutral-500">{t('common:state.redirecting.label')}</p>
        </div>
      </div>
    )
  }

  // Hosted-OAuth fallback — only when NEXT_PUBLIC_GOOGLE_CLIENT_ID is unset.
  const handleGoogleSignup = () => {
    if (!countryReady) {
      setError(countryError())
      return
    }
    loginWithGoogle(getRedirectUrl(), isMover ? 'mover' : 'client')
  }

  // GIS path: `googleauth` finds-or-creates the account by e-mail, so this is
  // the same call as login; the effects above take over once authenticated.
  const handleGoogleCredential = async (idToken: string) => {
    setError('')
    if (!countryReady) {
      setError(countryError())
      return
    }
    await loginWithGoogleIdToken(idToken, isMover ? 'mover' : 'client')
  }

  const handleEmailSignup = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    if (!countryReady) {
      setError(countryError())
      return
    }
    if (password.length < 8) {
      setError(t('auth:signup.passwordTooShort.error'))
      return
    }

    setIsSubmitting(true)
    try {
      await signupWithEmail(email, password, name, isMover ? 'mover' : 'client')
      // After signup, auth context reloads. If phone not verified,
      // the useEffect will push to phone-enter step.
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('auth:signup.failed.error')
      if (message.includes('already exists') || message.includes('already been used')) {
        setError(t('auth:signup.emailTaken.error'))
      } else if (message.includes('password')) {
        setError(t('auth:signup.passwordWeak.error'))
      } else {
        setError(message)
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSetPhoneAndSendOTP = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setIsSubmitting(true)
    try {
      const formattedPhone = phone.startsWith('+') ? phone : `+${phone}`
      await setPhoneForVerification(formattedPhone)
      await sendPhoneVerification()
      setStep('phone-verify')
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('auth:otp.sendFailed.error')
      if (message.includes('Invalid phone')) {
        setError(t('auth:phone.invalid.error'))
      } else {
        setError(message)
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleVerifyOTP = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setIsSubmitting(true)
    try {
      await confirmPhoneVerification(user!.authId, otp)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('auth:otp.invalid.error')
      setError(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleResendOTP = async () => {
    setError('')
    setIsSubmitting(true)
    try {
      await sendPhoneVerification()
      setOtp('')
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('auth:otp.resendFailed.error')
      setError(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="text-sm text-neutral-500">{t('common:state.loading.label')}</p>
      </div>
    )
  }

  return (
    <div className="container pb-16">
      <div className="my-10 flex justify-center sm:my-16">
        <Logo className="w-32" />
      </div>

      <div className="mx-auto max-w-md space-y-6">
        {/* Redirect notice */}
        {redirectPath && step === 'choice' && (
          <div className="rounded-xl bg-primary-50 dark:bg-primary-900/20 border border-primary-100 dark:border-primary-800 p-4 text-center">
            <p className="text-sm text-primary-700 dark:text-primary-300">
              {t('web:signup.resumeMove.helper')}
            </p>
          </div>
        )}

        {/* User type badge */}
        <div className="text-center">
          <span
            className={`inline-flex items-center rounded-full px-4 py-1.5 text-sm font-medium ${
              isMover
                ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300'
                : 'bg-primary-100 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300'
            }`}
          >
            {isMover ? t('web:login.moverBadge.label') : t('web:login.clientBadge.label')}
          </span>
        </div>

        {/* What became of the referral code, once the account exists */}
        <ReferralNoticeBanner />

        {/* Error message */}
        {error && (
          <div className="rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 p-4 text-center">
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          </div>
        )}

        {/* ─── Step 1a: Method choice ─── */}
        {step === 'choice' && (
          <div className="space-y-3">
            <h2 className="text-center text-xl font-semibold text-neutral-900 dark:text-white">
              {isMover ? t('web:signup.moverTitle') : t('auth:signup.title')}
            </h2>
            <p className="text-center text-sm text-neutral-500 dark:text-neutral-400">
              {isMover
                ? t('web:signup.moverSubtitle')
                : t('web:signup.clientSubtitle')}
            </p>

            {/* Country first (plan wave-2026-10/4 C7) — the market the client books in */}
            {needsCountry && (
              <div className="text-left">
                <label htmlFor="signup-country" className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('common:country.label')}
                </label>
                <CountrySelect id="signup-country" value={country} onChange={handleCountryChange} required />
                <p className="mt-1 text-xs text-neutral-400 dark:text-neutral-500">{t('web:signup.country.helper')}</p>
              </div>
            )}

            {/* Referral code: optional, applied after the account is created */}
            <div className="text-left">
              <label htmlFor="signup-referral" className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                {t('referrals:signUp.code.label')}
              </label>
              <input
                id="signup-referral"
                type="text"
                value={referralCode}
                onChange={(e) => handleReferralChange(e.target.value)}
                onBlur={() => setReferralTouched(true)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={16}
                className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm uppercase tracking-widest text-neutral-900 placeholder:normal-case placeholder:tracking-normal placeholder-neutral-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:placeholder-neutral-500"
                placeholder={t('referrals:signUp.code.placeholder')}
              />
              {referralUnreadable && (
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{t('errors:referral.invalidCode')}</p>
              )}
            </div>

            {/* Google — GIS + googleauth, hosted OAuth as the fallback */}
            <div className={countryReady ? '' : 'pointer-events-none opacity-50'} aria-disabled={!countryReady}>
              <GoogleSignInButton
                text="signup_with"
                onCredential={handleGoogleCredential}
                onError={setError}
                fallback={handleGoogleSignup}
              />
            </div>

            <div className="relative my-4">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-neutral-200 dark:border-neutral-700" />
              </div>
              <div className="relative flex justify-center text-sm">
                <span className="bg-white px-4 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400">
                  {t('common:separator.or.label')}
                </span>
              </div>
            </div>

            {/* Email */}
            <button
              onClick={() => {
                if (!countryReady) {
                  setError(countryError())
                  return
                }
                setStep('email')
                setError('')
              }}
              disabled={!countryReady}
              className="flex w-full items-center justify-center gap-3 rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm font-medium text-neutral-900 transition hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:hover:bg-neutral-700"
            >
              <HugeiconsIcon icon={Mail01Icon} size={20} strokeWidth={1.5} />
              {t('auth:signup.email.cta')}
            </button>

            <p className="text-center text-xs text-neutral-400 dark:text-neutral-500">
              {t('web:signup.phoneRequired.helper')}
            </p>
          </div>
        )}

        {/* ─── Step 1b: Email signup form ─── */}
        {step === 'email' && (
          <div className="space-y-4">
            <button
              onClick={() => { setStep('choice'); setError('') }}
              className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
            >
              <HugeiconsIcon icon={ArrowLeft02Icon} size={16} strokeWidth={1.5} />
              {t('common:action.back.cta')}
            </button>

            <h2 className="text-xl font-semibold text-neutral-900 dark:text-white">
              {t('auth:signup.emailStep.title')}
            </h2>

            <form onSubmit={handleEmailSignup} className="space-y-4">
              <div>
                <label htmlFor="name" className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('auth:field.fullName.label')}
                </label>
                <input
                  id="name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  autoComplete="name"
                  className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-900 placeholder-neutral-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:placeholder-neutral-500"
                  placeholder={t('auth:field.fullName.placeholder')}
                />
              </div>

              <div>
                <label htmlFor="email" className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('auth:field.email.label')}
                </label>
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-900 placeholder-neutral-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:placeholder-neutral-500"
                  placeholder={t('auth:field.email.placeholder')}
                />
              </div>

              <div>
                <label htmlFor="password" className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('auth:field.password.label')}
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 pr-12 text-sm text-neutral-900 placeholder-neutral-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:placeholder-neutral-500"
                    placeholder={t('auth:field.password.placeholder')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300"
                  >
                    <HugeiconsIcon icon={showPassword ? ViewOffIcon : ViewIcon} size={18} strokeWidth={1.5} />
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-primary-700 disabled:opacity-50"
              >
                {isSubmitting ? t('auth:signup.submitting.cta') : t('auth:signup.submit.cta')}
                {!isSubmitting && <HugeiconsIcon icon={ArrowRight01Icon} size={16} strokeWidth={1.5} />}
              </button>
            </form>
          </div>
        )}

        {/* ─── Step 2a: Phone number entry (mandatory verification) ─── */}
        {step === 'phone-enter' && (
          <div className="space-y-4">
            <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-4 text-center">
              <HugeiconsIcon icon={SmartPhone01Icon} size={24} className="mx-auto mb-2 text-amber-600" />
              <p className="text-sm font-medium text-amber-700 dark:text-amber-300">
                {t('auth:phone.required.title')}
              </p>
              <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                {t('web:signup.phoneVerify.subtitle')}
              </p>
            </div>

            <form onSubmit={handleSetPhoneAndSendOTP} className="space-y-4">
              <div>
                <label htmlFor="phone" className="mb-1 block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  {t('auth:field.phone.label')}
                </label>
                <input
                  id="phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                  autoComplete="tel"
                  className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-900 placeholder-neutral-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:placeholder-neutral-500"
                  placeholder={t('auth:field.phone.placeholder')}
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-primary-700 disabled:opacity-50"
              >
                {isSubmitting ? t('auth:otp.sending.cta') : t('auth:otp.send.cta')}
                {!isSubmitting && <HugeiconsIcon icon={ArrowRight01Icon} size={16} strokeWidth={1.5} />}
              </button>
            </form>
          </div>
        )}

        {/* ─── Step 2b: OTP verification ─── */}
        {step === 'phone-verify' && (
          <div className="space-y-4">
            <button
              onClick={() => { setStep('phone-enter'); setError(''); setOtp('') }}
              className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
            >
              <HugeiconsIcon icon={ArrowLeft02Icon} size={16} strokeWidth={1.5} />
              {t('auth:otp.changeNumber.cta')}
            </button>

            <h2 className="text-xl font-semibold text-neutral-900 dark:text-white">
              {t('auth:otp.title')}
            </h2>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              <Trans
                i18nKey="auth:otp.sentTo.subtitle"
                values={{ phone }}
                components={[
                  <span key="phone" className="font-medium text-neutral-700 dark:text-neutral-200" />,
                ]}
              />
            </p>

            <form onSubmit={handleVerifyOTP} className="space-y-4">
              <div>
                <input
                  type="text"
                  inputMode="numeric"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                  maxLength={6}
                  autoComplete="one-time-code"
                  className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-4 text-center text-2xl font-semibold tracking-[0.5em] text-neutral-900 placeholder-neutral-300 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:placeholder-neutral-600"
                  placeholder="000000"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting || otp.length !== 6}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-primary-700 disabled:opacity-50"
              >
                {isSubmitting ? t('auth:otp.verifying.cta') : t('web:signup.verifyAndCreate.cta')}
              </button>

              <button
                type="button"
                onClick={handleResendOTP}
                disabled={isSubmitting}
                className="w-full text-center text-sm text-primary-600 hover:underline disabled:opacity-50 dark:text-primary-400"
              >
                {t('auth:otp.resend.cta')}
              </button>
            </form>
          </div>
        )}

        {/* Already have an account — only show during initial steps */}
        {(step === 'choice' || step === 'email') && (
          <div className="block text-center text-sm text-neutral-700 dark:text-neutral-300">
            {t('auth:signup.haveAccount.label')}{' '}
            <Link
              href={`/login?type=${type}${redirectPath ? `&redirect=${encodeURIComponent(redirectPath)}` : ''}`}
              className="font-medium underline"
            >
              {t('auth:login.submit.cta')}
            </Link>
          </div>
        )}
      </div>
    </div>
  )
}

function SignupFallback() {
  const { t } = useTranslation()
  return <div className="container py-16 text-center">{t('common:state.loading.label')}</div>
}

export default function Page() {
  return (
    <Suspense fallback={<SignupFallback />}>
      <SignupContent />
    </Suspense>
  )
}
