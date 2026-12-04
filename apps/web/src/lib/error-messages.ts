/**
 * Maps stable API error codes to user-facing messages.
 *
 * Day 7 (ADR-010): titles/bodies now come from the i18n dictionary
 * (`errors.<code>.title` / `errors.<code>.body`) instead of a hardcoded
 * English map. `retryable` / `needsCredits` are UI *behavior*, not
 * translatable text, so they stay as a static lookup here — this is the
 * reason the original design used stable `error.code` rather than
 * `error.message` in the first place (LESSONS_LEARNED: "stable error
 * codes, not localized messages").
 *
 * `describeError` is a plain function (not a hook) because it's called
 * from inside a `useMutation` error branch — callers must pass in a
 * `next-intl` translator scoped to the `errors` namespace, obtained via
 * `useTranslations('errors')` in the component.
 */

import type { useTranslations } from 'next-intl';

import type { ErrorCode } from '@styleme/shared';

import { ApiClientError, CLIENT_ERROR_CODES, type ClientErrorCode } from './api-client';

export interface DisplayableError {
  title: string;
  body: string;
  retryable: boolean;
  /** When set, UI should show a "Watch ad" affordance. */
  needsCredits: boolean;
}

type ErrorTranslator = ReturnType<typeof useTranslations>;

interface ErrorBehavior {
  retryable: boolean;
  needsCredits: boolean;
}

/**
 * Every code the client can see, server or client side. Typed as a full
 * Record so a new ERROR_CODES entry fails typecheck until it gets a
 * behaviour here and `errors.<code>` strings in all four locales (UX-03).
 */
const BEHAVIOR: Record<ErrorCode | ClientErrorCode, ErrorBehavior> = {
  QUOTA_EXCEEDED: { retryable: false, needsCredits: true },
  RATE_LIMITED: { retryable: true, needsCredits: false },
  UPSTREAM_FAILED: { retryable: true, needsCredits: false },
  SERVICE_UNAVAILABLE: { retryable: true, needsCredits: false },
  VALIDATION_FAILED: { retryable: false, needsCredits: false },
  INVALID_IMAGE: { retryable: false, needsCredits: false },
  INVALID_STYLE_ID: { retryable: false, needsCredits: false },
  FILE_TOO_LARGE: { retryable: false, needsCredits: false },
  UNSUPPORTED_MIME: { retryable: false, needsCredits: false },
  UNAUTHORIZED: { retryable: false, needsCredits: false },
  FORBIDDEN: { retryable: false, needsCredits: false },
  NOT_FOUND: { retryable: false, needsCredits: false },
  INTERNAL_ERROR: { retryable: true, needsCredits: false },
  CONFIG_MISSING: { retryable: false, needsCredits: false },
  NOT_IMPLEMENTED: { retryable: false, needsCredits: false },
  AD_SESSION_INVALID: { retryable: true, needsCredits: false },
  AD_CAP_REACHED: { retryable: false, needsCredits: false },
  [CLIENT_ERROR_CODES.NETWORK_ERROR]: { retryable: true, needsCredits: false },
  [CLIENT_ERROR_CODES.AUTH_FAILED]: { retryable: true, needsCredits: false },
};

const isKnownCode = (code: string): code is keyof typeof BEHAVIOR =>
  Object.prototype.hasOwnProperty.call(BEHAVIOR, code);

/**
 * Title and body always come from the dictionary. `err.message` is never
 * shown: it is English server or browser text (UX-03).
 */
export function describeError(err: unknown, t: ErrorTranslator): DisplayableError {
  if (err instanceof ApiClientError && isKnownCode(err.code)) {
    return {
      title: t(`${err.code}.title`),
      body: t(`${err.code}.body`),
      ...BEHAVIOR[err.code],
    };
  }

  return {
    title: t('generic.title'),
    body: t('generic.body'),
    retryable: true,
    needsCredits: false,
  };
}

/** Seconds until free credits reset, from a QUOTA_EXCEEDED error's details. */
export function quotaResetSeconds(err: unknown): number | null {
  if (!(err instanceof ApiClientError) || err.code !== 'QUOTA_EXCEEDED') return null;
  const balance = err.details?.balance as { freeResetInSeconds?: unknown } | undefined;
  const seconds = balance?.freeResetInSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}
