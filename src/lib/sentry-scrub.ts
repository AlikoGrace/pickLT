// What Sentry may see (plan pickltmobile/.agent/plans/sentry.md): no emails or
// phone numbers in anything sent, the user as an id only, and no console
// breadcrumbs (debug logs can print whole payloads). Pure, so it is unit-tested.
// The two Expo apps carry the same rules in lib/sentry-scrub.ts.
//
// Names, addresses and coordinates too (legal/2 follow-up, BACKLOG 10): a value
// under a personal key (`fullName`, `pickupAddress`, `latitude`, ...) is
// replaced whatever its type, and in free text coordinate pairs, personal URL
// query values (`lat=`, `q=`, ...) and Mapbox geocoding search paths go. A name
// inside a sentence cannot be found by pattern; the keys are what catches them.

export const REDACTED = '[redacted]';

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Same shape as the chat masking in functions/sendmessage: 7+ digits with the
// usual separators, not inside a word or a handle (MV-2026-602914). ISO dates
// and date-times are matched first (group 1) and kept, so "2026-10-06 14:30"
// is not taken for a number.
const DATE_OR_PHONE_RE =
  /(?<![\w-])(\d{4}-\d{1,2}-\d{1,2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?)|(?<![\w-])(?:(?:\+|00)\s*)?\(?\d(?:[\s().\-/]*\d){6,}/g;

// A latitude/longitude pair in either order: "52.520008, 13.404954", or Mapbox's
// "13.40495,52.52001" in a directions or reverse-geocoding path. Three or more
// decimals on both, so "12.50, 13.75" in a price message is left alone.
const COORD_PAIR_RE = /(?<![\w.])-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}(?![\w.])/g;
// Query values that carry a place or a person. `q`/`query`/`search` are what a
// geocoding lookup sends: the address the user typed.
const PERSONAL_QUERY_RE =
  /(^|[?&\s])(lat|lng|lon|long|latitude|longitude|proximity|q|query|search|address|street|city|postcode|postalCode|zip|name|fullName)=([^&#\s]*)/gi;
// Mapbox v5 forward geocoding puts the search text in the path:
// /geocoding/v5/mapbox.places/<address>.json
const GEOCODING_PATH_RE = /(\/geocoding\/v5\/[^/\s?#]+\/)[^?\s#]+/g;

export function scrubText(input: string): string {
  return input
    .replace(EMAIL_RE, REDACTED)
    .replace(GEOCODING_PATH_RE, `$1${REDACTED}`)
    .replace(PERSONAL_QUERY_RE, (_m, lead: string, key: string) => `${lead}${key}=${REDACTED}`)
    .replace(COORD_PAIR_RE, REDACTED)
    .replace(DATE_OR_PHONE_RE, (m, date?: string) => (date ? m : REDACTED));
}

// Keys whose value is a person's name, an address or a position. Compared in
// lower case with separators removed, so `pickup_address`, `pickupAddress` and
// `pickup-address` are one key.
const NAME_KEY_RE =
  /^(full|first|last|middle|given|family|sur|nick|business|company|display|user|client|mover|driver|caller|callee|recipient|sender|contact|customer|owner|holder|counterpart|crew|member|emergencycontact)?name$/;
const PLACE_KEY_RE =
  /(address|addressline\d?|street|streetaddress|housenumber|city|postalcode|postcode|zipcode|location|coordinates|coords|latitude|longitude)$|^(lat|lng|lon|long|zip|geo|position|place|placename)$/;

/**
 * Does `key` hold personal data? `bareName` decides plain `name`: personal in
 * request data and extras, but in Sentry's own `contexts` it is the browser,
 * OS or runtime name, which is not.
 */
export function isPersonalKey(key: string, bareName = true): boolean {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (k === 'name') return bareName;
  return NAME_KEY_RE.test(k) || PLACE_KEY_RE.test(k);
}

/**
 * Deep copy with every string scrubbed (objects and arrays to a few levels;
 * deeper is dropped). Values under a personal key are replaced outright.
 */
export function scrubValue(value: unknown, depth = 0, bareName = true): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 5) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1, bareName));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = v !== null && v !== undefined && isPersonalKey(k, bareName) ? REDACTED : scrubValue(v, depth + 1, bareName);
  }
  return out;
}

/** The parts of a Sentry event this touches (kept structural so it needs no Sentry types). */
export interface ScrubbableEvent {
  message?: string;
  transaction?: string;
  spans?: { description?: string; data?: unknown }[];
  user?: { id?: string | number; [k: string]: unknown } | null;
  request?: {
    url?: string;
    query_string?: unknown;
    data?: unknown;
    cookies?: unknown;
    headers?: Record<string, string>;
  };
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: { message?: string; data?: unknown }[];
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
}

export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  if (event.message) event.message = scrubText(event.message);
  if (event.transaction) event.transaction = scrubText(event.transaction);
  for (const span of event.spans ?? []) {
    if (span.description) span.description = scrubText(span.description);
    if (span.data !== undefined) span.data = scrubValue(span.data) as typeof span.data;
  }
  if (event.user) event.user = event.user.id != null ? { id: event.user.id } : null;
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    if (event.request.url) event.request.url = scrubText(event.request.url);
    if (event.request.query_string !== undefined) {
      event.request.query_string = scrubValue(event.request.query_string) as typeof event.request.query_string;
    }
    if (event.request.headers) {
      delete event.request.headers.cookie;
      delete event.request.headers.authorization;
    }
  }
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubText(ex.value);
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((b) => ({
      ...b,
      ...(b.message ? { message: scrubText(b.message) } : {}),
      ...(b.data !== undefined ? { data: scrubValue(b.data) } : {}),
    }));
  }
  if (event.extra) event.extra = scrubValue(event.extra) as Record<string, unknown>;
  // `contexts.browser.name` and friends are not people: bare `name` stays here.
  if (event.contexts) event.contexts = scrubValue(event.contexts, 0, false) as Record<string, unknown>;
  return event;
}

/** Console breadcrumbs are dropped; the rest are scrubbed. */
export function scrubBreadcrumb<B extends { category?: string; message?: string; data?: unknown }>(breadcrumb: B): B | null {
  if (breadcrumb.category === 'console') return null;
  return {
    ...breadcrumb,
    ...(breadcrumb.message ? { message: scrubText(breadcrumb.message) } : {}),
    ...(breadcrumb.data !== undefined ? { data: scrubValue(breadcrumb.data) } : {}),
  };
}
