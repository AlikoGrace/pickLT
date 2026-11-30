'use client'

import CameraCaptureModal from '@/components/CameraCaptureModal'
import { CameraIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * "Take a photo" next to an upload field (BACKLOG 29): opens the in-browser
 * camera (`CameraCaptureModal`, which works on desktop webcams too, unlike the
 * `capture` attribute) and hands the shot to the same path as an upload.
 */
export default function CameraPhotoButton({
  onPhoto,
  facingMode = 'environment',
  disabled = false,
  className = '',
}: {
  onPhoto: (file: File) => void
  facingMode?: 'user' | 'environment'
  disabled?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          // Upload zones open the file picker on click; do not trigger it too.
          e.stopPropagation()
          setOpen(true)
        }}
        disabled={disabled}
        className={`inline-flex items-center gap-1.5 rounded-full border border-neutral-200 px-4 py-2 text-sm font-medium text-neutral-700 transition hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 ${className}`}
      >
        <CameraIcon className="h-4 w-4" />
        {t('booking:photos.takePhoto.cta')}
      </button>
      <CameraCaptureModal
        open={open}
        facingMode={facingMode}
        onCapture={(file) => {
          setOpen(false)
          onPhoto(file)
        }}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
