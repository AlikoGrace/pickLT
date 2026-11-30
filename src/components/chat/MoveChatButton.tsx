'use client'

import { useAuth } from '@/context/auth'
import { useCall } from '@/components/calls/CallProvider'
import {
  callLogView,
  ChatError,
  fetchMessages,
  isConversationClosed,
  markConversationRead,
  mergeMessageEvent,
  sendChatMessage,
  subscribeToConversation,
  validateChatText,
  CHAT_TEXT_MAX,
  type MessageDoc,
} from '@/lib/chat'
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react'
import { ChatBubbleLeftRightIcon, FlagIcon, PaperAirplaneIcon, PhoneIcon, XMarkIcon } from '@heroicons/react/24/outline'
import ReportDialog from '@/components/reports/ReportDialog'
import { withDayDividers } from '@/lib/chat-days'
import { asChatPresence, CHAT_PRESENCE_POLL_MS, type ChatPresence } from '@/lib/chat-presence'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  moveId: string | null | undefined
  /** Raw `moves.status`; a closed move shows its history read-only. */
  moveStatus: string | null | undefined
  /** Client side: a mover is assigned. Mover side: this mover is the assigned one. */
  hasCounterpart: boolean
  /** The other party's name for the panel header. */
  counterpartName: string | null | undefined
  /** The role word used when nobody can be named ("Client", "Your mover"). */
  fallbackName: string
  /**
   * Client side: show the mover's real presence under the name (BACKLOG 19),
   * refreshed every minute while the panel is open. The mover side leaves it
   * off: nobody can know whether the client is online.
   */
  showPresence?: boolean
  className?: string
}

/**
 * "Message" for a move — the same conversation the apps show (`messages` rows
 * via `sendmessage`). Opens a side panel; an unread dot shows while closed.
 * Renders nothing until a counterpart exists (the function refuses before).
 */
