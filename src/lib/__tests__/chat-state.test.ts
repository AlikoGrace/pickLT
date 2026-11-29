import { describe, expect, it } from 'vitest'

import {
  callLogView,
  chatErrorKey,
  CHAT_TEXT_MAX,
  isConversationClosed,
  mergeMessageEvent,
  validateChatText,
  type MessageDoc,
} from '../chat-state'

const msg = (id: string, at: string, extra: Partial<MessageDoc> = {}): MessageDoc => ({
  $id: id,
  $createdAt: at,
  moveId: 'mv',
  senderId: 'a',
  recipientId: 'b',
  text: id,
  isRead: false,
  ...extra,
})

describe('web chat helpers', () => {
  it('closes the conversation on finished and cancelled moves only', () => {
    expect(isConversationClosed('completed')).toBe(true)
    expect(isConversationClosed('cancelled_by_mover')).toBe(true)
    expect(isConversationClosed('mover_en_route')).toBe(false)
    expect(isConversationClosed(null)).toBe(false)
  })

  it('merges realtime events: create sorted, update in place, delete removed', () => {
    const a = msg('a', '2026-11-29T10:00:00Z')
    const c = msg('c', '2026-11-29T10:02:00Z')
    let list = mergeMessageEvent([a, c], msg('b', '2026-11-29T10:01:00Z'), ['x.create'])
    expect(list.map((m) => m.$id)).toEqual(['a', 'b', 'c'])
    list = mergeMessageEvent(list, { ...a, isRead: true }, ['x.update'])
    expect(list[0].isRead).toBe(true)
    list = mergeMessageEvent(list, c, ['x.delete'])
    expect(list.map((m) => m.$id)).toEqual(['a', 'b'])
  })

  it('validates the draft like sendmessage does', () => {
    expect(validateChatText('  hi  ')).toEqual({ text: 'hi' })
    expect(validateChatText('   ')).toEqual({ errorKey: 'errors:message.empty' })
    expect(validateChatText('x'.repeat(CHAT_TEXT_MAX + 1))).toEqual({ errorKey: 'errors:message.tooLong' })
  })

  it('maps function codes to existing translations', () => {
    expect(chatErrorKey('message.noMoverYet')).toBe('errors:message.noMoverYet')
    expect(chatErrorKey('move.notAuthorized')).toBe('errors:message.sendFailed')
    expect(chatErrorKey(undefined)).toBe('errors:message.sendFailed')
  })

  it('labels call rows from the viewer side', () => {
    const ended = msg('c1', 'x', { kind: 'call', callStatus: 'ended', durationSec: 125, senderId: 'me' })
    expect(callLogView(ended, 'me')).toMatchObject({ outgoing: true, labelKey: 'common:chat.callLog.voiceCall.label', duration: '2:05' })
    const missed = msg('c2', 'x', { kind: 'call', callStatus: 'missed', senderId: 'other' })
    expect(callLogView(missed, 'me')).toMatchObject({ outgoing: false, missed: true, labelKey: 'common:chat.callLog.missed.label' })
    expect(callLogView(msg('t', 'x'), 'me')).toBeNull()
  })
})
