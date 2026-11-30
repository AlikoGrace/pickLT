// The support contact shown next to an account notice (plan pickltmobile
// `.agent/plans/legal/10.suspension-block-reasons-and-admin-log.md`).
// Mirrors `SUPPORT_EMAIL` / `supportMailto` in pickltmobile/lib/account-notice.ts.
import { COMPANY, type Company } from '@/lib/legal/company'

/**
 * TODO(operator): placeholder until `COMPANY.email` is filled in. Same value
 * as `SUPPORT_EMAIL` in the apps.
 */
export const SUPPORT_EMAIL_FALLBACK = 'support@picklte.com'

/** The company email from the imprint facts, or the placeholder. */
export function supportEmail(company: Company = COMPANY): string {
  return company.email.trim() || SUPPORT_EMAIL_FALLBACK
}

/** A `mailto:` URL with the subject and body encoded. */
export function supportMailto(params: { to?: string; subject?: string; body?: string }): string {
  const to = (params.to ?? supportEmail()).trim()
  const query: string[] = []
  if (params.subject) query.push(`subject=${encodeURIComponent(params.subject)}`)
  if (params.body) query.push(`body=${encodeURIComponent(params.body)}`)
  return `mailto:${to}${query.length ? `?${query.join('&')}` : ''}`
}
