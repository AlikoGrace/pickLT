import type { LegalContent, LegalDocument, LegalSection } from './types'

/**
 * The `/service` page (plan legal/6.web-cleanup W2): what PickLte is and who
 * the contract for a move is with.
 *
 * Every sentence of the body is taken from the terms and the help in the same
 * language, so the page can never say something the terms do not. Only the
 * title and the headings are its own (`web:service.*`).
 */
export interface ServiceHeadings {
  title: string
  platform: string
  contract: string
  scope: string
  booking: string
}

function section(doc: LegalDocument, id: string): LegalSection | undefined {
  return doc.sections.find((s) => s.id === id)
}

function topic(content: LegalContent, groupId: string, topicId: string): string[] {
  return content.help.groups.find((g) => g.id === groupId)?.topics.find((t) => t.id === topicId)?.answer ?? []
}

export function serviceDocument(content: LegalContent, h: ServiceHeadings): LegalDocument {
  const role = section(content.terms, 'role')?.paragraphs ?? []
  const scope = section(content.terms, 'scope')
  const payment = section(content.terms, 'payment')?.bullets ?? []
  const sections: LegalSection[] = [
    { id: 'platform', heading: h.platform, paragraphs: role.slice(0, 2) },
    { id: 'contract', heading: h.contract, paragraphs: role.slice(2) },
    { id: 'scope', heading: h.scope, bullets: scope?.bullets ?? [], after: scope?.after ?? [] },
    {
      id: 'booking',
      heading: h.booking,
      // Help answers that stand on their own; the price answer reads as a reply
      // to its question and is left on the help page.
      paragraphs: [...topic(content, 'booking', 'types'), ...payment.slice(0, 1)],
    },
  ]
  return {
    title: h.title,
    intro: topic(content, 'about', 'what'),
    // A section whose source went missing is left out rather than shown empty.
    sections: sections.filter((s) => (s.paragraphs?.length ?? 0) + (s.bullets?.length ?? 0) > 0),
  }
}
