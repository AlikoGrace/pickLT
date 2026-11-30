import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { REMOVED_ROUTE_REDIRECTS } from '../../../removed-routes.mjs'

/**
 * Plan legal/6.web-cleanup W2: the template pages are gone and every old URL
 * redirects instead of answering 404. The old move detail URL keeps its handle.
 */
const REMOVED = ['about', 'blog', 'authors', 'subscription', 'home-2', 'stay-categories', 'stay-categories-map', 'stay-listings']

type Redirect = { source: string; destination: string; permanent: boolean }
const redirects = REMOVED_ROUTE_REDIRECTS as Redirect[]

function target(path: string): string | null {
  for (const r of redirects) {
    const pattern = '^' + r.source.replace(/:\w+\*/g, '.*').replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'
    const m = new RegExp(pattern).exec(path)
    if (m) return r.destination.replace(/:(\w+)/g, (_s, name: string) => m.groups?.[name] ?? '')
  }
  return null
}

describe('removed template routes', () => {
  it.each(REMOVED)('/%s and anything below it redirects', (route) => {
    expect(target(`/${route}`)).not.toBeNull()
    expect(target(`/${route}/some/deeper/path`)).not.toBeNull()
  })

  it('everything goes home except the old move detail URL', () => {
    expect(target('/blog/a-post')).toBe('/')
    expect(target('/authors/x')).toBe('/')
    expect(target('/stay-listings/MV-2026-123456')).toBe('/move-details/MV-2026-123456')
  })

  it.each(['about', 'blog', 'authors', 'subscription'])('the %s page no longer exists', (route) => {
    expect(existsSync(resolve(__dirname, `../../app/(app)/(other-pages)/${route}`))).toBe(false)
  })

  it('the template listing, category and home-2 routes no longer exist', () => {
    for (const dir of ['(listings)', '(categories)', 'home-2']) {
      expect(existsSync(resolve(__dirname, `../../app/(app)/${dir}`))).toBe(false)
    }
  })

  it('the pages that replace them exist', () => {
    for (const page of ['service', 'terms', 'privacy', 'help', 'imprint']) {
      expect(existsSync(resolve(__dirname, `../../app/(app)/(other-pages)/${page}/page.tsx`))).toBe(true)
    }
  })

  it('no redirect shadows a live page', () => {
    for (const live of ['/', '/service', '/help', '/move-details/x', '/move-choice', '/contact']) {
      expect(target(live)).toBeNull()
    }
  })
})
