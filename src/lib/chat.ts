/**
 * Move chat on the web: the Appwrite half. Every call runs with the signed-in
 * user's own Appwrite session (as `lib/calls.ts` does), so row permissions
 * decide what can be read and `sendmessage` sees the sender through
 * `x-appwrite-user-id`. The function picks the recipient (the other party of
 * the move) and masks phone numbers and e-mail addresses.
 */
import { ExecutionMethod, Query } from 'appwrite'
import { client, databases, functions } from '@/lib/appwrite'
import { chatErrorKey, type MessageDoc } from '@/lib/chat-state'

export * from '@/lib/chat-state'

const DATABASE_ID = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID || ''
// Ids, not secrets; the fallbacks are the project's (same on Cloud and self-hosted).
const MESSAGES_COLLECTION = process.env.NEXT_PUBLIC_COLLECTION_MESSAGES || '6995e1a0003c2f8d9b42'
const SEND_MESSAGE_FUNCTION = process.env.NEXT_PUBLIC_FUNCTION_SEND_MESSAGE || 'sendmessage'
const PAGE_LIMIT = 100

export class ChatError extends Error {
  constructor(public readonly key: string) {
    super(key)
  }
}

/** The move's conversation, oldest first, limited to rows the caller is a party to. */
export async function fetchMessages(moveId: string, authId: string): Promise<MessageDoc[]> {
  const res = await databases.listDocuments(DATABASE_ID, MESSAGES_COLLECTION, [
    Query.equal('moveId', moveId),
    Query.or([Query.equal('senderId', authId), Query.equal('recipientId', authId)]),
    Query.orderAsc('$createdAt'),
    Query.limit(PAGE_LIMIT),
  ])
  return res.documents as unknown as MessageDoc[]
}

/** Send through `sendmessage`; `masked` when contact details were hidden. */
export async function sendChatMessage(moveId: string, text: string): Promise<{ message: MessageDoc; masked: boolean }> {
  const execution = await functions.createExecution({
    functionId: SEND_MESSAGE_FUNCTION,
    body: JSON.stringify({ moveId, text }),
    async: false,
    xpath: '/',
    method: ExecutionMethod.POST,
    headers: { 'content-type': 'application/json' },
  })
  let body: Record<string, unknown> | null = null
  try {
    body = execution.responseBody ? (JSON.parse(execution.responseBody) as Record<string, unknown>) : null
  } catch {
    body = null
  }
  const status = execution.responseStatusCode
  if (!body || status < 200 || status >= 300 || body.ok === false || !body.message) {
    throw new ChatError(chatErrorKey(body?.fnCode))
  }
  return { message: body.message as MessageDoc, masked: body.masked === true }
}

/** Realtime: every create / update / delete on this move's messages. */
export function subscribeToConversation(
  moveId: string,
  onEvent: (doc: MessageDoc, events: string[]) => void,
): () => void {
  const channel = `databases.${DATABASE_ID}.collections.${MESSAGES_COLLECTION}.documents`
  return client.subscribe(channel, (event) => {
    const doc = event.payload as MessageDoc | undefined
    if (!doc || doc.moveId !== moveId) return
    onEvent(doc, event.events)
  })
}

/**
 * Mark what the caller received as read, through `sendmessage` (`markRead`):
 * message rows are read-only for both parties (pickltmobile plan auth/6). The
 * function takes the reader from the session. Best effort.
 */
export async function markConversationRead(moveId: string, _authId?: string): Promise<void> {
  await functions
    .createExecution({
      functionId: SEND_MESSAGE_FUNCTION,
      body: JSON.stringify({ action: 'markRead', moveId }),
      async: false,
      xpath: '/',
      method: ExecutionMethod.POST,
      headers: { 'content-type': 'application/json' },
    })
    .catch(() => undefined)
}
