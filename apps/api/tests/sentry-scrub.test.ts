/**
 * scrubEvent is the last line between a request (face photo, Supabase JWT)
 * and Sentry. These cases pin what must never be sent.
 */
import type { ErrorEvent } from '@sentry/node';
import { describe, expect, it } from 'vitest';

import { scrubEvent } from '../src/lib/sentry-scrub';

const eventWith = (overrides: Partial<ErrorEvent>): ErrorEvent =>
  ({ type: undefined, ...overrides }) as ErrorEvent;

describe('scrubEvent', () => {
  it('drops the request body and cookies', () => {
    const event = scrubEvent(
      eventWith({ request: { url: '/api/transform', data: 'binary-image', cookies: { sb: 'x' } } }),
    );

    expect(event.request).toEqual({ url: '/api/transform' });
  });

  it('drops credential headers in any case, keeps the rest', () => {
    const event = scrubEvent(
      eventWith({
        request: {
          headers: {
            Authorization: 'Bearer eyJ.secret',
            cookie: 'sb=1',
            'X-Api-Key': 'k',
            'user-agent': 'vitest',
            'x-request-id': 'req-1',
          },
        },
      }),
    );

    expect(event.request?.headers).toEqual({ 'user-agent': 'vitest', 'x-request-id': 'req-1' });
  });

  it('keeps the pseudonymous user id but drops IP and email', () => {
    const event = scrubEvent(
      eventWith({ user: { id: 'u-1', ip_address: '203.0.113.7', email: 'a@example.com' } }),
    );

    expect(event.user).toEqual({ id: 'u-1' });
  });

  it('passes an event without request or user through unchanged', () => {
    const event = eventWith({ message: 'boom' });

    expect(scrubEvent(event)).toEqual({ type: undefined, message: 'boom' });
  });
});