export default function MoveChatButton({
  moveId,
  moveStatus,
  hasCounterpart,
  counterpartName,
  fallbackName,
  showPresence = false,
  className = '',
}: Props) {
  const { t } = useTranslation()
  const { user } = useAuth()
  const authId = user?.authId ?? null
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<MessageDoc[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendErrorKey, setSendErrorKey] = useState<string | null>(null)
  const [masked, setMasked] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  // A received message being reported (plan legal/11).
  const [reportingId, setReportingId] = useState<string | null>(null)

  const enabled = !!moveId && !!authId && hasCounterpart
  const [presence, setPresence] = useState<ChatPresence>('unknown')

  // The mover's presence while the panel is open: now, then every minute. A
  // failed refresh keeps the last value; nothing is shown until the first one.
  useEffect(() => {
    if (!open || !showPresence || !enabled || !moveId) return
    let cancelled = false
    const load = () => {
      fetch(`/api/moves/${encodeURIComponent(moveId)}/full`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!cancelled && data) setPresence(asChatPresence(data?.mover?.presence))
        })
        .catch(() => undefined)
    }
    load()
    const timer = setInterval(load, CHAT_PRESENCE_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [open, showPresence, enabled, moveId])
  const closed = isConversationClosed(moveStatus)

  // The chat is a modal dialog, which makes everything outside it inert: an
  // incoming ring could be seen but not answered, and an active call's hang-up
  // and mute could not be reached (P6 pass 2026-11-29). Step aside for calls.
  const { busy: callBusy } = useCall()
  useEffect(() => {
    if (callBusy) setOpen(false)
  }, [callBusy])

  // Load once, then follow realtime for as long as the button is on screen.
  useEffect(() => {
    if (!enabled || !moveId || !authId) return
    let cancelled = false
    fetchMessages(moveId, authId)
      .then((docs) => {
        if (cancelled) return
        setMessages(docs)
        setLoadFailed(false)
      })
      .catch(() => !cancelled && setLoadFailed(true))
    const unsubscribe = subscribeToConversation(moveId, (doc, events) => {
      setMessages((prev) => mergeMessageEvent(prev, doc, events))
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [enabled, moveId, authId])

  // A divider before the first message of each day (BACKLOG 17), as in the apps.
  const listItems = useMemo(() => withDayDividers(t, messages), [t, messages])

  const unread = authId ? messages.filter((m) => m.recipientId === authId && !m.isRead).length : 0

  // Reading while open: mark incoming as read and keep the newest in view.
  useEffect(() => {
    if (!open || !moveId || !authId) return
    if (unread > 0) void markConversationRead(moveId, authId).catch(() => undefined)
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [open, messages.length, unread, moveId, authId])

  const send = useCallback(async () => {
    if (!moveId || sending) return
    const checked = validateChatText(draft)
    if ('errorKey' in checked) {
      setSendErrorKey(checked.errorKey)
      return
    }
    setSending(true)
    setSendErrorKey(null)
    try {
      const { message, masked: wasMasked } = await sendChatMessage(moveId, checked.text)
      setMessages((prev) => mergeMessageEvent(prev, message, ['create']))
      setDraft('')
      setMasked(wasMasked)
    } catch (e) {
      setSendErrorKey(e instanceof ChatError ? e.key : 'errors:message.sendFailed')
    } finally {
      setSending(false)
    }
  }, [moveId, draft, sending])

  if (!enabled) return null
  const name = counterpartName || fallbackName

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`relative inline-flex items-center justify-center gap-1.5 rounded-full border border-neutral-200 bg-white px-4 py-2 text-sm font-medium text-neutral-900 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-white dark:hover:bg-neutral-700 ${className}`}
      >
        <ChatBubbleLeftRightIcon className="h-4 w-4" />
        {t('common:action.message.cta')}
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-semibold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      <Dialog open={open} onClose={() => setOpen(false)} className="relative z-50">
        <div className="fixed inset-0 bg-black/30" aria-hidden="true" />
        <div className="fixed inset-y-0 right-0 flex w-full max-w-md">
          <DialogPanel className="flex h-full w-full flex-col bg-white shadow-xl dark:bg-neutral-900">
            <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 dark:border-neutral-700">
              <div className="min-w-0">
                <DialogTitle className="truncate text-base font-semibold text-neutral-900 dark:text-white">{name}</DialogTitle>
                {showPresence && presence !== 'unknown' && (
                  <p
                    className={`mt-0.5 flex items-center gap-1.5 text-xs ${
                      presence === 'online' ? 'text-green-600 dark:text-green-400' : 'text-neutral-500 dark:text-neutral-400'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${presence === 'online' ? 'bg-green-500' : 'bg-neutral-400'}`}
                    />
                    {presence === 'online' ? t('web:chat.presence.online.label') : t('web:chat.presence.offline.label')}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t('web:chat.close.cta')}
                className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
              {loadFailed && <p className="text-center text-sm text-red-600">{t('common:chat.loadFailed.error')}</p>}
              {!loadFailed && messages.length === 0 && (
                <p className="mt-8 text-center text-sm text-neutral-500 dark:text-neutral-400">{t('web:chat.empty.body')}</p>
              )}
              {listItems.map((item) => {
                if (item.type === 'day') {
                  return (
                    <div key={item.key} className="flex items-center gap-3 py-2" role="separator" aria-label={item.label}>
                      <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-700" />
                      <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{item.label}</span>
                      <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-700" />
                    </div>
                  )
                }
                const m = item.message
                const call = callLogView(m, authId)
                if (call) {
                  return (
                    <div key={m.$id} className="flex justify-center">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs ${
                          call.missed
                            ? 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                            : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'
                        }`}
                      >
                        <PhoneIcon className="h-3.5 w-3.5" />
                        {t(call.labelKey)}
                        {call.duration ? ` · ${call.duration}` : ''}
                      </span>
                    </div>
                  )
                }
                const mine = m.senderId === authId
                return (
                  <div key={m.$id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[80%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${
                        mine
                          ? 'rounded-br-sm bg-primary-600 text-white'
                          : 'rounded-bl-sm bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-white'
                      }`}
                    >
                      {m.text}
                      <div className={`mt-1 flex items-center gap-2 text-[10px] ${mine ? 'text-white/70' : 'text-neutral-500'}`}>
                        {new Date(m.$createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        {!mine && (
                          <button
                            type="button"
                            onClick={() => setReportingId(m.$id)}
                            aria-label={t('legal:report.target.message.cta')}
                            title={t('legal:report.target.message.cta')}
                            className="rounded p-0.5 hover:text-red-600"
                          >
                            <FlagIcon className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {masked && (
              <div className="mx-4 mb-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                <p className="font-semibold">{t('common:chat.contactMasked.title')}</p>
                <p>{t('common:chat.contactMasked.body')}</p>
              </div>
            )}

            {closed ? (
              <p className="border-t border-neutral-200 px-4 py-3 text-center text-sm text-neutral-500 dark:border-neutral-700">
                {t('common:chat.closed.helper')}
              </p>
            ) : (
              <form
                className="border-t border-neutral-200 p-3 dark:border-neutral-700"
                onSubmit={(e) => {
                  e.preventDefault()
                  void send()
                }}
              >
                {sendErrorKey && (
                  <p className="mb-2 text-xs text-red-600">{t(sendErrorKey, { max: CHAT_TEXT_MAX })}</p>
                )}
                <div className="flex items-end gap-2">
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                    rows={1}
                    maxLength={CHAT_TEXT_MAX}
                    placeholder={t('common:chat.composer.placeholder')}
                    className="max-h-32 flex-1 resize-none rounded-2xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-primary-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    aria-label={t('web:chat.send.cta')}
                    className="rounded-full bg-primary-600 p-2.5 text-white transition hover:bg-primary-700 disabled:opacity-50"
                  >
                    <PaperAirplaneIcon className="h-5 w-5" />
                  </button>
                </div>
              </form>
            )}
            {/* Rendered inside the panel so Headless UI treats it as a nested dialog. */}
            {reportingId && (
              <ReportDialog open onClose={() => setReportingId(null)} targetType="message" targetId={reportingId} />
            )}
          </DialogPanel>
        </div>
      </Dialog>
    </>
  )
}
