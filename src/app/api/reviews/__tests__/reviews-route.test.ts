import { beforeEach, expect, it, vi } from 'vitest'

/**
 * `POST /api/reviews` leaves hidden reviews out of the mover's rating (plan
 * legal/11, 2.4). Appwrite and the session are faked.
 */

vi.hoisted(() => {
  process.env.APPWRITE_DATABASE_ID = 'db'
  process.env.APPWRITE_COLLECTION_MOVES = 'moves'
  process.env.APPWRITE_COLLECTION_REVIEWS = 'reviews'
  process.env.APPWRITE_COLLECTION_MOVER_PROFILES = 'mover_profiles'
})

const db = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  getDocument: vi.fn(),
  createDocument: vi.fn(),
  updateDocument: vi.fn(),
}))

vi.mock('@/lib/appwrite-server', () => ({ createAdminClient: () => ({ databases: db }) }))
vi.mock('@/lib/auth-session', () => ({ getSessionUserId: async () => 'client_1' }))
vi.mock('@/lib/i18n-server', () => ({ getTranslations: async () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/notify', () => ({ moverUserIdFromProfile: async () => 'mover_user', writeNotification: async () => {} }))

import { POST } from '../route'

beforeEach(() => {
  db.getDocument.mockReset().mockResolvedValue({ $id: 'mv', clientId: 'client_1', status: 'completed', moverProfileId: 'mp' })
  db.createDocument.mockReset().mockImplementation(async (_d: string, _c: string, id: string, data: object) => ({ $id: id, ...data }))
  db.updateDocument.mockReset().mockResolvedValue({})
  db.listDocuments.mockReset().mockImplementation(async (_d: string, _c: string, q: string[]) =>
    q.some((s) => s.includes('reviewerId'))
      ? { documents: [], total: 0 }
      : {
          documents: [
            { rating: 5 },
            { rating: 1, hidden: true },
            { rating: 4 },
          ],
          total: 3,
        },
  )
})

it('recomputes the rating without hidden reviews', async () => {
  const req = new Request('http://web.test/api/reviews', { method: 'POST', body: JSON.stringify({ moveId: 'mv', rating: 4 }) })
  const res = await POST(req as never)
  expect(res.status).toBe(200)
  expect(db.updateDocument).toHaveBeenCalledWith('db', 'mover_profiles', 'mp', { rating: 4.5 })
})
