// Day dividers in a move's chat (BACKLOG 17): a divider before the first
// message of each local day: Today, Yesterday, the weekday within the last
// week, else the date. Port of `pickltmobile/lib/chat-days.ts`; `t` is passed
// in so the module stays pure.

import { formatDate, formatDateWith, formatDayMonth } from './format'

type Translate = (key: string) => string

/** The fields a chat row needs here (text and call rows alike). */
export interface DayMessage {
  $id: string
  $createdAt: string
  callStartedAt?: string | null
}

export type ChatListItem<M extends DayMessage> =
  | { type: 'day'; key: string; label: string }
  | { type: 'message'; key: string; message: M }

/** When a row happened: a call entry is written when the call ends, but belongs to when it was placed. */
export function messageTime(m: DayMessage): Date {
  return new Date(m.callStartedAt || m.$createdAt)
}

export function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Today / Yesterday / weekday (last 6 days) / date (with the year when not this year). */
export function dayLabel(t: Translate, day: Date, now: Date = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(day)) / 86_400_000)
  if (days === 0) return t('common:date.today.label')
  if (days === 1) return t('common:date.yesterday.label')
  if (days > 1 && days < 7) return formatDateWith(day, { weekday: 'long' })
  return day.getFullYear() === now.getFullYear() ? formatDayMonth(day) : formatDate(day)
}

export function withDayDividers<M extends DayMessage>(
  t: Translate,
  messages: readonly M[],
  now: Date = new Date(),
): ChatListItem<M>[] {
  const items: ChatListItem<M>[] = []
  let last: Date | null = null
  for (const message of messages) {
    const at = messageTime(message)
    if (!Number.isNaN(at.getTime()) && (!last || !sameLocalDay(last, at))) {
      // Keyed by the message it stands before: rows are ordered by when they were
      // written, a call belongs to when it was placed, so a day can come up twice.
      const key = `day-${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}-${message.$id}`
      items.push({ type: 'day', key, label: dayLabel(t, at, now) })
      last = at
    }
    items.push({ type: 'message', key: message.$id, message })
  }
  return items
}
