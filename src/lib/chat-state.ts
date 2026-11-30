/**
 * Move chat on the web: the pure half (plan pickltmobile/.agent/plans/
 * migration/1, P6 finding "the web has no chat"). The same conversation the
 * apps use: `messages` rows written by the `sendmessage` function, read with
 * the signed-in user's own Appwrite session. Mirrors pickltmobile
 * `lib/messages.ts` + `lib/call-log.ts`.
 */
import { formatDuration } from '@/lib/call-state'

export interface MessageDoc {
  $id: string
  $createdAt: string
  moveId: string
  senderId: string
  recipientId: string
  text: string
  isRead: boolean
  /** Call history rows are written by the `calls` function. */
  kind?: 'text' | 'call' | null
  callStatus?: 'ended' | 'missed' | 'declined' | 'cancelled' | null
  durationSec?: number | null
  /** When a call was placed; its row is written when it ends. */
  callStartedAt?: string | null
}

export const CHAT_TEXT_MAX = 2000

const CLOSED_STATUSES = new Set(['completed', 'cancelled_by_client', 'cancelled_by_mover', 'cancelled'])

/** A finished or cancelled move keeps its history but takes no new messages. */
export function isConversationClosed(status: string | null | undefined): boolean {
  return !!status && CLOSED_STATUSES.has(status)
}

/** Apply one realtime event (create, update or delete) to the list, oldest first. */
export function mergeMessageEvent(prev: MessageDoc[], doc: MessageDoc, events: string[]): MessageDoc[] {
  const idx = prev.findIndex((m) => m.$id === doc.$id)
  if (events.some((e) => e.endsWith('.delete'))) {
    return idx === -1 ? prev : prev.filter((_, i) => i !== idx)
  }
  if (idx === -1) {
    return [...prev, doc].sort((a, b) => a.$createdAt.localeCompare(b.$createdAt))
  }
  const next = [...prev]
  next[idx] = { ...next[idx], ...doc }
  return next
}

/** Trimmed text, or the `errors:message.*` key that refuses it. */
export function validateChatText(raw: string): { text: string } | { errorKey: string } {
  const text = raw.trim()
  if (!text) return { errorKey: 'errors:message.empty' }
  if (text.length > CHAT_TEXT_MAX) return { errorKey: 'errors:message.tooLong' }
  return { text }
}

/** fnCode from `sendmessage` → an existing translation key. */
export function chatErrorKey(fnCode: unknown): string {
  switch (fnCode) {
    case 'message.empty':
      return 'errors:message.empty'
    case 'message.tooLong':
      return 'errors:message.tooLong'
    case 'message.noMoverYet':
      return 'errors:message.noMoverYet'
    default:
      return 'errors:message.sendFailed'
  }
}

export interface CallLogView {
  outgoing: boolean
  labelKey: string
  missed: boolean
  duration: string | null
}

/** A call-history row as the chat shows it, from the viewer's side. Null for text. */
export function callLogView(m: MessageDoc, meAuthId: string | null | undefined): CallLogView | null {
  if (m.kind !== 'call' || !m.callStatus) return null
  const outgoing = !!meAuthId && m.senderId === meAuthId
  const key = (k: string) => `common:chat.callLog.${k}.label`
  switch (m.callStatus) {
    case 'ended':
      return { outgoing, labelKey: key('voiceCall'), missed: false, duration: formatDuration(m.durationSec ?? 0) }
    case 'missed':
      return { outgoing, labelKey: key(outgoing ? 'noAnswer' : 'missed'), missed: !outgoing, duration: null }
    case 'cancelled':
      return { outgoing, labelKey: key(outgoing ? 'cancelled' : 'missed'), missed: !outgoing, duration: null }
    case 'declined':
      return { outgoing, labelKey: key(outgoing ? 'callDeclined' : 'youDeclined'), missed: false, duration: null }
    default:
      return null
  }
}
