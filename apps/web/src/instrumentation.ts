/**
 * Server-side Sentry for the Next.js runtimes (Wave E). `register` runs once
 * per server instance; `onRequestError` receives errors thrown while
 * rendering Server Components, route handlers and proxy.ts.
 *
 * No-op without NEXT_PUBLIC_SENTRY_DSN (see lib/sentry-config.ts).
 */

import * as Sentry from '@sentry/nextjs';

import { sentryOptions } from '@/lib/sentry-config';

export function register(): void {
  if (sentryOptions) {
    Sentry.init(sentryOptions);
  }
}

export const onRequestError = Sentry.captureRequestError;
