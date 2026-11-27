/**
 * Sentry error reporting (Wave E). Imported FIRST in server.ts: the SDK must
 * initialise before express and http are loaded to hook into them.
 *
 * No-op without SENTRY_DSN, so dev, tests and E2E never report.
 *
 * What gets reported: every `logger.error` / `logger.fatal` line, through the
 * pino integration. That covers the central error handler (unexpected errors
 * and every 5xx HttpError), upstream failures, failed history writes, Redis
 * fail-closed rejections and unhandled rejections (process-guards.ts). 4xx
 * responses are client errors and are not reported.
 *
 * Privacy: requests carry face photos and Supabase JWTs. SDK v11 collects
 * almost everything by default (bodies, cookies, headers, user info, stack
 * frame local variables), so dataCollection below turns each of those off
 * explicitly and keeps only headers useful for debugging. Tracing is off.
 * scrubEvent is a second layer that does not depend on SDK defaults.
 */

import * as Sentry from '@sentry/node';

import { env } from './env';
import { scrubEvent } from './lib/sentry-scrub';
import { API_VERSION } from './version';

export const isSentryEnabled = Boolean(env.SENTRY_DSN);

if (env.SENTRY_DSN) {
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    release: `styleme-api@${API_VERSION}`,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: {
        request: { allow: ['user-agent', 'content-type', 'content-length', 'x-request-id'] },
        response: false,
      },
      httpBodies: [],
      databaseQueryData: false,
      // Locals include image buffers and bearer tokens.
      stackFrameVariables: false,
    },
    // One capture path: error-level pino lines. Two defaults are replaced
    // because they would capture the same failures a second time:
    //  - Express captures errors passed to next() before errorHandler runs,
    //    treating any error without a `status` (MulterError,
    //    UnsupportedMimeError) as a 500 although the client gets a 4xx. The
    //    Dedupe integration then drops the pino event, which is the one that
    //    carries reqId/userId. Kept for route names, with capture off.
    //  - OnUnhandledRejection: process-guards.ts already logs these.
    integrations: (defaults) => [
      ...defaults.filter((i) => i.name !== 'OnUnhandledRejection' && i.name !== 'Express'),
      Sentry.expressIntegration({ shouldHandleError: false }),
      Sentry.pinoIntegration({ error: { levels: ['error', 'fatal'] }, log: { levels: [] } }),
    ],
    beforeSend: scrubEvent,
  });
}
