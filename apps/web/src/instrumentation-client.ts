/**
 * Browser-side Sentry (Wave E). Next.js loads this file before the app's
 * client code. Captures uncaught errors and unhandled rejections; render
 * errors are captured by the error boundaries (app/[locale]/error.tsx,
 * app/global-error.tsx). See lib/sentry-config.ts for what is collected.
 */

import * as Sentry from '@sentry/nextjs';

import { sentryOptions } from '@/lib/sentry-config';

if (sentryOptions) {
  Sentry.init(sentryOptions);
}
