/**
 * Sentry options shared by the browser (instrumentation-client.ts) and the
 * Next.js server runtimes (instrumentation.ts). Wave E.
 *
 * `null` without NEXT_PUBLIC_SENTRY_DSN: callers skip Sentry.init entirely,
 * so dev and E2E never report.
 *
 * Privacy: the app handles face photos and Supabase JWTs. SDK v11 collects
 * bodies, cookies, headers, user info and stack-frame locals by default;
 * each is turned off here. Tracing and Session Replay are not enabled —
 * Replay would record the uploaded photo on screen.
 */

import type { ErrorEvent } from '@sentry/nextjs';

import { publicEnv, sentryEnvironment } from './env';

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'apikey', 'x-client-info']);

/** Second layer behind `dataCollection`, independent of SDK defaults. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const request = event.request;
  if (request) {
    delete request.data;
    delete request.cookies;
    if (request.headers) {
      for (const name of Object.keys(request.headers)) {
        if (SENSITIVE_HEADERS.has(name.toLowerCase())) delete request.headers[name];
      }
    }
  }
  if (event.user) {
    delete event.user.ip_address;
    delete event.user.email;
  }
  return event;
}

export const sentryOptions = publicEnv.NEXT_PUBLIC_SENTRY_DSN
  ? {
      dsn: publicEnv.NEXT_PUBLIC_SENTRY_DSN,
      environment: sentryEnvironment,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: { request: { allow: ['user-agent', 'referer'] }, response: false },
        httpBodies: [],
        stackFrameVariables: false,
      },
      beforeSend: scrubEvent,
    }
  : null;
