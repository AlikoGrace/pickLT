import { describe, expect, test } from 'vitest'

/**
 * src/lib/sentry-scrub.ts: nothing personal reaches Sentry (plan pickltmobile/.agent/plans/sentry.md).
 * Same cases as the Expo apps' __tests__/sentry-scrub.test.ts.
 */
import { isPersonalKey, REDACTED, scrubBreadcrumb, scrubEvent, scrubText } from '../sentry-scrub';

describe('scrubText', () => {
  test.each([
    ['failed for jo.doe@gmail.com', `failed for ${REDACTED}`],
    ['call 0244 123 456', `call ${REDACTED}`],
    ['+49 151 2345 6789', REDACTED],
    ['(030) 1234567 not found', `${REDACTED} not found`],
  ])('redacts %p', (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  test.each(['Move MV-2026-602914 failed', 'at 2026-10-06 14:30', 'price €350, 3 items', 'HTTP 500 after 1200 ms'])(
    'leaves %p alone',
    (input) => {
      expect(scrubText(input)).toBe(input);
    },
  );
});

describe('scrubEvent', () => {
  test('user becomes an id only; request body, cookies and auth header dropped; strings scrubbed', () => {
    const event = scrubEvent({
      message: 'sendmessage failed for 0244 123 456',
      user: { id: 'u1', email: 'a@b.co', username: 'Mensah', ip_address: '1.2.3.4' },
      request: { url: 'https://x', data: { phone: '0244123456' }, cookies: { s: '1' }, headers: { cookie: 'c', authorization: 'Bearer t', accept: '*/*' } },
      exception: { values: [{ type: 'Error', value: 'no user jo@x.de' }] },
      breadcrumbs: [{ category: 'http', message: 'POST to a@b.co', data: { body: { phone: '+233 24 412 3456' } } }],
      extra: { contact: { email: 'x@y.org' } },
    });
    expect(event.message).toBe(`sendmessage failed for ${REDACTED}`);
    expect(event.user).toEqual({ id: 'u1' });
    expect(event.request).toEqual({ url: 'https://x', headers: { accept: '*/*' } });
    expect(event.exception?.values?.[0].value).toBe(`no user ${REDACTED}`);
    expect(event.breadcrumbs?.[0]).toEqual({ category: 'http', message: `POST to ${REDACTED}`, data: { body: { phone: REDACTED } } });
    expect(event.extra).toEqual({ contact: { email: REDACTED } });
  });

  test('an anonymous user stays anonymous', () => {
    expect(scrubEvent({ user: { email: 'a@b.co' } }).user).toBeNull();
  });

  test('transaction names and span descriptions/data are scrubbed', () => {
    const event = scrubEvent({
      transaction: 'GET /api/users/jo@x.de',
      spans: [{ description: 'POST /otp to +49 151 2345 6789', data: { 'url.query': 'email=a@b.co', 'http.status_code': 200 } }],
    });
    expect(event.transaction).toBe(`GET /api/users/${REDACTED}`);
    expect(event.spans?.[0]).toEqual({ description: `POST /otp to ${REDACTED}`, data: { 'url.query': `email=${REDACTED}`, 'http.status_code': 200 } });
  });
});

describe('scrubBreadcrumb', () => {
  test('console breadcrumbs are dropped (debug logs print whole payloads)', () => {
    expect(scrubBreadcrumb({ category: 'console', message: '[callFunction] -> sendmessage payload' })).toBeNull();
  });
  test('others are kept, scrubbed', () => {
    expect(scrubBreadcrumb({ category: 'navigation', message: 'to /shared/call', data: { to: 'a@b.co' } })).toEqual({
      category: 'navigation',
      message: 'to /shared/call',
      data: { to: REDACTED },
    });
  });
});

describe('names, addresses and coordinates (BACKLOG 10)', () => {
  test.each([
    ['position 52.520008, 13.404954 rejected', `position ${REDACTED} rejected`],
    ['GET https://api.mapbox.com/directions/v5/mapbox/driving/13.40495,52.52001;13.41234,52.53456?overview=false', `GET https://api.mapbox.com/directions/v5/mapbox/driving/${REDACTED};${REDACTED}?overview=false`],
    ['GET /api/movers/nearby?lat=52.52&lng=13.405&radiusKm=20', `GET /api/movers/nearby?lat=${REDACTED}&lng=${REDACTED}&radiusKm=20`],
    ['lat=5.6&lng=-0.18', `lat=${REDACTED}&lng=${REDACTED}`],
    ['GET https://api.mapbox.com/geocoding/v5/mapbox.places/Hauptstrasse%2012%20Berlin.json?access_token=x', `GET https://api.mapbox.com/geocoding/v5/mapbox.places/${REDACTED}?access_token=x`],
    ['GET /search/geocode/v6/forward?q=Hauptstrasse+12&country=de', `GET /search/geocode/v6/forward?q=${REDACTED}&country=de`],
  ])('redacts %p', (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  test.each(['refund 12.50, 13.75 left', 'radiusKm=20&country=DE', 'version 2.10.3', 'frequency=5'])('leaves %p alone', (input) => {
    expect(scrubText(input)).toBe(input);
  });

  test.each([
    ['fullName', true],
    ['first_name', true],
    ['businessName', true],
    ['pickupAddress', true],
    ['dropoff_street_address', true],
    ['pickupLocation', true],
    ['latitude', true],
    ['lng', true],
    ['postalCode', true],
    ['city', true],
    ['coordinates', true],
    ['name', true],
    ['moveId', false],
    ['status', false],
    ['handle', false],
    ['fileName', false],
    ['vehicleType', false],
  ])('isPersonalKey(%p) is %p', (key, expected) => {
    expect(isPersonalKey(key)).toBe(expected);
  });

  test('values under personal keys are replaced whatever their type', () => {
    const event = scrubEvent({
      extra: {
        move: { moveId: 'm1', pickupAddress: 'Hauptstrasse 12', pickupCoordinates: { latitude: 52.52, longitude: 13.4 }, status: 'booked' },
        mover: { fullName: 'Yaw Mensah', name: 'Yaw', crewSize: 2 },
        lat: 52.52,
      },
      breadcrumbs: [{ category: 'fetch', data: { url: '/api/movers/nearby?lat=52.52&lng=13.4', body: { clientName: 'Kojo' } } }],
    });
    expect(event.extra).toEqual({
      move: { moveId: 'm1', pickupAddress: REDACTED, pickupCoordinates: REDACTED, status: 'booked' },
      mover: { fullName: REDACTED, name: REDACTED, crewSize: 2 },
      lat: REDACTED,
    });
    expect(event.breadcrumbs?.[0].data).toEqual({ url: `/api/movers/nearby?lat=${REDACTED}&lng=${REDACTED}`, body: { clientName: REDACTED } });
  });

  test("Sentry's own context names (browser, os) stay; personal keys inside contexts go", () => {
    const event = scrubEvent({
      contexts: { browser: { name: 'Chrome', version: '131' }, os: { name: 'Linux' }, move: { dropoffAddress: 'Ring 1' } },
    });
    expect(event.contexts).toEqual({
      browser: { name: 'Chrome', version: '131' },
      os: { name: 'Linux' },
      move: { dropoffAddress: REDACTED },
    });
  });

  test('request url and query string are scrubbed', () => {
    const event = scrubEvent({ request: { url: 'https://picklte.com/api/movers/nearby?lat=52.52&lng=13.4', query_string: 'lat=52.52&lng=13.4' } });
    expect(event.request).toEqual({
      url: `https://picklte.com/api/movers/nearby?lat=${REDACTED}&lng=${REDACTED}`,
      query_string: `lat=${REDACTED}&lng=${REDACTED}`,
    });
  });
});
