'use client'

import { useEffect, useState } from 'react'
import { fetchCallPeer } from '@/lib/calls'

/**
 * The client of a move as the assigned mover sees them: profile photo (their
 * initial when there is none or it does not load) and name. The mover cannot
 * read the client's user row, so the photo comes from the `calls` function's
 * `peer` answer, which only the two parties of the move get. Same as the mover
 * app's `client-identity.tsx`. Render it for the assigned mover only.
 */
export default function ClientIdentity({ moveId, name }: { moveId: string | null | undefined; name: string }) {
  const [photo, setPhoto] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!moveId) return
    let cancelled = false
    fetchCallPeer(moveId)
      .then((peer) => {
        if (!cancelled) setPhoto(peer.photo)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [moveId])

  return (
    <div className="mb-4 flex items-center gap-3">
      {photo && !failed ? (
        // A storage URL of any host; a plain image keeps it out of the image optimiser.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photo}
          alt=""
          className="h-11 w-11 shrink-0 rounded-full bg-neutral-200 object-cover dark:bg-neutral-700"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary-600 text-base font-semibold text-white">
          {(name.trim().charAt(0) || '?').toUpperCase()}
        </span>
      )}
      <span className="min-w-0 font-semibold text-neutral-900 dark:text-neutral-100">{name}</span>
    </div>
  )
}
