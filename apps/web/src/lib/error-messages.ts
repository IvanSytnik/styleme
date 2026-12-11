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
  // Per-network cap (ADR-020): an ad credit would not help, retrying won't either.
  DAILY_LIMIT_REACHED: { retryable: false, needsCredits: false },
  // Global budget breaker (ADR-021): the whole service is closed until midnight UTC.
  CAPACITY_REACHED: { retryable: false, needsCredits: false },
  // M2-06: the client resumes the first request instead; shown only if that fails.
  DUPLICATE_REQUEST: { retryable: false, needsCredits: false },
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

/** A daily limit the user hit, and when it lifts. */
export interface LimitReset {
  /** Picks the `errors.<code>.resetsIn` string. */
  code: 'QUOTA_EXCEEDED' | 'DAILY_LIMIT_REACHED' | 'CAPACITY_REACHED';
  seconds: number;
}

const positiveSeconds = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

/**
 * When a daily limit lifts: free credits (QUOTA_EXCEEDED carries the
 * balance), the network's cap (DAILY_LIMIT_REACHED, M1-05) or the
 * service's (CAPACITY_REACHED, M2-00).
 */
export function limitReset(err: unknown): LimitReset | null {
  if (!(err instanceof ApiClientError)) return null;
  if (err.code === 'QUOTA_EXCEEDED') {
    const balance = err.details?.balance as { freeResetInSeconds?: unknown } | undefined;
    const seconds = positiveSeconds(balance?.freeResetInSeconds);
    return seconds === null ? null : { code: err.code, seconds };
  }
  if (err.code === 'DAILY_LIMIT_REACHED' || err.code === 'CAPACITY_REACHED') {
    const seconds = positiveSeconds(err.details?.retryAfterSeconds);
    return seconds === null ? null : { code: err.code, seconds };
  }
  return null;
}
