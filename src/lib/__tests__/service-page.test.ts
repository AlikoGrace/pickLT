import { describe, expect, it } from 'vitest'
import { LOCALES } from '@/lib/i18n-config'
import { getLegalContent } from '@/lib/legal'
import { serviceDocument } from '@/lib/legal/service'

const H = { title: 'T', platform: 'P', contract: 'C', scope: 'S', booking: 'B' }

describe('/service page (legal/6 W2)', () => {
  it.each([...LOCALES])('%s: every section has text taken from the terms and help', (locale) => {
    const content = getLegalContent(locale)
    const doc = serviceDocument(content, H)
    expect(doc.sections.map((s) => s.id)).toEqual(['platform', 'contract', 'scope', 'booking'])
    expect(doc.intro.length).toBe(1)
    const role = content.terms.sections.find((s) => s.id === 'role')!.paragraphs!
    expect(doc.sections[0].paragraphs).toEqual(role.slice(0, 2))
    expect(doc.sections[1].paragraphs).toEqual(role.slice(2))
    expect(doc.sections[2].bullets!.length).toBeGreaterThan(0)
    expect(doc.sections[3].paragraphs!.length).toBe(2)
  })

  it('says the platform does not carry out moves and the contract is with the mover', () => {
    const doc = serviceDocument(getLegalContent('en'), H)
    const text = doc.sections.flatMap((s) => [...(s.paragraphs ?? []), ...(s.bullets ?? [])]).join(' ')
    expect(text).toMatch(/We do not carry out moves/)
    expect(text).toMatch(/directly between the client and the mover/)
  })
})
