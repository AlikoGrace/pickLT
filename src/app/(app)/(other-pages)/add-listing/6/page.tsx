'use client'

import ExtraHelpersStepper from '@/components/booking/ExtraHelpersStepper'
import { useQuoteCurrency } from '@/components/DisplayCurrency'
import { usePricingConfig } from '@/hooks/usePricingConfig'
import { useMoveSearch } from '@/context/moveSearch'
import { compressImage } from '@/utils/compressImage'
import CameraPhotoButton from '@/components/CameraPhotoButton'
import { Divider } from '@/shared/divider'
import { ImageAdd02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { XMarkIcon } from '@heroicons/react/24/solid'
import Form from 'next/form'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { formatFileSizeMb } from '@/lib/format'
import { UPLOAD_MAX_MB } from '@/lib/service-limits'

const Page = () => {
  const { t } = useTranslation()
  const router = useRouter()
  const coverInputRef = useRef<HTMLInputElement>(null)
  const galleryInputRef = useRef<HTMLInputElement>(null)

  const {
    coverPhotoId,
    galleryPhotoIds,
    setCoverPhotoId,
    addGalleryPhotoId,
    removeGalleryPhotoId,
    extraHelpers,
    setExtraHelpers,
    moveType,
    pickupCountryCode,
  } = useMoveSearch()
  // Live config: the extra-helper cap and the tier's hourly rate (crew master D2).
  const pricingConfig = usePricingConfig(pickupCountryCode)
  // The helper rate is in the pickup market's currency (plan currency/0).
  const currency = useQuoteCurrency(pickupCountryCode)

  // Prefetch the next step to improve performance
  useEffect(() => {
    router.prefetch('/add-listing/7')
  }, [router])

  const handleSubmitForm = async (formData: FormData) => {
    const formObject = Object.fromEntries(formData.entries())
    console.log('Form submitted:', formObject)

    // Redirect to the next step
    router.push('/add-listing/7')
  }

  // An upload and a camera shot take the same path (BACKLOG 29).
  const readAsDataUrl = async (file: File, onRead: (dataUrl: string) => void) => {
    const compressed = await compressImage(file)
    const reader = new FileReader()
    reader.onloadend = () => onRead(reader.result as string)
    reader.readAsDataURL(compressed)
  }

  const addCoverPhoto = (file: File) =>
    readAsDataUrl(file, (url) => {
      setCoverPhotoId(url)
    })

  const addGalleryPhoto = (file: File) =>
    readAsDataUrl(file, (url) => {
      addGalleryPhotoId(url)
    })

  const handleCoverPhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) await addCoverPhoto(file)
  }

  const handleGalleryPhotosChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    for (const file of files) await addGalleryPhoto(file)
  }

  return (
    <>
      <div>
        <h2 className="text-2xl font-semibold">{t('web:wizard.step6.title')}</h2>
        <span className="mt-2 block text-neutral-500 dark:text-neutral-400">
          {t('web:wizard.step6.subtitle')}
        </span>
      </div>

      <Divider />

      <Form id="add-listing-form" action={handleSubmitForm} className="flex flex-col gap-y-8">
        {/* Cover Photo Upload */}
        <div>
          <span className="text-lg font-semibold">{t('booking:photos.main.label')}</span>
          <span className="mt-1 block text-sm text-neutral-500 dark:text-neutral-400">
            {t('booking:photos.main.helper')}
          </span>
          <div className="mt-5">
            {coverPhotoId ? (
              <div className="relative rounded-2xl overflow-hidden">
                <Image
                  src={coverPhotoId}
                  alt={t('booking:photos.main.a11y')}
                  width={600}
                  height={400}
                  className="w-full h-64 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setCoverPhotoId(null)}
                  className="absolute top-3 right-3 p-2 bg-black/50 rounded-full text-white hover:bg-black/70"
                >
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>
            ) : (
              <div
                onClick={() => coverInputRef.current?.click()}
                className="mt-1 flex justify-center rounded-2xl border-2 border-dashed border-neutral-300 px-6 pt-5 pb-6 dark:border-neutral-600 cursor-pointer hover:border-primary-500 transition-colors"
              >
                <div className="space-y-1 text-center">
                  <HugeiconsIcon
                    className="mx-auto text-neutral-400"
                    icon={ImageAdd02Icon}
                    size={48}
                    strokeWidth={1}
                  />
                  <div className="flex text-sm text-neutral-600 dark:text-neutral-300">
                    <label
                      htmlFor="cover-upload"
                      className="relative cursor-pointer rounded-md font-medium text-primary-600 focus-within:ring-2 focus-within:ring-primary-500 focus-within:ring-offset-2 focus-within:outline-hidden hover:text-primary-500"
                    >
                      <span>{t('common:upload.file.cta')}</span>
                      <input
                        ref={coverInputRef}
                        id="cover-upload"
                        name="cover"
                        type="file"
                        accept="image/*"
                        className="sr-only"
                        onChange={handleCoverPhotoChange}
                      />
                    </label>
                    <p className="ps-1">{t('common:upload.dragDrop.label')}</p>
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {t('common:upload.constraints.helper', { limit: formatFileSizeMb(UPLOAD_MAX_MB) })}
                  </p>
                </div>
              </div>
            )}
            {!coverPhotoId && <CameraPhotoButton className="mt-3" onPhoto={(file) => void addCoverPhoto(file)} />}
          </div>
        </div>

        {/* Gallery Photos Upload */}
        <div>
          <span className="text-lg font-semibold">{t('booking:photos.gallery.label')}</span>
          <span className="mt-1 block text-sm text-neutral-500 dark:text-neutral-400">
            {t('booking:photos.gallery.helper')}
          </span>
          <div className="mt-5">
            {galleryPhotoIds.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mb-4">
                {galleryPhotoIds.map((photo, index) => (
                  <div key={index} className="relative rounded-xl overflow-hidden">
                    <Image
                      src={photo}
                      alt={t('booking:photos.gallery.item.a11y', { index: index + 1 })}
                      width={200}
                      height={150}
                      className="w-full h-32 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => removeGalleryPhotoId(index)}
                      className="absolute top-2 right-2 p-1.5 bg-black/50 rounded-full text-white hover:bg-black/70"
                    >
                      <XMarkIcon className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div
              onClick={() => galleryInputRef.current?.click()}
              className="mt-1 flex justify-center rounded-2xl border-2 border-dashed border-neutral-300 px-6 pt-5 pb-6 dark:border-neutral-600 cursor-pointer hover:border-primary-500 transition-colors"
            >
              <div className="space-y-1 text-center">
                <HugeiconsIcon
                  className="mx-auto text-neutral-400"
                  icon={ImageAdd02Icon}
                  size={48}
                  strokeWidth={1}
                />
                <div className="flex text-sm text-neutral-600 dark:text-neutral-300">
                  <label
                    htmlFor="gallery-upload"
                    className="relative cursor-pointer rounded-md font-medium text-primary-600 focus-within:ring-2 focus-within:ring-primary-500 focus-within:ring-offset-2 focus-within:outline-hidden hover:text-primary-500"
                  >
                    <span>{t('common:upload.files.cta')}</span>
                    <input
                      ref={galleryInputRef}
                      id="gallery-upload"
                      name="gallery"
                      type="file"
                      accept="image/*"
                      multiple
                      className="sr-only"
                      onChange={handleGalleryPhotosChange}
                    />
                  </label>
                  <p className="ps-1">{t('common:upload.dragDrop.label')}</p>
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {t('common:upload.constraints.helper', { limit: formatFileSizeMb(UPLOAD_MAX_MB) })}
                </p>
              </div>
            </div>
            <CameraPhotoButton className="mt-3" onPhoto={(file) => void addGalleryPhoto(file)} />
          </div>
        </div>

        <Divider />

        {/* Extra helpers on top of the tier crew, billed per hour (crew master D2) */}
        <ExtraHelpersStepper
          value={extraHelpers}
          onChange={setExtraHelpers}
          tier={moveType || 'regular'}
          config={pricingConfig}
          currency={currency}
        />

        {/* Hidden fields for form data */}
        <input type="hidden" name="extraHelpers" value={extraHelpers} />
        <input type="hidden" name="coverPhotoId" value={coverPhotoId || ''} />
        <input type="hidden" name="galleryPhotoIds" value={JSON.stringify(galleryPhotoIds)} />
      </Form>
    </>
  )
}

export default Page
