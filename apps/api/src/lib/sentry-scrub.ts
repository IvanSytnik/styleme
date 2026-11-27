/**
 * Strips request data that must never leave the process in a Sentry event.
 *
 * Second layer behind `dataCollection` in instrument.ts: SDK defaults changed
 * between major versions (v11 started collecting bodies and user info by
 * default), so this does not rely on them.
 *
 * Imports nothing at runtime, so tests can exercise it without loading env.ts.
 */

import type { ErrorEvent } from '@sentry/node';

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'x-api-key']);

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const request = event.request;
  if (request) {
    delete request.data;
    delete request.cookies;
    if (request.headers) {
      for (const name of Object.keys(request.headers)) {
        if (SENSITIVE_HEADERS.has(name.toLowerCase())) {
          delete request.headers[name];
        }
      }
    }
  }
  if (event.user) {
    delete event.user.ip_address;
    delete event.user.email;
  }
  return event;
}
